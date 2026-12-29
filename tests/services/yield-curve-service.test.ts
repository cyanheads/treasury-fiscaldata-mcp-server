/**
 * @fileoverview Treasury XML validation, period selection and failure handling.
 * @module tests/services/yield-curve-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchYieldCurve } from '@/services/yield-curve/yield-curve-service.js';
import { feed, observation } from '../helpers/yield-feed.js';

const upstream = vi.fn<(url: URL, options: RequestInit) => Promise<Response>>();
const january = { curve: 'nominal', today: '2026-01-03', mode: 'latest' } as const;
const jan2 = observation('2026-01-02', {
  BC_1MONTH: '0.00',
  BC_10YEAR: '4.10',
  BC_30YEARDISPLAY: '0.00',
});
const absent = () => new Response('<html>Not found</html>', { status: 404 });

beforeEach(() => {
  vi.stubGlobal('fetch', upstream.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Treasury par yields', () => {
  it('requests the current month and selects by observation date, preserving published decimals', async () => {
    upstream.mockResolvedValueOnce(
      feed(observation('2026-01-03', { BC_10YEAR: '4.000', BC_1_5MONTH: null }), jan2),
    );
    const rows = await fetchYieldCurve(january, createMockContext());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      record_date: '2026-01-03',
      BC_10YEAR: '4.000',
      BC_1MONTH: 'null',
      BC_1_5MONTH: 'null',
    });
    expect(rows[0]).not.toHaveProperty('BC_30YEARDISPLAY');
    expect(String(upstream.mock.calls[0]?.[0])).toBe(
      'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=202601',
    );
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('falls back only across an unpublished month and keeps negative real yields', async () => {
    upstream
      .mockResolvedValueOnce(absent())
      .mockResolvedValueOnce(feed(observation('2025-12-31', { TC_5YEAR: '-0.10' })));
    const rows = await fetchYieldCurve({ ...january, curve: 'real' }, createMockContext());
    expect(rows[0]).toMatchObject({ record_date: '2025-12-31', TC_5YEAR: '-0.10' });
    expect(String(upstream.mock.calls[1]?.[0])).toContain(
      'data=daily_treasury_real_yield_curve&field_tdr_date_value_month=202512',
    );
  });

  it.each([
    '<html>error</html>',
    '<feed/>',
    '<feed><entry>',
    '<feed><entry/></feed>',
    `<feed>${jan2}</feee>`,
    `<!DOCTYPE feed><feed>${jan2}</feed>`,
    `<feed>${jan2}${jan2}</feed>`,
    `<feed>${observation('2026-01-32', { BC_1MONTH: '0.00' })}</feed>`,
    `<feed>${observation('2025-12-31', { BC_1MONTH: '0.00' })}</feed>`,
    `<feed>${observation('2026-01-02', { BC_1MONTH: 'oops' })}</feed>`,
    `<feed>${observation('2026-01-02', { TC_5YEAR: '4.50' })}</feed>`,
    `<feed>${jan2}<entry/></feed>`,
  ])('rejects malformed, mismatched, and partial feeds (%#)', async (xml) => {
    upstream.mockResolvedValueOnce(new Response(xml));
    await expect(fetchYieldCurve(january, createMockContext())).rejects.toMatchObject({
      data: { reason: 'invalid_yield_feed' },
    });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  // Treasury's 2010 feed lists Columbus Day with an Id, a date and a zero display field, and no maturity.
  it.each([
    ['no maturity element', { BC_30YEARDISPLAY: '0.00' }],
    ['only null maturities', { BC_10YEAR: null, BC_30YEAR: null }],
  ])(
    'treats a dated entry with %s as unpublished and keeps the other observations',
    async (_, fields) => {
      const october = () =>
        feed(
          observation('2010-10-08', { BC_10YEAR: '2.41' }),
          observation('2010-10-11', fields),
          observation('2010-10-12', { BC_10YEAR: '2.44' }),
        );
      upstream.mockImplementation(async () => october());
      const series = await fetchYieldCurve(
        { ...january, mode: 'series', start: '2010-10-01', end: '2010-10-31' },
        createMockContext(),
      );
      expect(series.map((row) => [row.record_date, row.BC_10YEAR])).toEqual([
        ['2010-10-12', '2.44'],
        ['2010-10-08', '2.41'],
      ]);
      const holiday = await fetchYieldCurve(
        { ...january, mode: 'date', date: '2010-10-11' },
        createMockContext(),
      );
      expect(holiday.map((row) => row.record_date)).toEqual(['2010-10-08']);
    },
  );

  it('never shortens a series across a missing calendar year', async () => {
    upstream.mockImplementation(async (url) => {
      const year = url.searchParams.get('field_tdr_date_value');
      return year === '2024' ? absent() : feed(observation(`${year}-01-02`, { BC_10YEAR: '3.50' }));
    });
    await expect(
      fetchYieldCurve(
        { ...january, mode: 'series', start: '2023-01-01', end: '2025-12-31' },
        createMockContext(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'missing_yield_feed', period: '2024' } });
  });

  it('retries a 503 and a failed body read on the same period', async () => {
    vi.useFakeTimers();
    const broken = feed(jan2);
    vi.spyOn(broken, 'text').mockRejectedValueOnce(new TypeError('connection lost'));
    upstream
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(broken)
      .mockResolvedValueOnce(feed(jan2));
    const pending = fetchYieldCurve(january, createMockContext());
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending)[0]).toMatchObject({ BC_1MONTH: '0.00' });
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(new Set(upstream.mock.calls.map(([url]) => String(url))).size).toBe(1);
  });

  it('shares a deadline across both months, including the body read', async () => {
    vi.useFakeTimers();
    upstream
      .mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 49_000);
        return absent();
      })
      .mockImplementationOnce(async (_url, { signal }) => {
        const response = feed();
        vi.spyOn(response, 'text').mockImplementation(
          () =>
            new Promise((_, reject) => {
              signal?.addEventListener('abort', () => reject(signal.reason));
            }),
        );
        return response;
      });
    const pending = expect(fetchYieldCurve(january, createMockContext())).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded' },
    });
    await vi.advanceTimersByTimeAsync(1100);
    await pending;
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('does not issue the next request after cancellation', async () => {
    const controller = new AbortController();
    upstream.mockImplementationOnce(async () => {
      controller.abort();
      return absent();
    });
    await expect(
      fetchYieldCurve(january, createMockContext({ signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

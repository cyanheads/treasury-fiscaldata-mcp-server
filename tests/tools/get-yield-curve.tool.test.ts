/**
 * @fileoverview Treasury par yields, including both wire surfaces and canvas staging.
 * @module tests/tools/get-yield-curve.tool.test
 */
import { tmpdir } from 'node:os';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getYieldCurveTool } from '@/mcp-server/tools/definitions/get-yield-curve.tool.js';
import { getCanvasBridge, initCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import {
  contentText,
  readBlockquotes,
  readParagraphs,
  readTables,
} from '../helpers/markdown-read-back.js';
import { feed, observation } from '../helpers/yield-feed.js';

const upstream = vi.fn<(url: URL) => Promise<Response>>();
const nominal = observation('2025-12-31', {
  BC_1MONTH: '0.00',
  BC_30YEARDISPLAY: '0.00',
  BC_10YEAR: '4.30',
  BC_40YEAR: '5.120',
});
async function call(input: Record<string, unknown>) {
  const result = await runToolContract(getYieldCurveTool, input);
  const structuredContent = z
    .looseObject({
      notice: z.string().optional(),
      canvas_id: z.string().optional(),
      canvas_expires_at: z.string().optional(),
    })
    .parse(result.structuredContent);
  return { ...result, structuredContent };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-02T03:00:00Z'));
  vi.stubGlobal('fetch', upstream.mockReset());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('treasury_get_yield_curve', () => {
  it('uses the prior December before the first January publication', async () => {
    upstream
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(feed(nominal));
    const result = await call({ date: ' ', start_date: '', canvas_id: 'requested' });
    expect(result.structuredContent).toMatchObject({
      curve: 'nominal',
      unit: 'percent',
      rows: [
        { record_date: '2025-12-31', BC_1MONTH: '0.00', BC_30YEAR: 'null', BC_40YEAR: '5.120' },
      ],
      notice: expect.stringMatching(/Only mode=series.*previous month/),
    });
    const text = contentText(result.content);
    expect(text).toContain('nominal par yields (percent)');
    expect(text).not.toContain('BC_30YEARDISPLAY');
    const table = readTables(text)[0];
    expect(table?.rows[0]?.[table.header.indexOf('BC_40YEAR')]).toBe('5.120');
    expect(table?.rows[0]?.[table.header.indexOf('BC_30YEAR')]).toBe('null');
    expect(table?.rows[0]?.[table.header.indexOf('BC_1MONTH')]).toBe('0.00');
    expect(readBlockquotes(text)).toContain(result.structuredContent?.notice);
  });

  it('normalizes a requested date and combines inference, staging and a seven-day lookback', async () => {
    upstream
      .mockResolvedValueOnce(feed(observation('2025-02-04', { TC_10YEAR: '2.00' })))
      .mockResolvedValueOnce(feed(observation('2025-01-27', { TC_10YEAR: '-1.50' })));
    const result = await call({
      date: ' 2025-2-3 ',
      curve: 'real',
      mode: 'latest',
      canvas_id: 'please',
    });
    expect(result.structuredContent).toMatchObject({
      curve: 'real',
      date: '2025-02-03',
      rows: [{ record_date: '2025-01-27', TC_10YEAR: '-1.50' }],
      notice: expect.stringMatching(/mode=date.*Only mode=series.*2025-02-03.*2025-01-27/),
    });
    const text = contentText(result.content);
    expect(text).toContain('real par yields (percent)');
    expect(text).toContain('Requested date: 2025-02-03');
    expect(text).toContain('-1.50');
    expect(readBlockquotes(text)).toContain(result.structuredContent?.notice);
  });

  // A date or bound sent with mode=latest is honored, so the way back to the newest curve drops it.
  it.each([
    ['a future date', { date: '2026-01-02' }],
    ['an empty range', { end_date: '1989-12-31' }],
  ])('sends the caller to mode=latest without dates after %s', async (_label, input) => {
    const result = await call(input);
    expect(JSON.stringify(result.structuredContent)).toContain('mode=latest without dates');
    expect(contentText(result.content)).toContain('mode=latest without dates');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('uses the exact date when published', async () => {
    upstream.mockResolvedValueOnce(feed(nominal));
    const result = await call({ mode: 'date', date: '2025-12-31' });
    expect(result.structuredContent).not.toHaveProperty('notice');
    expect(contentText(result.content)).toContain('4.30');
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ mode: 'date' }, 'no_data_for_date'],
    [{ date: '2026-01-02' }, 'no_data_for_date'],
    [{ curve: 'real', date: '2003-01-01' }, 'no_data_for_date'],
    [{ date: '2025-02-29' }, 'invalid_filter'],
    [{ start_date: '2023-05-20,foo' }, 'invalid_filter'],
    [{ end_date: '2025-02-30' }, 'invalid_filter'],
    [{ start_date: '2026-1-1', end_date: '2025-2-1' }, 'invalid_filter'],
    [{ date: '2025-12-31', start_date: '2025-1-1' }, 'invalid_filter'],
    [{ mode: 'series', date: '2025-12-31' }, 'invalid_filter'],
  ] as const)('refuses %j before I/O', async (input, reason) => {
    const result = await call(input);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason, recovery: { hint: expect.any(String) } } },
    });
    // The framework omits a separate Recovery paragraph if the message carries the hint.
    const { error } = z
      .object({
        error: z.object({ data: z.object({ recovery: z.object({ hint: z.string().min(1) }) }) }),
      })
      .parse(result.structuredContent);
    expect(readParagraphs(contentText(result.content)).join('\n')).toContain(
      error.data.recovery.hint,
    );
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    [() => feed(observation('2025-12-23', { BC_1YEAR: '1.50' })), 'no_data_for_date'],
    [() => new Response('', { status: 404 }), 'missing_yield_feed'],
    [() => new Response('<feed/>'), 'invalid_yield_feed'],
  ] as const)('distinguishes no recent quote from feed failures (%#)', async (make, reason) => {
    upstream.mockResolvedValueOnce(make());
    const result = await call({ date: '2025-12-31' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason, recovery: { hint: expect.any(String) } } },
    });
    expect(contentText(result.content)).toContain(reason);
    expect(readParagraphs(contentText(result.content))).toContainEqual(
      expect.stringMatching(/^Recovery: /),
    );
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('explains a weekend range and never stages it', async () => {
    upstream.mockResolvedValueOnce(feed(nominal));
    const result = await call({
      start_date: '2025-12-27',
      end_date: '2025-12-28',
      canvas_id: 'yes',
    });
    expect(result.structuredContent).toMatchObject({
      rows: [],
      total_records: 0,
      retrieved_records: 0,
      notice: expect.stringMatching(/mode=series.*No nominal observations/),
    });
    expect(readBlockquotes(contentText(result.content))).toContain(
      result.structuredContent?.notice,
    );
  });

  it.each([20, 21, 500, 501])(
    'reports preview and staging thresholds at %i rows',
    async (count) => {
      upstream.mockImplementation(async (url) => {
        const year = Number(url.searchParams.get('field_tdr_date_value'));
        const size = year === 2024 ? Math.min(count, 250) : count - 250;
        return feed(
          ...Array.from({ length: size }, (_, index) =>
            observation(new Date(Date.UTC(year, 0, index + 2)).toISOString().slice(0, 10), {
              BC_10YEAR: '2.10',
            }),
          ),
        );
      });
      const result = await call({
        startDate: '2024-1-1',
        endDate: count > 250 ? '2025-12-31' : '2024-12-31',
      });
      const data = result.structuredContent;
      expect(data).toMatchObject({
        start_date: '2024-01-01',
        total_records: count,
        retrieved_records: count,
      });
      expect(readTables(contentText(result.content))[0]?.rows).toHaveLength(20);
      if (count === 20) expect(data).not.toHaveProperty('truncated');
      else {
        expect(data).toMatchObject({ truncated: true, shown: 20, cap: 20 });
        expect(data?.notice).toContain(count > 500 ? 'could not be staged' : 'Pass canvas_id');
      }
      expect(readBlockquotes(contentText(result.content))).toContain(data?.notice);
    },
  );

  describe('a staged two-year series', () => {
    const provider = new DuckdbProvider({
      defaultRowLimit: 1000,
      exportRootPath: tmpdir(),
      memoryLimitMb: 64,
      schemaSniffRows: 100,
    });
    const registry = new CanvasRegistry(provider, {
      ttlMs: 86_400_000,
      absoluteCapMs: 604_800_000,
      maxCanvasesPerTenant: 50,
      sweeperIntervalMs: 0,
    });
    const canvas = new DataCanvas(provider, registry);
    let result: Awaited<ReturnType<typeof call>>;
    let registrationContext: Context;
    beforeAll(async () => {
      initCanvasBridge(canvas);
      const bridge = getCanvasBridge();
      if (!bridge) throw new Error('Expected an initialized canvas bridge.');
      const registration = vi.spyOn(bridge, 'registerDataframe');
      vi.stubGlobal('fetch', upstream.mockReset());
      upstream.mockImplementation(async (url) =>
        url.searchParams.get('field_tdr_date_value') === '2025'
          ? feed(nominal)
          : feed(observation('2024-12-31', { BC_10YEAR: '4.40', BC_50YEAR: '5.00' })),
      );
      const input = { start_date: '2024-12-31', end_date: ' 2025-12-31 ', canvas_id: 'stage' };
      result = await call(input);
      const ctx = registration.mock.calls[0]?.[0];
      if (!ctx) throw new Error('Expected a registered table.');
      registrationContext = ctx;
      registration.mockRestore();
      vi.unstubAllGlobals();
    });
    afterAll(async () => {
      initCanvasBridge(undefined);
      await canvas.shutdown(createMockContext());
    });
    it('returns the table, expiry and numerical guidance on both surfaces', () => {
      expect(result.structuredContent).toMatchObject({
        canvas_id: expect.stringMatching(/^df_/),
        notice: expect.stringMatching(/mode=series.*staged.*CAST.*ORDER BY.*MIN.*MAX/),
        rows: [
          { record_date: '2025-12-31', BC_50YEAR: 'null' },
          { record_date: '2024-12-31', BC_50YEAR: '5.00' },
        ],
      });
      const text = contentText(result.content);
      expect(readBlockquotes(text)).toContain(result.structuredContent?.notice);
      expect(text).toContain(String(result.structuredContent?.canvas_id));
      expect(text).toContain(String(result.structuredContent?.canvas_expires_at));
    });
    it('records inferred mode, normalized bounds and every maturity', async () => {
      const bridge = getCanvasBridge();
      if (!bridge) throw new Error('Expected an initialized canvas bridge.');
      const ctx = registrationContext;
      const data = getYieldCurveTool.output.parse(result.structuredContent);
      expect(await bridge.describe(ctx)).toMatchObject([
        {
          tableName: data.canvas_id,
          sourceTool: 'treasury_get_yield_curve',
          queryParams: {
            mode: 'series',
            start_date: '2024-12-31',
            end_date: '2025-12-31',
            curve: 'nominal',
          },
          rowCount: 2,
        },
      ]);
      expect(
        (await bridge.query(ctx, `SELECT BC_50YEAR FROM ${data.canvas_id} ORDER BY record_date`))
          ?.result.rows,
      ).toEqual([{ BC_50YEAR: '5.00' }, { BC_50YEAR: 'null' }]);
    });
  });
});

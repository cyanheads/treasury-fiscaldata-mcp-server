/**
 * @fileoverview Treasury's monthly and calendar-year par yield feeds.
 * @module services/yield-curve/yield-curve-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { serializationError, serviceUnavailable, timeout } from '@cyanheads/mcp-ts-core/errors';
import { httpErrorFromResponse, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';
import { subtractDays } from '@/services/fiscal-data/date-input.js';

const ENDPOINT =
  'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml';
const FEEDS = {
  nominal: {
    name: 'daily_treasury_yield_curve',
    prefix: 'BC_',
    since: '1990-01-02',
    maturities: [
      'BC_1MONTH',
      'BC_1_5MONTH',
      'BC_2MONTH',
      'BC_3MONTH',
      'BC_4MONTH',
      'BC_6MONTH',
      'BC_1YEAR',
      'BC_2YEAR',
      'BC_3YEAR',
      'BC_5YEAR',
      'BC_7YEAR',
      'BC_10YEAR',
      'BC_20YEAR',
      'BC_30YEAR',
    ],
  },
  real: {
    name: 'daily_treasury_real_yield_curve',
    prefix: 'TC_',
    since: '2003-01-02',
    maturities: ['TC_5YEAR', 'TC_7YEAR', 'TC_10YEAR', 'TC_20YEAR', 'TC_30YEAR'],
  },
};

type Query = { curve: keyof typeof FEEDS; today: string } & (
  | { mode: 'latest' }
  | { mode: 'date'; date: string }
  | { mode: 'series'; start: string | undefined; end: string | undefined }
);
type Row = Record<string, string> & { record_date: string };

// Core's xmlParser coerces decimals to numbers and drops OData null attributes.
const parser = new XMLParser({
  processEntities: false,
  parseTagValue: false,
  ignoreAttributes: (name) => name !== 'm:null',
  isArray: (name) => name === 'entry',
});
const Feed = z.object({
  feed: z.object({
    entry: z
      .array(
        z.object({
          content: z.object({
            'm:properties': z
              .object({ 'd:NEW_DATE': z.iso.datetime({ local: true }) })
              .catchall(z.unknown()),
          }),
        }),
      )
      .min(1),
  }),
});
const Quote = z.union([
  z.string().regex(/^-?\d+(?:\.\d+)?$/),
  z.strictObject({ '@_m:null': z.literal('true') }).transform(() => 'null'),
]);

function parseFeed(xml: string, curve: Query['curve'], period: string): Row[] {
  const invalid = (cause?: unknown) =>
    serializationError(
      `Treasury returned an invalid ${curve} yield feed for ${period}. No observations can be confirmed.`,
      { reason: 'invalid_yield_feed', curve, period },
      { cause },
    );
  if (xml.includes('<!DOCTYPE') || xml.includes('<!ENTITY')) throw invalid();
  let raw: unknown;
  try {
    SyntaxValidator.validate(xml, { multipleRoots: false });
    raw = parser.parse(xml);
  } catch (cause) {
    throw invalid(cause);
  }
  const parsed = Feed.safeParse(raw);
  if (!parsed.success) throw invalid(parsed.error);
  const seen = new Set<string>();
  const rows = parsed.data.feed.entry.flatMap(({ content }) => {
    const fields = content['m:properties'];
    const date = fields['d:NEW_DATE'].slice(0, 10);
    if (!date.startsWith(period) || seen.has(date)) throw invalid();
    seen.add(date);
    const row: Row = Object.create(null);
    row.record_date = date;
    let published = false;
    for (const [key, value] of Object.entries(fields)) {
      if (!key.startsWith(`d:${FEEDS[curve].prefix}`) || key === 'd:BC_30YEARDISPLAY') continue;
      const quote = Quote.safeParse(value);
      if (!quote.success) throw invalid(quote.error);
      row[key.slice(2)] = quote.data;
      if (quote.data !== 'null') published = true;
    }
    // Treasury lists some holidays (2010-10-11) with a date and no yield. That is no observation.
    return published ? [row] : [];
  });
  if (!rows.length) throw invalid();
  return rows;
}

/** Fetch a complete series or one observation, newest first. All periods and retries share one deadline. */
export async function fetchYieldCurve(query: Query, ctx: Context): Promise<Row[]> {
  const { curve, today } = query;
  const { name, since } = FEEDS[curve];
  const deadline = Date.now() + 50_000;
  // Treasury omits a maturity entirely in periods before it started or while issuance paused.
  const columns = new Set(FEEDS[curve].maturities);
  const controller = new AbortController();
  const signal = AbortSignal.any([ctx.signal, controller.signal]);

  async function read(period: string): Promise<Row[]> {
    signal.throwIfAborted();
    const deadlineMs = deadline - Date.now();
    if (deadlineMs <= 0)
      throw timeout('Treasury yield requests exceeded the shared 50 second deadline.', {
        reason: 'retry_deadline_exceeded',
      });
    const url = new URL(ENDPOINT);
    url.searchParams.set('data', name);
    url.searchParams.set(
      period.length === 4 ? 'field_tdr_date_value' : 'field_tdr_date_value_month',
      period.replaceAll('-', ''),
    );
    return await withRetry(
      async ({ signal: attempt }) => {
        const response = await fetch(url, {
          signal: AbortSignal.any([attempt, AbortSignal.timeout(15_000)]),
        });
        if (response.status === 404) {
          await response.body?.cancel();
          // Treasury returns 404 before the first observation of a new month or year.
          if (today.startsWith(period) && !subtractDays(today, 7).startsWith(period)) return [];
          throw serviceUnavailable(
            `Treasury's ${curve} yield feed for ${period} is missing (HTTP 404).`,
            { reason: 'missing_yield_feed', period, curve, retryable: false },
          );
        }
        if (!response.ok)
          throw await httpErrorFromResponse(response, { service: 'Treasury yields' });
        return parseFeed(await response.text(), curve, period);
      },
      { operation: `Treasury ${curve} yields for ${period}`, signal, deadlineMs, baseDelayMs: 500 },
    );
  }

  const rows: Row[] = [];
  const end =
    query.mode === 'date'
      ? query.date
      : query.mode === 'series' && query.end && query.end < today
        ? query.end
        : today;
  const start =
    query.mode === 'series'
      ? (query.start ?? since)
      : query.mode === 'date'
        ? subtractDays(end, 7)
        : since;
  if (end < since || end < start) return [];
  function collect(batch: Row[]) {
    for (const row of batch) {
      for (const key of Object.keys(row)) columns.add(key);
      if (row.record_date >= start && row.record_date <= end) rows.push(row);
    }
  }
  if (query.mode === 'series') {
    const first = Math.max(Number(start.slice(0, 4)), Number(since.slice(0, 4)));
    const last = Number(end.slice(0, 4));
    // Limit parallel downloads and stop the other reads on the first failed year.
    try {
      for (let year = last; year >= first; year -= 3) {
        const batch = Array.from({ length: Math.min(3, year - first + 1) }, (_, i) =>
          read(String(year - i)),
        );
        for (const page of await Promise.all(batch)) collect(page);
      }
    } finally {
      controller.abort();
    }
  } else {
    const month = end.slice(0, 7);
    collect(await read(month));
    const previous = subtractDays(`${month}-01`, 1);
    if (!rows.length && previous >= start && previous >= since)
      collect(await read(previous.slice(0, 7)));
  }
  ctx.signal.throwIfAborted();
  rows.sort((a, b) => b.record_date.localeCompare(a.record_date));
  const selected = query.mode === 'series' ? rows : rows.slice(0, 1);
  // DataCanvas infers its schema from rows. Include tenors unique to older observations, too.
  for (const row of selected) {
    for (const column of columns) row[column] ??= 'null';
  }
  return selected;
}

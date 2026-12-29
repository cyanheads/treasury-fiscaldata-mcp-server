/**
 * @fileoverview Official Treasury reporting exchange rates — the statutory
 * rates US federal agencies must use when converting foreign currency to USD
 * for official reporting. Published quarterly. Not market rates.
 * @module mcp-server/tools/definitions/get-exchange-rates
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { fiscalDates, resolveDateMode } from '@/mcp-server/tools/date-mode.js';
import { createEndpointFetcher } from '@/mcp-server/tools/endpoint-fetcher.js';
import {
  COUNTRY_NAMES_HINT,
  exchangeSelection,
  SERIES_MAX_ROWS,
} from '@/mcp-server/tools/exchange-selection.js';
import { markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { nameList } from '@/mcp-server/tools/name-list.js';
import { stagingNotice } from '@/mcp-server/tools/staging-notice.js';
import { getCanvasBridge, maybeRegisterDataframe } from '@/services/canvas-bridge/canvas-bridge.js';

const RATES_ENDPOINT = '/v1/accounting/od/rates_of_exchange';

const RATE_NOTE =
  'These are official Treasury statutory reporting rates (foreign currency units per 1 USD), published quarterly. Required for federal agencies converting foreign-currency amounts to USD. Not market exchange rates — not suitable for financial transaction pricing.';

/**
 * Series rows returned inline. The cap is unconditional: a multi-year pull runs
 * to thousands of rows, paid twice — once as `structuredContent` and again as
 * rendered `content[]` — whether or not a canvas absorbed the remainder.
 * mode=latest is left whole, because a quarter is a bounded set.
 */
const SERIES_PREVIEW_LIMIT = 20;

/** True when `candidate` is the later publication of the same currency's rate. */
function supersedes(candidate: Record<string, string>, held: Record<string, string>): boolean {
  const candidateDate = candidate.record_date ?? '';
  const heldDate = held.record_date ?? '';
  if (candidateDate !== heldDate) return candidateDate > heldDate;
  return (candidate.effective_date ?? '') > (held.effective_date ?? '');
}

/**
 * Collapse to one row per currency — the operative rate: newest `record_date`,
 * and within it the newest `effective_date`.
 *
 * The identity is the currency, not the country. A country can hold two legal
 * tenders at once (`Cuba-Chavito` at 1.0 and `Cuba-Peso` at 24.0 in the same
 * quarter), so keying on country name drops one outright rather than selecting a
 * newer version of it. Within one currency, Treasury amends a quarterly rate by
 * republishing it under the same `record_date` with a later `effective_date`, so
 * `record_date` alone does not identify the current rate — the later
 * `effective_date` supersedes.
 *
 * Selection is explicit rather than trusting the API's row order within a date,
 * which is not documented as meaningful. No clock is read: an amendment
 * published ahead of its effective date is still returned, and its
 * `effective_date` discloses when it takes hold. Consulting "now" would make the
 * same query answer differently over time.
 */
function operativeRatePerCurrency(rows: Record<string, string>[]): Record<string, string>[] {
  const byCurrency = new Map<string, Record<string, string>>();
  for (const row of rows) {
    const currency = row.country_currency_desc ?? '';
    const held = byCurrency.get(currency);
    if (!held || supersedes(row, held)) byCurrency.set(currency, row);
  }
  return [...byCurrency.values()];
}

export const getExchangeRatesTool = tool('treasury_get_exchange_rates', {
  title: 'Get Treasury Exchange Rates',
  description:
    'Official Treasury reporting exchange rates for ~165 countries — the rates US federal agencies are required to use when converting foreign currency to USD for official reporting. Published quarterly (March 31, June 30, Sep 30, Dec 31); mode "latest" returns the most recently published quarter. Rate is expressed as foreign currency units per 1 USD (e.g., a Japan-Yen rate of 159.41 means 1 USD = 159.41 JPY). These are NOT market exchange rates and are not suitable for financial transaction pricing. Mode "series" stages the result as a DataCanvas table when canvas_id is set or the range matches more than 500 rows — read the table\'s column schema with treasury_dataframe_describe, then run SQL over it with treasury_dataframe_query.',
  annotations: { readOnlyHint: true, idempotentHint: true },

  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe('True when the inline rates array holds fewer rows than were retrieved.'),
    shown: z.number().optional().describe('Rate rows returned inline.'),
    cap: z.number().optional().describe('The preview cap applied to the inline rates array.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when a requested country matched no records, when the inline series is a preview, when the series was staged as a DataCanvas table, or when the returned rows were published in more than one quarter.',
      ),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },

  errors: [
    {
      reason: 'country_not_found',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'None of the requested country names matches Treasury records across history.',
      recovery: COUNTRY_NAMES_HINT,
    },
    {
      reason: 'no_data_for_date',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'The requested date predates the earliest published effective date.',
      recovery: 'Choose a date within the published history.',
    },
    {
      reason: 'invalid_filter',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Date inputs conflict, or a countries entry, date, start_date, or end_date contains a comma (which the API would read as another filter condition), or date/start_date/end_date is not a valid calendar date in YYYY-MM-DD format — refused before any request',
      recovery:
        'Send each countries entry as one exact country name, listing several countries as separate entries, and start_date/end_date as plain YYYY-MM-DD dates; no filter value can carry a comma.',
    },
    {
      reason: 'upstream_schema_changed',
      code: JsonRpcErrorCode.InternalError,
      when: 'The exchange-rate endpoint no longer has a field this tool requests, or its response no longer lists a field this tool reads — the API renamed or dropped it',
      recovery: `Query ${RATES_ENDPOINT} with treasury_query_dataset; omit fields to see the fields it has now.`,
      thrownBy: 'service',
    },
  ],

  input: z.object({
    mode: z
      .enum(['latest', 'series'])
      .default('latest')
      .describe(
        '"latest" selects the newest quarter, or each requested country’s newest available quarter. A range bound selects "series", preserving all amendments.',
      ),
    date: z
      .string()
      .optional()
      .describe(
        'Optional inclusive effective_date cutoff (YYYY-MM-DD) for latest. Returns published rates, without determining transaction eligibility. Do not combine with a range.',
      ),
    countries: nameList
      .optional()
      .describe(
        'Country names such as ["Japan", "Mexico"]. Exact names take priority, and unique spelling matches are disclosed. Omit for every country in the selected quarter.',
      ),
    start_date: z
      .string()
      .optional()
      .describe(
        'ISO 8601 start date (YYYY-MM-DD) for mode=series. Rates are published end-of-quarter (March 31, June 30, Sep 30, Dec 31).',
      ),
    end_date: z.string().optional().describe('ISO 8601 end date (YYYY-MM-DD) for mode=series.'),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Set any non-empty value to stage mode=series results as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. Staging also happens on its own when a series matches more than 500 rows, which multi-year multi-country pulls do (~19,000 rows for the full history). The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Requires CANVAS_PROVIDER_TYPE=duckdb.',
      ),
  }),

  output: z.object({
    as_of_date: z
      .string()
      .describe(
        'Most recent quarter-end record_date among the returned rows (YYYY-MM-DD). Not necessarily a date every row shares — check mixed_record_dates.',
      ),
    effective_date: z
      .string()
      .describe(
        'Effective date of the as_of_date row (YYYY-MM-DD). Every row carries its own effective_date; this one does not describe the rest.',
      ),
    mixed_record_dates: z
      .boolean()
      .describe(
        "True when the retrieved rows were not all published on as_of_date — including rows past the inline preview. Read each row's record_date rather than applying the top-level date to the set.",
      ),
    rates: z
      .array(
        z
          .object({
            country: z.string().describe('Country name.'),
            currency: z.string().describe('Currency name.'),
            country_currency_desc: z
              .string()
              .describe(
                '"Country-Currency" combined label (e.g., "Japan-Yen"). Use for in= filter values.',
              ),
            exchange_rate: z
              .string()
              .describe(
                'Foreign currency units per 1 USD. A value of 159.41 for Japan-Yen means 1 USD = 159.41 JPY.',
              ),
            record_date: z
              .string()
              .describe('Quarter-end record date this rate was published under (YYYY-MM-DD).'),
            effective_date: z
              .string()
              .describe(
                'Date this rate takes effect (YYYY-MM-DD). Later than record_date when Treasury amends a rate mid-quarter, in which case the quarter carries more than one row for the country.',
              ),
          })
          .describe('One exchange rate record.'),
      )
      .describe(
        `Exchange rates for the requested countries/quarter, newest first. Whole in mode=latest — a quarter is a bounded set. In mode=series an inline preview of at most ${SERIES_PREVIEW_LIMIT} rows; compare its length against retrieved_records to detect the cap, and reach the rest through canvas_id when one is returned.`,
      ),
    total_records: z
      .number()
      .describe(
        'In mode=latest, the number of rows in rates. In mode=series, the full upstream match — larger than rates.length whenever the preview cap applied, and larger than retrieved_records when paging stopped first.',
      ),
    retrieved_records: z
      .number()
      .optional()
      .describe(
        'Rows actually fetched for mode=series across every page, and the row count of the canvas table when one was registered. Never larger than total_records.',
      ),
    note: z
      .string()
      .describe(
        'Contextual note reminding that these are official reporting rates, not market rates.',
      ),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'DuckDB table name (df_XXXXX_XXXXX) holding the staged series. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.',
      ),
    canvas_expires_at: z.string().optional().describe('ISO 8601 expiry for the canvas dataframe.'),
  }),

  async handler(input, ctx) {
    const { mode, notices: noticeSegments } = resolveDateMode(input, ctx, 'latest');
    const { date, startDate, endDate } = fiscalDates(input, ctx, RATES_ENDPOINT);

    /**
     * country carries the countries entries; record_date carries start_date
     * (gte) and end_date (lte). The newest-quarter date is the API's own
     * record_date, which holds no comma.
     */
    const fetchRates = createEndpointFetcher({
      ctx,
      endpoint: RATES_ENDPOINT,
      budgetStart: Date.now(),
      reads: [
        'record_date',
        'country',
        'currency',
        'country_currency_desc',
        'exchange_rate',
        'effective_date',
      ],
      inputFor: (field, value) =>
        field === 'effective_date'
          ? 'date'
          : field === 'country'
            ? 'countries'
            : value === startDate
              ? 'start_date'
              : 'end_date',
    });

    const { fetched, totalCount, countries } = await exchangeSelection(fetchRates, ctx, {
      countries: input.countries ?? [],
      series: mode === 'series',
      date,
      startDate,
      endDate,
      notices: noticeSegments,
    });
    const retrievedRecords = fetched.length;
    const incomplete = retrievedRecords < totalCount;
    const latestDate = fetched[0]?.record_date ?? '';
    let rows = fetched;
    if (mode === 'latest') {
      /** Rows arrive newest first. Keep every currency from each country's first quarter. */
      const newest = new Map<string, string>();
      const candidates = fetched.filter((row) => {
        if (!countries.length) return row.record_date === latestDate;
        const country = row.country ?? '';
        if (!newest.has(country)) newest.set(country, row.record_date ?? '');
        return newest.get(country) === row.record_date;
      });
      rows = operativeRatePerCurrency(candidates);
      if (date && latestDate && date > latestDate)
        noticeSegments.push(
          `For ${date}, the newest eligible record_date returned is ${latestDate}. Read each effective_date for amendments.`,
        );
      if (rows.some((row) => row.currency === 'Euro' && row.country !== 'Euro Zone'))
        noticeSegments.push('Treasury publishes the current euro rate under Euro Zone.');
    }

    ctx.log.info('Exchange rates fetched', {
      mode,
      latestDate,
      rows: rows.length,
      totalCount,
    });

    const inline = mode === 'series' ? rows.slice(0, SERIES_PREVIEW_LIMIT) : rows;
    const preview = inline.map((r) => ({
      country: r.country ?? '',
      currency: r.currency ?? '',
      country_currency_desc: r.country_currency_desc ?? '',
      exchange_rate: r.exchange_rate ?? '',
      record_date: r.record_date ?? '',
      effective_date: r.effective_date ?? '',
    }));

    // Spill to canvas when canvas_id provided or large series
    const shouldSpill =
      mode === 'series' &&
      retrievedRecords > 0 &&
      ((input.canvas_id !== undefined && input.canvas_id !== '') || totalCount > 500);

    const { canvasId, canvasExpiresAt } = shouldSpill
      ? await maybeRegisterDataframe(ctx, getCanvasBridge(), fetched, {
          rows: fetched,
          sourceTool: 'treasury_get_exchange_rates',
          queryParams: {
            mode,
            countries: countries.length ? countries : undefined,
            start_date: startDate,
            end_date: endDate,
          },
          truncated: incomplete,
          ...(incomplete && { maxRows: SERIES_MAX_ROWS }),
        })
      : {};

    /**
     * The cap is unconditional, so the preview disclosure keys on the
     * arithmetic rather than on a canvas being present: the inline array is
     * short whenever fewer rows come back than were kept, and an install with
     * CANVAS_PROVIDER_TYPE=none, nothing absorbing the remainder, is exactly
     * the case that needs saying so.
     */
    const previewIsShort = preview.length < rows.length;

    if (previewIsShort) {
      noticeSegments.push(`Showing ${preview.length} of ${rows.length} retrieved rows inline.`);
    }
    /**
     * Three states, not two: staging can be un-attempted, attempted and staged,
     * or attempted and unavailable. `shouldSpill` carries what was asked for, so
     * the last state stops advising a caller to pass the canvas_id they already
     * passed — or that the row threshold passed for them. The staged state is
     * disclosed even when nothing was held back: the handle in `canvas_id` is a
     * bare table name, and this is the only place the tools that read it are
     * named next to it.
     */
    if (canvasId) {
      noticeSegments.push(stagingNotice(canvasId, retrievedRecords));
    } else if (shouldSpill) {
      noticeSegments.push(
        'The retrieved set could not be staged — DataCanvas requires CANVAS_PROVIDER_TYPE=duckdb on the server. Narrow start_date/end_date or filter countries to bring the range inline.',
      );
    } else if (previewIsShort) {
      noticeSegments.push(
        'Pass canvas_id (requires CANVAS_PROVIDER_TYPE=duckdb) to reach the full set with treasury_dataframe_query, or narrow start_date/end_date.',
      );
    }

    /**
     * `as_of_date` names the newest record_date retrieved, not one the whole set
     * shares: mode=latest keeps a country's last published rate even when that
     * rate predates the newest quarter, so the rows can straddle years. Report
     * the disagreement instead of stamping a single date over the table —
     * `mixed_record_dates` says the top-level date does not generalize, and each
     * row's own record_date and effective_date carry what does. Read off the
     * retrieved set, not the preview: a quarter-sorted series has one date
     * across its first 20 rows and several across the rest.
     */
    const recordDates = [...new Set(rows.map((r) => r.record_date).filter(Boolean))].sort();
    const mixedRecordDates = recordDates.length > 1;

    /**
     * A series is asked for as a date range, so spanning quarters is the shape
     * the caller requested — the flag still reports it, but guidance would be
     * noise. In latest mode the span is the surprise.
     */
    if (mixedRecordDates && mode === 'latest') {
      noticeSegments.push(
        `Returned rows span record dates ${recordDates[0]} to ${recordDates.at(-1)}, so as_of_date covers only the newest of them. ` +
          "Read each row's record_date before comparing rates across countries — a country with no rate in the newest quarter keeps its last published one.",
      );
    }

    if (noticeSegments.length > 0) {
      const guidance = noticeSegments.join(' ');
      if (previewIsShort) {
        ctx.enrich.truncated({ shown: preview.length, cap: SERIES_PREVIEW_LIMIT, guidance });
      } else {
        ctx.enrich.notice(guidance);
      }
    }

    return {
      as_of_date: latestDate,
      effective_date: rows[0]?.effective_date ?? latestDate,
      mixed_record_dates: mixedRecordDates,
      rates: preview,
      total_records: mode === 'series' ? totalCount : rows.length,
      ...(mode === 'series' && { retrieved_records: retrievedRecords }),
      note: RATE_NOTE,
      ...(canvasId !== undefined && { canvas_id: canvasId }),
      ...(canvasExpiresAt !== undefined && { canvas_expires_at: canvasExpiresAt }),
    };
  },

  format: (result) => {
    const lines: string[] = [];
    /**
     * "As of" reads as a stamp over every row below it — the one claim a
     * mixed-date set cannot make.
     */
    const dates = `${markdownValue(result.as_of_date)} (effective ${markdownValue(result.effective_date)})`;
    if (result.mixed_record_dates) {
      lines.push(`**Newest record date:** ${dates}`);
      lines.push(
        '**Mixed record dates:** the retrieved rows were published in different quarters — read the Record Date on each.',
      );
    } else if (result.as_of_date) {
      lines.push(`**As of:** ${dates}`);
    }
    /**
     * Keyed on the arithmetic, not on a canvas being present — a preview is
     * short whether or not anything absorbed the rows it left out.
     */
    const truncated =
      result.rates.length < result.total_records
        ? ` (showing ${result.rates.length} of ${result.total_records})`
        : '';
    lines.push(`**Records:** ${result.total_records}${truncated}`);
    if (result.retrieved_records !== undefined) {
      lines.push(`**Retrieved:** ${result.retrieved_records} rows`);
    }
    lines.push(`_${result.note}_`);
    if (result.canvas_id) {
      lines.push(
        `**Canvas:** \`${result.canvas_id}\` (expires ${result.canvas_expires_at ?? 'unknown'})`,
      );
    }
    if (result.rates.length === 0) {
      lines.push('\n_No records._');
      return [{ type: 'text', text: lines.join('\n') }];
    }
    lines.push('');
    lines.push(
      '| Country | Currency | Country-Currency | Rate (per 1 USD) | Record Date | Effective Date |',
    );
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const r of result.rates) {
      const cells = [
        r.country,
        r.currency,
        r.country_currency_desc,
        r.exchange_rate,
        r.record_date,
        r.effective_date,
      ].map(markdownValue);
      lines.push(`| ${cells.join(' | ')} |`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

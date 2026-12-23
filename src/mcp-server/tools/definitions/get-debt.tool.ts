/**
 * @fileoverview National debt (Debt to the Penny) convenience tool. Returns
 * total public debt outstanding broken into publicly-held debt and
 * intragovernmental holdings. Three modes: latest, a specific date, or a
 * date-range series with optional DataCanvas spillover.
 * @module mcp-server/tools/definitions/get-debt
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createEndpointFetcher, type PageOptions } from '@/mcp-server/tools/endpoint-fetcher.js';
import { markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { getCanvasBridge, maybeRegisterDataframe } from '@/services/canvas-bridge/canvas-bridge.js';
import {
  invalidDateMessage,
  invalidDateRecovery,
  normalizeFiscalDate,
  subtractDays,
  todayEasternDate,
} from '@/services/fiscal-data/date-input.js';

const DEBT_ENDPOINT = '/v2/accounting/od/debt_to_penny';
const DEBT_FIELDS = [
  'record_date',
  'tot_pub_debt_out_amt',
  'debt_held_public_amt',
  'intragov_hold_amt',
];

/**
 * Rows per series request. This is the API's ceiling, not a preference —
 * `page[size]` above 10000 is rejected outright (the 404 every rejected query
 * gets), not clamped, so a larger matched set has to be walked with
 * `page[number]`.
 */
const SERIES_PAGE_SIZE = 10_000;

/**
 * Rows the series fetch will walk to across all pages. Debt to the Penny holds
 * one record per business day — 8,369 today, growing ~250/year — so this is over
 * a century of headroom on a full-range request while bounding the worst case at
 * five sequential upstream calls. When a matched set exceeds it, the response
 * reports what was retrieved rather than the count it did not reach.
 */
const SERIES_MAX_ROWS = 50_000;

/**
 * Series rows returned inline. The cap is unconditional: the full daily range
 * is 8,369 records today, which renders to ~1.7 MB across `structuredContent`
 * and `content[]` combined — far past what any caller can read in one response.
 * Everything above the cap is reachable through the canvas table instead.
 */
const SERIES_PREVIEW_LIMIT = 20;

/**
 * An amount as content[] shows it. Upstream reports an amount it does not have
 * as the string "null" (the 1993-04-01 record has no public/intragovernmental
 * split), and structuredContent carries that string as is — so it renders as
 * the bare word, since a dollar sign in front of it states an amount of "null".
 */
function usd(amount: string): string {
  return amount === 'null' ? amount : `$${markdownValue(amount)}`;
}

export const getDebtTool = tool('treasury_get_debt', {
  title: 'Get National Debt',
  description:
    'Fetch national debt (Debt to the Penny) — total public debt outstanding broken into publicly-held debt and intragovernmental holdings. Three modes: "latest" returns the most recent business day\'s record; "date" returns the record for a specific date — or, on a weekend, holiday, or unpublished day, the most recent prior record within 7 days (refuses future dates in US Eastern time); "series" returns a date range, staging the full result as a DataCanvas table when canvas_id is set or the range matches more than 500 rows — read the table\'s column schema with treasury_dataframe_describe, then run SQL over it with treasury_dataframe_query. Records go back to 1993-04-01.',
  annotations: { readOnlyHint: true, idempotentHint: true },

  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe('True when the inline series array holds fewer rows than were retrieved.'),
    shown: z.number().optional().describe('Series rows returned inline.'),
    cap: z.number().optional().describe('The preview cap applied to the inline series array.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when mode=date falls back to a prior record within 7 days, when the inline series is a preview, when the series was staged as a DataCanvas table, or when paging stopped before the full matched set.',
      ),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },

  errors: [
    {
      reason: 'no_data_for_date',
      code: JsonRpcErrorCode.NotFound,
      when: 'No debt record exists on or within 7 days prior to the requested date (before 1993-04-01 or an empty gap), the requested date is after today in US Eastern time, or date was omitted in mode=date',
      recovery:
        'Fiscal Data records debt on business days from 1993-04-01 onward, and mode=date looks back up to 7 days for the most recent prior record. Pass a date on or after 1993-04-01 and no later than today (US Eastern), or use mode=latest.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'date, start_date, or end_date is not a valid calendar date in YYYY-MM-DD format, or contains a comma (which the API would read as another filter condition) — refused before any request',
      recovery:
        'Send date, start_date, and end_date as plain YYYY-MM-DD dates (e.g. 2026-05-28); no filter value can carry a comma.',
    },
    {
      reason: 'upstream_schema_changed',
      code: JsonRpcErrorCode.InternalError,
      when: 'The Debt to the Penny endpoint no longer has a field this tool requests, or its response no longer lists a field this tool reads — the API renamed or dropped it',
      recovery: `Query ${DEBT_ENDPOINT} with treasury_query_dataset; omit fields to see the fields it has now.`,
      thrownBy: 'service',
    },
  ],

  input: z.object({
    mode: z
      .enum(['latest', 'date', 'series'])
      .default('latest')
      .describe(
        '"latest" returns the most recent day\'s record. "date" returns the record for a specific date. "series" returns a date range — use with start_date and end_date.',
      ),
    date: z
      .string()
      .optional()
      .describe(
        'ISO 8601 calendar date (YYYY-MM-DD) for mode=date. Returns the exact date if published, or the most recent prior record within 7 days on weekends, holidays, or unpublished days. Records start 1993-04-01; future dates (US Eastern) are refused.',
      ),
    start_date: z
      .string()
      .optional()
      .describe(
        'ISO 8601 start date (YYYY-MM-DD) for mode=series (inclusive). Fiscal Data has daily debt records back to 1993-04-01.',
      ),
    end_date: z
      .string()
      .optional()
      .describe('ISO 8601 end date (YYYY-MM-DD) for mode=series (inclusive). Defaults to today.'),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Set any non-empty value to stage mode=series results as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. Staging also happens on its own when the range matches more than 500 rows. The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Requires CANVAS_PROVIDER_TYPE=duckdb.',
      ),
  }),

  output: z.object({
    record_date: z
      .string()
      .describe('Date of this debt record (YYYY-MM-DD). For series mode, the most recent date.'),
    total_debt: z
      .string()
      .describe(
        'Total public debt outstanding in USD, as a plain decimal string — no separators, no currency symbol, two decimal places. Convert as needed.',
      ),
    debt_held_public: z
      .string()
      .describe('Debt held by the public (external creditors, Fed, foreign governments) in USD.'),
    intragovernmental_holdings: z
      .string()
      .describe(
        'Intragovernmental holdings (debt owed to federal trust funds, Social Security, etc.) in USD.',
      ),
    series: z
      .array(
        z
          .object({
            record_date: z.string().describe('Date of this record (YYYY-MM-DD).'),
            total_debt: z.string().describe('Total public debt outstanding in USD.'),
            debt_held_public: z.string().describe('Debt held by the public in USD.'),
            intragovernmental_holdings: z.string().describe('Intragovernmental holdings in USD.'),
          })
          .describe('One daily debt record.'),
      )
      .optional()
      .describe(
        `Inline preview of the mode=series records — at most ${SERIES_PREVIEW_LIMIT} rows, newest first. Compare series.length against retrieved_records to detect the cap; the full retrieved set is reachable through canvas_id when one is returned.`,
      ),
    total_records: z
      .number()
      .optional()
      .describe(
        'Records matching the date range upstream. Exceeds retrieved_records when the match is larger than the series row bound.',
      ),
    retrieved_records: z
      .number()
      .optional()
      .describe(
        'Records actually fetched for mode=series across every page, and the row count of the canvas table when one was registered. Never larger than total_records.',
      ),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'DuckDB table name (df_XXXXX_XXXXX) holding the full retrieved series. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.',
      ),
    canvas_expires_at: z.string().optional().describe('ISO 8601 expiry for the canvas dataframe.'),
  }),

  async handler(input, ctx) {
    const resolveDate = (
      raw: string | undefined,
      param: 'date' | 'start_date' | 'end_date',
    ): string | undefined => {
      if (!raw?.trim()) return undefined;
      // Let comma-containing values reach the endpoint fetcher's comma refusal unchanged.
      if (raw.includes(',')) return raw;
      const parsed = normalizeFiscalDate(raw);
      if (!parsed.ok) {
        throw ctx.fail('invalid_filter', invalidDateMessage(param, raw), {
          endpoint: DEBT_ENDPOINT,
          input: param,
          value: raw,
          recovery: { hint: invalidDateRecovery(param) },
        });
      }
      return parsed.value;
    };

    const startDate =
      input.mode === 'series' ? resolveDate(input.start_date, 'start_date') : undefined;
    const endDate = input.mode === 'series' ? resolveDate(input.end_date, 'end_date') : undefined;

    // Every filter is on record_date; mode=date sends date, mode=series start_date (gte) and end_date (lte).
    const fetchDebt = createEndpointFetcher({
      ctx,
      endpoint: DEBT_ENDPOINT,
      budgetStart: Date.now(),
      reads: DEBT_FIELDS,
      inputFor: (_field, value) =>
        input.mode === 'date' ? 'date' : value === startDate ? 'start_date' : 'end_date',
    });

    if (input.mode === 'latest') {
      const envelope = await fetchDebt({
        fields: DEBT_FIELDS,
        sort: '-record_date',
        pageSize: 1,
      });
      const row = envelope.data[0];
      if (!row || envelope.meta['total-count'] === 0) {
        throw ctx.fail('no_data_for_date', 'No debt records found.');
      }
      return {
        record_date: row['record_date'] ?? '',
        total_debt: row['tot_pub_debt_out_amt'] ?? '',
        debt_held_public: row['debt_held_public_amt'] ?? '',
        intragovernmental_holdings: row['intragov_hold_amt'] ?? '',
      };
    }

    if (input.mode === 'date') {
      const requestedDate = resolveDate(input.date, 'date');
      if (!requestedDate) {
        /**
         * Nothing was looked up, so the contract's date-window guidance would
         * answer a question the caller never asked. Point at the input they
         * omitted instead.
         */
        throw ctx.fail('no_data_for_date', 'mode=date requires a date parameter (YYYY-MM-DD).', {
          recovery: {
            hint: 'Supply date as YYYY-MM-DD, or switch to mode=latest for the most recent record.',
          },
        });
      }

      let envelope: Awaited<ReturnType<typeof fetchDebt>>;
      if (requestedDate.includes(',')) {
        // Let the endpoint fetcher refuse commas with its pinned cause and hint.
        envelope = await fetchDebt({
          fields: DEBT_FIELDS,
          filters: [{ field: 'record_date', operator: 'eq', value: requestedDate }],
        });
      } else {
        const todayEt = todayEasternDate();
        if (requestedDate > todayEt) {
          throw ctx.fail(
            'no_data_for_date',
            `No debt record exists for future date ${requestedDate} (today is ${todayEt} US Eastern).`,
            {
              date: requestedDate,
              recovery: {
                hint: 'Pass a date on or before today (US Eastern), or use mode=latest for the most recent published record.',
              },
            },
          );
        }
        // Single bounded 7-day lookback answers exact business days and non-business-day fallbacks in one request.
        envelope = await fetchDebt({
          fields: DEBT_FIELDS,
          filters: [
            { field: 'record_date', operator: 'gte', value: subtractDays(requestedDate, 7) },
            { field: 'record_date', operator: 'lte', value: requestedDate },
          ],
          sort: '-record_date',
          pageSize: 1,
        });
      }
      const row = envelope.data[0];
      if (!row || envelope.meta['total-count'] === 0) {
        throw ctx.fail(
          'no_data_for_date',
          `No debt record exists on or within 7 days prior to ${requestedDate}.`,
          { date: requestedDate, ...ctx.recoveryFor('no_data_for_date') },
        );
      }
      const servedDate = row['record_date'] ?? '';
      if (servedDate && servedDate !== requestedDate) {
        ctx.enrich.notice(
          `No debt record exists for ${requestedDate}; returning the most recent prior record from ${servedDate}.`,
        );
      }
      return {
        record_date: servedDate,
        total_debt: row['tot_pub_debt_out_amt'] ?? '',
        debt_held_public: row['debt_held_public_amt'] ?? '',
        intragovernmental_holdings: row['intragov_hold_amt'] ?? '',
      };
    }

    // mode === 'series'
    const seriesOpts: PageOptions = {
      fields: DEBT_FIELDS,
      sort: '-record_date',
      pageSize: SERIES_PAGE_SIZE,
    };
    if (startDate) {
      seriesOpts.filters = [{ field: 'record_date', operator: 'gte', value: startDate }];
    }
    if (endDate) {
      const existingFilters = seriesOpts.filters ?? [];
      seriesOpts.filters = [
        ...existingFilters,
        { field: 'record_date', operator: 'lte', value: endDate },
      ];
    }

    /**
     * Walk `page[number]` until the matched set is exhausted or the row bound is
     * reached. `total-count` is upstream truth about the match, not about what
     * this loop retrieved — the two are reported separately below so nothing
     * claims a count it never fetched.
     */
    const rows: Record<string, string>[] = [];
    let totalRecords = 0;
    for (let pageNumber = 1; rows.length < SERIES_MAX_ROWS; pageNumber++) {
      const envelope = await fetchDebt({ ...seriesOpts, pageNumber });
      totalRecords = envelope.meta['total-count'];
      rows.push(...envelope.data);
      if (envelope.data.length < SERIES_PAGE_SIZE || rows.length >= totalRecords) break;
    }

    const retrievedRecords = rows.length;
    const incomplete = retrievedRecords < totalRecords;
    ctx.log.info('Debt series fetched', { totalRecords, retrievedRecords, incomplete });

    // Spill to canvas when canvas_id is provided or series > 500 rows
    const shouldSpill =
      (input.canvas_id !== undefined && input.canvas_id !== '') || totalRecords > 500;

    const { canvasId, canvasExpiresAt } = shouldSpill
      ? await maybeRegisterDataframe(ctx, getCanvasBridge(), rows, {
          rows,
          sourceTool: 'treasury_get_debt',
          queryParams: { mode: input.mode, start_date: startDate, end_date: endDate },
          truncated: incomplete,
          ...(incomplete && { maxRows: SERIES_MAX_ROWS }),
        })
      : {};

    const preview = rows.slice(0, SERIES_PREVIEW_LIMIT).map((row) => ({
      record_date: row['record_date'] ?? '',
      total_debt: row['tot_pub_debt_out_amt'] ?? '',
      debt_held_public: row['debt_held_public_amt'] ?? '',
      intragovernmental_holdings: row['intragov_hold_amt'] ?? '',
    }));
    const latestRow = preview[0];

    /**
     * Two independent disclosures share one `notice` key, so both are composed
     * into a single string — `ctx.enrich.notice` (and the `notice` that
     * `ctx.enrich.truncated` writes) is last-wins, so a second call would erase
     * the first.
     *
     * The preview disclosure keys on the arithmetic, not on canvas presence:
     * the inline array is short whenever fewer rows are returned than were
     * retrieved, whether or not a canvas absorbed the rest. The staging
     * disclosure keys on registration alone — a series short enough to return
     * inline in full still went somewhere the caller can SQL, and saying so is
     * the only way the handle in `canvas_id` arrives with its destination
     * tools attached.
     */
    const previewIsShort = preview.length < retrievedRecords;
    const segments: string[] = [];

    if (retrievedRecords === 0) {
      segments.push(
        'No debt records matched the requested range. Debt to the Penny is recorded on business days only — widen start_date/end_date, or use mode=latest for the most recent record.',
      );
    } else {
      if (previewIsShort) {
        segments.push(`Showing ${preview.length} of ${retrievedRecords} retrieved rows inline.`);
      }
      /**
       * Three states, not two: staging can be un-attempted, attempted and
       * staged, or attempted and unavailable. `shouldSpill` carries what was
       * asked for, so the last state stops advising a caller to pass the
       * canvas_id they already passed — or that the row threshold passed for
       * them. The un-attempted state has nothing to say unless the caller is
       * missing rows.
       */
      if (canvasId) {
        segments.push(
          `The full retrieved set (${retrievedRecords} rows) is staged as table "${canvasId}". Read its column schema with treasury_dataframe_describe, then query it with treasury_dataframe_query — every column is VARCHAR, so CAST to DECIMAL or DATE for arithmetic.`,
        );
      } else if (shouldSpill) {
        segments.push(
          'The retrieved set could not be staged — DataCanvas requires CANVAS_PROVIDER_TYPE=duckdb on the server. Narrow start_date/end_date to bring the range inline.',
        );
      } else if (previewIsShort) {
        segments.push(
          'Pass canvas_id (requires CANVAS_PROVIDER_TYPE=duckdb) to reach the full set with treasury_dataframe_query, or narrow start_date/end_date.',
        );
      }
      if (incomplete) {
        segments.push(
          `Paging stops at ${SERIES_MAX_ROWS} rows, so ${retrievedRecords} of ${totalRecords} matching records were retrieved — narrow start_date/end_date to reach the remainder.`,
        );
      }
    }

    if (segments.length > 0) {
      const guidance = segments.join(' ');
      if (previewIsShort) {
        ctx.enrich.truncated({ shown: preview.length, cap: SERIES_PREVIEW_LIMIT, guidance });
      } else {
        ctx.enrich.notice(guidance);
      }
    }

    return {
      record_date: latestRow?.record_date ?? '',
      total_debt: latestRow?.total_debt ?? '',
      debt_held_public: latestRow?.debt_held_public ?? '',
      intragovernmental_holdings: latestRow?.intragovernmental_holdings ?? '',
      series: preview,
      total_records: totalRecords,
      retrieved_records: retrievedRecords,
      ...(canvasId !== undefined && { canvas_id: canvasId }),
      ...(canvasExpiresAt !== undefined && { canvas_expires_at: canvasExpiresAt }),
    };
  },

  format: (result) => {
    const lines: string[] = [];
    /**
     * A series can match nothing, in which case every amount is empty. Rendering
     * them anyway prints `**Total Debt:** $`, which reads as a value rather than
     * as absence.
     */
    if (result.record_date) {
      lines.push(`**Record Date:** ${markdownValue(result.record_date)}`);
      lines.push(`**Total Debt:** ${usd(result.total_debt)}`);
      lines.push(`**Debt Held by Public:** ${usd(result.debt_held_public)}`);
      lines.push(`**Intragovernmental Holdings:** ${usd(result.intragovernmental_holdings)}`);
    } else {
      lines.push('_No debt record matched._');
    }
    if (result.total_records !== undefined) {
      lines.push(`\n**Series:** ${result.total_records} total records`);
      if (result.retrieved_records !== undefined) {
        const shown = result.series?.length ?? 0;
        const previewNote =
          shown < result.retrieved_records
            ? ` (showing ${shown} of ${result.retrieved_records})`
            : '';
        lines.push(`**Retrieved:** ${result.retrieved_records} rows${previewNote}`);
      }
      if (result.canvas_id) {
        lines.push(
          `**Canvas:** \`${result.canvas_id}\` (expires ${result.canvas_expires_at ?? 'unknown'})`,
        );
      }
      if (result.series?.length) {
        lines.push('');
        lines.push('| Date | Total Debt | Held Public | Intragovernmental |');
        lines.push('| --- | --- | --- | --- |');
        for (const r of result.series) {
          lines.push(
            `| ${markdownValue(r.record_date)} | ${usd(r.total_debt)} | ${usd(r.debt_held_public)} | ${usd(r.intragovernmental_holdings)} |`,
          );
        }
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

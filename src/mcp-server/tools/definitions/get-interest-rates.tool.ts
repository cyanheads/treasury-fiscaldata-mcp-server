/**
 * @fileoverview Average interest rates Treasury pays on outstanding securities
 * by type — marketable issues, non-marketable series, and aggregate totals.
 * Updated monthly. Two modes: latest snapshot or time series.
 * @module mcp-server/tools/definitions/get-interest-rates
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { fiscalDates, resolveDateMode } from '@/mcp-server/tools/date-mode.js';
import {
  createEndpointFetcher,
  type EndpointFetcher,
  type PageOptions,
} from '@/mcp-server/tools/endpoint-fetcher.js';
import { markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { publishedName } from '@/mcp-server/tools/published-name.js';
import { stagingNotice } from '@/mcp-server/tools/staging-notice.js';
import { getCanvasBridge, maybeRegisterDataframe } from '@/services/canvas-bridge/canvas-bridge.js';

const RATES_ENDPOINT = '/v2/accounting/od/avg_interest_rates';

/**
 * Rows per request. The API's ceiling is 10,000 — `page[size]` above it is
 * rejected outright (the 404 every rejected query gets) rather than clamped —
 * and the whole corpus is 4,993 records, so one page reaches every matched set
 * this endpoint can produce.
 */
const SERIES_PAGE_SIZE = 10_000;

/**
 * Rows fetched for mode=latest. A month is a bounded set: the largest single
 * record_date in the corpus holds 17 rows, against 22 distinct security
 * descriptions ever published. The page is sorted newest-first and the month is
 * taken from it, so any bound above the widest month returns it whole.
 */
const LATEST_PAGE_SIZE = 100;

/**
 * Series rows returned inline. The cap is unconditional — the full history is
 * 4,993 records, which renders past a megabyte across `structuredContent` and
 * `content[]` combined, whether or not a canvas absorbed the remainder.
 */
const SERIES_PREVIEW_LIMIT = 20;

/**
 * Record count and date span for one security type across the whole dataset, or
 * undefined when no record carries that name. Two one-row probes rather than a
 * full pull, so the cost stays flat as the corpus grows.
 */
async function securityTypeSpan(
  fetchRates: EndpointFetcher,
  securityType: string,
): Promise<{ records: number; oldest: string; newest: string } | undefined> {
  const probe: PageOptions = {
    filters: [{ field: 'security_desc', operator: 'eq', value: securityType }],
    fields: ['record_date'],
    pageSize: 1,
  };
  const [newest, oldest] = await Promise.all([
    fetchRates({ ...probe, sort: '-record_date' }),
    fetchRates({ ...probe, sort: 'record_date' }),
  ]);
  const records = newest.meta['total-count'];
  if (records === 0) return;
  return {
    records,
    newest: newest.data[0]?.['record_date'] ?? '',
    oldest: oldest.data[0]?.['record_date'] ?? '',
  };
}

/**
 * Why a request could not be answered, when the failure is the upstream's
 * availability — its budget ran out, or the API was down — rather than
 * anything about the request. Undefined for every other failure.
 */
function unavailableBecause(error: unknown): string | undefined {
  if (!(error instanceof McpError)) return;
  if (error.code === JsonRpcErrorCode.Timeout) {
    return "the Fiscal Data API did not answer within this call's time budget";
  }
  if (error.code === JsonRpcErrorCode.ServiceUnavailable) {
    return 'the Fiscal Data API was unavailable';
  }
  return;
}

/** Resolve a missed name only after checking whether it exists outside the requested range. */
async function securityLookup(
  ctx: Context,
  fetchRates: EndpointFetcher,
  securityType: string,
  hasDateRange: boolean,
) {
  if (hasDateRange) {
    const span = await securityTypeSpan(fetchRates, securityType);
    if (span)
      return {
        notice: `No records for security_type="${securityType}" in that date range. That type has ${span.records} records, running ${span.oldest} to ${span.newest} (end-of-month) — widen start_date/end_date to cover it.`,
      };
  }
  const missing = `No records for security_type="${securityType}" — no record in this dataset carries that name.`;
  let listing: Awaited<ReturnType<EndpointFetcher>>;
  try {
    listing = await fetchRates({
      fields: ['record_date', 'security_desc', 'security_type_desc'],
      sort: '-record_date',
      pageSize: SERIES_PAGE_SIZE,
    });
  } catch (error) {
    const because = ctx.signal.aborted ? undefined : unavailableBecause(error);
    if (!because) throw error;
    return {
      notice: `${missing} The security types the most recent month carries could not be fetched — ${because}. Call treasury_get_interest_rates with mode=latest and no dates or security_type to list them.`,
    };
  }
  const rows = listing.data;
  if (rows.length < listing.meta['total-count'])
    return {
      notice: `${missing} The historical name list was incomplete, so use the exact published spelling.`,
    };
  const names = new Set<string>();
  const categories = new Set<string>();
  const current = new Set<string>();
  const asOf = rows[0]?.record_date;
  for (const row of rows) {
    if (row.security_desc) {
      names.add(row.security_desc);
      if (row.record_date === asOf) current.add(row.security_desc);
    }
    if (row.security_type_desc) categories.add(row.security_type_desc);
  }
  const { match, suggestions } = publishedName(
    securityType,
    new Set([...names, ...categories]),
    true,
  );
  if (match) {
    const field = names.has(match) ? 'security_desc' : 'security_type_desc';
    const dates = rows.filter((r) => r[field] === match).map((r) => r.record_date);
    return { match, field, oldest: dates.at(-1), newest: dates[0] };
  }
  const notices = [missing];
  if (suggestions.length) notices.push(`Check the published names: ${suggestions.join(', ')}.`);
  if (current.size)
    notices.push(
      `Security types in the most recent month (${asOf}): ${[...current].join(', ')}. Types Treasury no longer publishes are absent from that list and still reachable — filtering on one returns its last published month.`,
    );
  return { notice: notices.join(' ') };
}

export const getInterestRatesTool = tool('treasury_get_interest_rates', {
  title: 'Get Treasury Interest Rates',
  description:
    'Average interest rates Treasury pays on its outstanding securities by security type. Use treasury_get_yield_curve for market par yields. Answers "what is the government\'s cost of borrowing?" Covers every type Treasury reports — marketable issues, non-marketable series, and the aggregate totals — and which types it reports changes over the years, so omit security_type to see the ones a given period carries. Rates are percentages, not basis points. Updated monthly (end-of-month records). Mode "latest" returns the most recent month\'s rates for all or one security type; "series" returns a time history, staging the result as a DataCanvas table when canvas_id is set or the range matches more than 200 rows — read the table\'s column schema with treasury_dataframe_describe, then run SQL over it with treasury_dataframe_query.',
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
        'Guidance when no records match (where the requested security type does have records, or the types the most recent month carries — or why that list could not be fetched — or the empty date range), when the inline series is a preview, or when the series was staged as a DataCanvas table.',
      ),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },

  errors: [
    {
      reason: 'invalid_filter',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'security_type, start_date, or end_date contains a comma (which the API would read as another filter condition), or start_date/end_date is not a valid calendar date in YYYY-MM-DD format — refused before any request',
      recovery:
        'Send security_type as one exact security_desc name and start_date/end_date as plain YYYY-MM-DD dates; no filter value can carry a comma. Omit security_type to see the names on offer.',
    },
    {
      reason: 'upstream_schema_changed',
      code: JsonRpcErrorCode.InternalError,
      when: 'The average-interest-rates endpoint no longer has a field this tool requests, or its response no longer lists a field this tool reads — the API renamed or dropped it',
      recovery: `Query ${RATES_ENDPOINT} with treasury_query_dataset; omit fields to see the fields it has now.`,
      thrownBy: 'service',
    },
  ],

  input: z.object({
    mode: z
      .enum(['latest', 'series'])
      .default('latest')
      .describe('"latest" returns the newest month. Supplying either date bound selects "series".'),
    security_type: z
      .string()
      .optional()
      .describe(
        'Filter by published security_desc, parenthetical abbreviation (TIPS, FRN), or security_type_desc category (e.g., Marketable). Exact names take priority. A unique spelling match is disclosed. Omit for all types.',
      ),
    start_date: z
      .string()
      .optional()
      .describe(
        'ISO 8601 start date for mode=series (YYYY-MM-DD, must be end-of-month for meaningful results).',
      ),
    end_date: z
      .string()
      .optional()
      .describe('ISO 8601 end date (YYYY-MM-DD) for mode=series. Defaults to today.'),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Set any non-empty value to stage mode=series results as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. Staging also happens on its own when a series matches more than 200 rows. The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Requires CANVAS_PROVIDER_TYPE=duckdb.',
      ),
  }),

  output: z.object({
    as_of_date: z.string().describe('Most recent record date returned (YYYY-MM-DD).'),
    rates: z
      .array(
        z
          .object({
            record_date: z.string().describe('Record date (YYYY-MM-DD).'),
            security_type: z
              .string()
              .describe('Security type (Marketable, Non-marketable, Interest-bearing Debt).'),
            security_desc: z.string().describe('Security description (e.g., Treasury Bills).'),
            avg_interest_rate_pct: z
              .string()
              .describe(
                'Average interest rate as a percentage string (e.g., "3.696"). Not basis points.',
              ),
          })
          .describe('One interest rate record.'),
      )
      .describe(
        `Interest rate records, newest first. Whole in mode=latest — a month is a bounded set. In mode=series an inline preview of at most ${SERIES_PREVIEW_LIMIT} rows; compare its length against total_records to detect the cap, and reach the rest through canvas_id when one is returned.`,
      ),
    total_records: z
      .number()
      .describe(
        'In mode=latest, the number of rows in rates. In mode=series, the full upstream match — larger than rates.length whenever the preview cap applied.',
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
    const { mode, notices: segments } = resolveDateMode(input, ctx);
    let securityType = input.security_type?.trim() ?? '';

    const { startDate, endDate } = fiscalDates(input, ctx, RATES_ENDPOINT);

    // security_desc carries security_type; record_date carries start_date (gte) and end_date (lte).
    const fetchRates = createEndpointFetcher({
      ctx,
      endpoint: RATES_ENDPOINT,
      budgetStart: Date.now(),
      reads: ['record_date', 'security_type_desc', 'security_desc', 'avg_interest_rate_amt'],
      inputFor: (field, value) =>
        field === 'security_desc'
          ? 'security_type'
          : value === startDate
            ? 'start_date'
            : 'end_date',
    });

    const ratesOpts: PageOptions = {
      sort: '-record_date',
      pageSize: mode === 'latest' ? LATEST_PAGE_SIZE : SERIES_PAGE_SIZE,
    };

    if (securityType) {
      ratesOpts.filters = [{ field: 'security_desc', operator: 'eq', value: securityType }];
    }

    const hasDateRange = mode === 'series' && Boolean(startDate || endDate);

    if (mode === 'series') {
      const seriesFilters = ratesOpts.filters ? [...ratesOpts.filters] : [];
      if (startDate) {
        seriesFilters.push({ field: 'record_date', operator: 'gte', value: startDate });
      }
      if (endDate) {
        seriesFilters.push({ field: 'record_date', operator: 'lte', value: endDate });
      }
      if (seriesFilters.length) ratesOpts.filters = seriesFilters;
    }

    let envelope = await fetchRates(ratesOpts);
    if (!envelope.meta['total-count'] && securityType) {
      const lookup = await securityLookup(ctx, fetchRates, securityType, hasDateRange);
      if (lookup.match) {
        securityType = lookup.match;
        segments.push(
          `Resolved security_type "${input.security_type}" to ${lookup.field} "${securityType}".`,
        );
        envelope = await fetchRates({
          ...ratesOpts,
          filters: [
            { field: lookup.field, operator: 'eq', value: securityType },
            ...(ratesOpts.filters?.slice(1) ?? []),
          ],
        });
        if (!envelope.meta['total-count'])
          segments.push(
            `No records matched. Published dates for ${securityType} run from ${lookup.oldest} to ${lookup.newest} (end-of-month). Widen start_date/end_date to cover that span.`,
          );
      } else if (lookup.notice) segments.push(lookup.notice);
    }
    const totalRecords = envelope.meta['total-count'];
    if (!totalRecords) {
      if (!securityType)
        segments.push(
          mode === 'series'
            ? 'No interest rate records found in that date range. Records are end-of-month — widen start_date/end_date to cover a month end.'
            : 'No interest rate records found.',
        );
      ctx.enrich.notice(segments.join(' '));
      return { as_of_date: '', rates: [], total_records: 0 };
    }

    // For latest mode, scope to the most-recent record_date only
    let rows = envelope.data;
    const asOfDate = rows[0]?.['record_date'] ?? '';

    if (mode === 'latest' && asOfDate) {
      rows = rows.filter((r) => r['record_date'] === asOfDate);
    }

    ctx.log.info('Interest rates fetched', {
      mode,
      asOfDate,
      rows: rows.length,
      totalRecords,
    });

    const inline = mode === 'series' ? rows.slice(0, SERIES_PREVIEW_LIMIT) : rows;
    const preview = inline.map((r) => ({
      record_date: r['record_date'] ?? '',
      security_type: r['security_type_desc'] ?? '',
      security_desc: r['security_desc'] ?? '',
      avg_interest_rate_pct: r['avg_interest_rate_amt'] ?? '',
    }));

    // Spill to canvas when canvas_id provided or series > 200 rows
    const shouldSpill =
      mode === 'series' &&
      ((input.canvas_id !== undefined && input.canvas_id !== '') || totalRecords > 200);

    const { canvasId, canvasExpiresAt } = shouldSpill
      ? await maybeRegisterDataframe(ctx, getCanvasBridge(), envelope.data, {
          rows: envelope.data,
          sourceTool: 'treasury_get_interest_rates',
          queryParams: {
            mode,
            security_type: securityType || undefined,
            start_date: startDate,
            end_date: endDate,
          },
        })
      : {};

    /**
     * The cap is unconditional, so the disclosure keys on the arithmetic rather
     * than on a canvas being present: the inline array is short whenever fewer
     * rows come back than were retrieved, and an install where
     * CANVAS_PROVIDER_TYPE=none and nothing absorbs the remainder is
     * exactly the case that needs saying so.
     *
     * A month is bounded (17 rows at its widest), so mode=latest returns whole.
     */
    const previewIsShort = preview.length < rows.length;

    /**
     * Both disclosures write the same `notice` key, so they are composed into
     * one string — `ctx.enrich.notice`, and the `notice` that
     * `ctx.enrich.truncated` writes, are last-wins.
     */
    if (previewIsShort) {
      segments.push(`Showing ${preview.length} of ${rows.length} retrieved rows inline.`);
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
      segments.push(stagingNotice(canvasId, rows.length));
    } else if (shouldSpill) {
      segments.push(
        'The retrieved set could not be staged — DataCanvas requires CANVAS_PROVIDER_TYPE=duckdb on the server. Narrow start_date/end_date or filter security_type to bring the range inline.',
      );
    } else if (previewIsShort) {
      segments.push(
        'Pass canvas_id (requires CANVAS_PROVIDER_TYPE=duckdb) to reach the full set with treasury_dataframe_query, or narrow start_date/end_date.',
      );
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
      as_of_date: asOfDate,
      rates: preview,
      total_records: mode === 'latest' ? rows.length : totalRecords,
      ...(canvasId !== undefined && { canvas_id: canvasId }),
      ...(canvasExpiresAt !== undefined && { canvas_expires_at: canvasExpiresAt }),
    };
  },

  format: (result) => {
    const lines: string[] = [];
    if (result.as_of_date) lines.push(`**As of:** ${markdownValue(result.as_of_date)}`);
    /**
     * Keyed on the arithmetic, not on a canvas being present — a preview is
     * short whether or not anything absorbed the rows it left out.
     */
    const truncated =
      result.rates.length < result.total_records
        ? ` (showing ${result.rates.length} of ${result.total_records})`
        : '';
    lines.push(`**Records:** ${result.total_records}${truncated}`);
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
    lines.push('| Date | Type | Security | Rate (%) |');
    lines.push('| --- | --- | --- | --- |');
    for (const r of result.rates) {
      /**
       * Upstream reports a rate it does not have as the string "null", which
       * structuredContent carries as is; a percent sign after it would state a
       * rate of "null", so it renders as the bare word.
       */
      const rate =
        r.avg_interest_rate_pct === 'null'
          ? r.avg_interest_rate_pct
          : `${markdownValue(r.avg_interest_rate_pct)}%`;
      lines.push(
        `| ${markdownValue(r.record_date)} | ${markdownValue(r.security_type)} | ${markdownValue(r.security_desc)} | ${rate} |`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

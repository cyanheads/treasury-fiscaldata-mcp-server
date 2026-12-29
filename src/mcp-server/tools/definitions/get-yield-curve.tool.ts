/**
 * @fileoverview Daily nominal and real Treasury par yield curves.
 * @module mcp-server/tools/definitions/get-yield-curve
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { resolveDateMode } from '@/mcp-server/tools/date-mode.js';
import { markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { getCanvasBridge, maybeRegisterDataframe } from '@/services/canvas-bridge/canvas-bridge.js';
import {
  invalidDateMessage,
  invalidDateRecovery,
  normalizeFiscalDate,
  todayEasternDate,
} from '@/services/fiscal-data/date-input.js';
import { fetchYieldCurve } from '@/services/yield-curve/yield-curve-service.js';

const PREVIEW = 20;
const Curve = z.enum(['nominal', 'real']);

/** Read daily market yields directly from Treasury's XML feeds. */
export const getYieldCurveTool = tool('treasury_get_yield_curve', {
  title: 'Get Treasury Yield Curve',
  description:
    'Read daily Treasury par yields from closing market bid prices, in percent by maturity. These differ from auction results and the average coupons on outstanding debt in treasury_get_interest_rates. Get the latest curve, a specific date with up to 7 days of lookback, or a series with the newest 20 observations inline. Stage the full series with canvas_id or automatically above 500 rows.',
  annotations: { readOnlyHint: true, idempotentHint: true },
  input: z.object({
    curve: Curve.default('nominal').describe(
      'Nominal Treasury yields from 1990-01-02 or real TIPS yields from 2003-01-02.',
    ),
    mode: z
      .enum(['latest', 'date', 'series'])
      .default('latest')
      .describe(
        'Latest published curve by default. With latest, date selects date mode and either range bound selects series.',
      ),
    date: z
      .string()
      .optional()
      .describe(
        'Observation date (YYYY-MM-DD) through today in US Eastern time. If unpublished, use the closest prior observation within 7 days. Omit range bounds.',
      ),
    start_date: z
      .string()
      .optional()
      .describe('Inclusive series start (YYYY-MM-DD). Defaults to the first published date.'),
    end_date: z
      .string()
      .optional()
      .describe('Inclusive series end (YYYY-MM-DD). Defaults to today in US Eastern time.'),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Any nonblank value requests staging for a series. The server assigns the table name. Requires CANVAS_PROVIDER_TYPE=duckdb.',
      ),
  }),
  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A calendar date is invalid or conflicts with the selected mode or range.',
      recovery:
        'Use a YYYY-MM-DD date alone or inclusive start_date and end_date bounds in chronological order.',
    },
    {
      reason: 'no_data_for_date',
      code: JsonRpcErrorCode.NotFound,
      when: 'Date mode lacks a date, the date is in the future, or no observation exists within the preceding 7 days including the requested date.',
      recovery:
        'Supply date as YYYY-MM-DD within the published period through today (US Eastern), or use mode=latest without dates.',
    },
    {
      reason: 'invalid_yield_feed',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Treasury returned malformed XML, no usable observations or unexpected values.',
      recovery: 'Check the Treasury yield feed before retrying this period.',
      thrownBy: 'service',
    },
    {
      reason: 'missing_yield_feed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A Treasury feed is missing inside its publication period.',
      recovery: 'Retry when Treasury restores the missing period or choose another range.',
      thrownBy: 'service',
    },
  ],
  enrichment: {
    truncated: z.boolean().optional().describe('True when only a preview is inline.'),
    shown: z.number().optional().describe('Number of observations shown inline.'),
    cap: z.number().optional().describe('Inline preview limit.'),
    notice: z
      .string()
      .optional()
      .describe('Mode inference, prior observation, empty range, preview and staging guidance.'),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },
  output: z.object({
    curve: Curve.describe('Requested yield curve.'),
    unit: z.literal('percent').describe('Unit for every maturity.'),
    date: z.string().optional().describe('Requested date in date mode, before any lookback.'),
    start_date: z.string().optional().describe('Requested inclusive series start when supplied.'),
    end_date: z.string().optional().describe('Requested inclusive series end when supplied.'),
    rows: z
      .array(
        z
          .object({ record_date: z.string().describe('Treasury observation date (YYYY-MM-DD).') })
          .catchall(z.string())
          .describe('Daily curve with BC_* nominal or TC_* real maturity columns.'),
      )
      .describe(
        'Newest first, up to 20 rows. Decimal strings preserve Treasury precision. "null" means unpublished.',
      ),
    total_records: z.number().describe('Number of observations matching the request.'),
    retrieved_records: z.number().describe('Observations fetched before the inline preview limit.'),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Assigned DuckDB table for treasury_dataframe_describe and treasury_dataframe_query.',
      ),
    canvas_expires_at: z.string().optional().describe('ISO 8601 expiry fixed at staging.'),
  }),
  async handler(input, ctx) {
    const { mode, notices } = resolveDateMode(input, ctx);
    function normalized(key: 'date' | 'start_date' | 'end_date') {
      const raw = input[key];
      if (!raw?.trim()) return;
      const parsed = normalizeFiscalDate(raw);
      if (!parsed.ok)
        throw ctx.fail('invalid_filter', invalidDateMessage(key, raw), {
          input: key,
          recovery: { hint: invalidDateRecovery(key) },
        });
      return parsed.value;
    }
    const today = todayEasternDate();
    const { curve } = input;
    const date = normalized('date');
    const start = normalized('start_date');
    const end = normalized('end_date');
    if (start && end && start > end)
      throw ctx.fail('invalid_filter', 'start_date must be on or before end_date.');
    if (mode === 'date') {
      if (!date) throw ctx.fail('no_data_for_date', 'mode=date requires a date (YYYY-MM-DD).');
      if (date > today)
        throw ctx.fail(
          'no_data_for_date',
          `Future date ${date} is after today (${today} US Eastern).`,
        );
    }
    const rows = await fetchYieldCurve(
      mode === 'series'
        ? { curve, today, mode, start, end }
        : date
          ? { curve, today, mode: 'date', date }
          : { curve, today, mode: 'latest' },
      ctx,
    );
    const count = rows.length;
    const latest = rows[0]?.record_date;
    if (!latest) {
      if (date)
        throw ctx.fail(
          'no_data_for_date',
          `No ${curve} yield curve on or within 7 days before ${date}.`,
        );
      notices.push(
        `No ${curve} observations matched. Widen the date range or use mode=latest without dates.`,
      );
    } else if (date && latest !== date) {
      notices.push(
        `No published ${curve} curve for ${date}. Returning the prior observation from ${latest}.`,
      );
    } else if (mode === 'latest' && !latest.startsWith(today.slice(0, 7))) {
      notices.push(
        `Using the most recent ${curve} observation from the previous month (${latest}).`,
      );
    }
    const stage =
      mode === 'series' && count > 0 && (Boolean(input.canvas_id?.trim()) || count > 500);
    const bounds = { ...(start && { start_date: start }), ...(end && { end_date: end }) };
    const { canvasId, canvasExpiresAt } = stage
      ? await maybeRegisterDataframe(ctx, getCanvasBridge(), rows, {
          rows,
          sourceTool: 'treasury_get_yield_curve',
          queryParams: { mode, curve, ...bounds },
        })
      : {};
    ctx.signal.throwIfAborted();
    if (count > PREVIEW) notices.push(`Showing ${PREVIEW} of ${count} retrieved rows inline.`);
    if (canvasId) {
      notices.push(
        `All ${count} observations are staged in ${canvasId}. Inspect with treasury_dataframe_describe and query with treasury_dataframe_query. Columns are VARCHAR. Use CAST(NULLIF(${curve === 'nominal' ? 'BC_10YEAR' : 'TC_10YEAR'}, 'null') AS DECIMAL(10,4)) for arithmetic, numeric comparisons, ORDER BY, MIN and MAX.`,
      );
    } else if (stage) {
      notices.push(
        'The series could not be staged. DataCanvas requires CANVAS_PROVIDER_TYPE=duckdb. Narrow the range for inline results.',
      );
    } else if (count > PREVIEW) {
      notices.push(
        'Pass canvas_id to stage the full series for treasury_dataframe_query or narrow the range.',
      );
    }
    if (count > PREVIEW)
      ctx.enrich.truncated({ shown: PREVIEW, cap: PREVIEW, guidance: notices.join(' ') });
    else if (notices.length) ctx.enrich.notice(notices.join(' '));
    return {
      curve,
      unit: 'percent' as const,
      ...(date && { date }),
      ...bounds,
      rows: rows.slice(0, PREVIEW),
      total_records: count,
      retrieved_records: count,
      ...(canvasId && { canvas_id: canvasId }),
      ...(canvasExpiresAt && { canvas_expires_at: canvasExpiresAt }),
    };
  },
  format(result) {
    const lines = [
      `**Treasury ${result.curve} par yields (${result.unit})** — ${result.total_records} total observations, ${result.retrieved_records} retrieved.`,
    ];
    if (result.date) lines.push(`Requested date: ${result.date}`);
    if (result.start_date) lines.push(`From: ${result.start_date}`);
    if (result.end_date) lines.push(`Through: ${result.end_date}`);
    if (result.canvas_id) lines.push(`Table: \`${result.canvas_id}\``);
    if (result.canvas_expires_at) lines.push(`Expires: ${result.canvas_expires_at}`);
    const first = result.rows[0];
    if (first) {
      const columns = Object.keys(first);
      lines.push(
        '',
        `| ${columns.map(markdownValue).join(' | ')} |`,
        `| ${columns.map(() => '---').join(' | ')} |`,
      );
      for (const row of result.rows)
        lines.push(`| ${columns.map((key) => markdownValue(row[key] ?? 'null')).join(' | ')} |`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

/**
 * @fileoverview Date selection for Treasury convenience tools.
 * @module mcp-server/tools/date-mode
 */
import type { TypedFail } from '@cyanheads/mcp-ts-core';
import {
  invalidDateMessage,
  invalidDateRecovery,
  normalizeFiscalDate,
} from '@/services/fiscal-data/date-input.js';

interface DateInput {
  canvas_id?: string | undefined;
  date?: string | undefined;
  end_date?: string | undefined;
  mode: 'latest' | 'date' | 'series';
  start_date?: string | undefined;
}

/** Resolve nonblank dates before any request. Exchange rates use date as a latest-mode cutoff. */
export function resolveDateMode(
  input: DateInput,
  ctx: { fail: TypedFail<'invalid_filter'> },
  dateMode: 'date' | 'latest' = 'date',
) {
  const notices: string[] = [];
  const range = (['start_date', 'end_date'] as const).filter((key) => input[key]?.trim());
  const hasDate = Boolean(input.date?.trim());
  let mode = input.mode;
  if ((hasDate && (range.length || mode === 'series')) || (mode === 'date' && range.length)) {
    const hint = `Use date alone with mode=${dateMode}, or start_date and/or end_date with mode=series.`;
    throw ctx.fail(
      'invalid_filter',
      `Conflicting date inputs for mode=${mode}: ${[...(hasDate ? ['date'] : []), ...range].join(', ')}. ${hint}`,
      { recovery: { hint } },
    );
  }
  if (mode === 'latest') {
    if (range.length) mode = 'series';
    else if (hasDate) mode = dateMode;
    if (mode !== 'latest') notices.push(`Using mode=${mode} for the supplied dates.`);
  }
  if (mode !== 'series' && input.canvas_id?.trim()) {
    notices.push('Only mode=series stages a table. No table was created for canvas_id.');
  }
  return { mode, notices };
}

/** After mode resolution, any nonblank bounds imply a series. Leave commas for the endpoint fetcher's own refusal. */
export function fiscalDates(
  input: DateInput,
  ctx: { fail: TypedFail<'invalid_filter'> },
  endpoint: string,
) {
  function resolve(key: 'date' | 'start_date' | 'end_date') {
    const raw = input[key];
    if (!raw?.trim()) return;
    if (raw.includes(',')) return raw;
    const parsed = normalizeFiscalDate(raw);
    if (!parsed.ok) {
      throw ctx.fail('invalid_filter', invalidDateMessage(key, raw), {
        endpoint,
        input: key,
        value: raw,
        recovery: { hint: invalidDateRecovery(key) },
      });
    }
    return parsed.value;
  }
  return { startDate: resolve('start_date'), endDate: resolve('end_date'), date: resolve('date') };
}

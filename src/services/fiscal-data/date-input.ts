/**
 * @fileoverview Calendar-validated Fiscal Data date normalization and Eastern-time
 * calendar arithmetic shared across convenience tools and `treasury_query_dataset`.
 *
 * The Fiscal Data API compares `DATE` columns lexicographically as `YYYY-MM-DD`
 * strings, so non-zero-padded dates return empty on `eq`/`in` and silently
 * corrupt `gte`/`lte` ranges. Unambiguous `YYYY-M-D` inputs are normalized here;
 * partial, ambiguous, or impossible calendar dates are rejected before hitting
 * the API.
 *
 * @module services/fiscal-data/date-input
 */

const ISO_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

const EASTERN_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Outcome of parsing and normalizing a Fiscal Data date string. */
export type ParseFiscalDateResult =
  { ok: true; value: string; normalized: boolean } | { ok: false; raw: string };

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Trim and zero-pad an unambiguous `YYYY-M-D` calendar date to `YYYY-MM-DD`.
 * Rejects partial dates (`YYYY`, `YYYY-MM`), slash/locale formats, timestamps,
 * non-date prose, and impossible calendar dates (e.g. `2026-02-30`).
 */
export function normalizeFiscalDate(raw: string): ParseFiscalDateResult {
  const trimmed = raw.trim();
  // Fast length bound before regex: `YYYY-M-D` is 8 chars, `YYYY-MM-DD` is 10.
  if (trimmed.length < 8 || trimmed.length > 10) {
    return { ok: false, raw };
  }

  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) {
    return { ok: false, raw };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return { ok: false, raw };
  }

  const value = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { ok: true, value, normalized: value !== raw };
}

/**
 * Subtract a non-negative number of calendar days from a validated `YYYY-MM-DD`
 * date string, returning `YYYY-MM-DD`.
 */
export function subtractDays(isoDate: string, days: number): string {
  const [yearStr, monthStr, dayStr] = isoDate.split('-');
  const d = new Date(0);
  d.setUTCFullYear(Number(yearStr), Number(monthStr) - 1, Number(dayStr) - days);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Current calendar date (`YYYY-MM-DD`) in US Eastern time (`America/New_York`),
 * Treasury's publication timezone.
 */
export function todayEasternDate(now: Date = new Date()): string {
  const parts = EASTERN_DATE_FORMATTER.formatToParts(now);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

/** Caller-facing error message for an invalid Fiscal Data date input. */
export function invalidDateMessage(fieldName: string, raw: string): string {
  return `Invalid date "${raw}" for ${fieldName}: expected a valid calendar date in YYYY-MM-DD format (e.g. 2026-05-28).`;
}

/** Caller-facing recovery hint for an invalid Fiscal Data date input. */
export function invalidDateRecovery(fieldName: string): string {
  return `Pass ${fieldName} as a valid calendar date in YYYY-MM-DD format (e.g. 2026-05-28).`;
}

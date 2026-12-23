/**
 * @fileoverview Unit tests for Fiscal Data date normalization and Eastern-time
 * calendar arithmetic (`src/services/fiscal-data/date-input.ts`).
 *
 * The full value matrix lives at this shared seam; per-tool suites verify
 * wiring and error contracts without duplicating the whole table.
 *
 * @module tests/services/date-input.test
 */

import { describe, expect, it } from 'vitest';
import {
  invalidDateMessage,
  invalidDateRecovery,
  normalizeFiscalDate,
  subtractDays,
  todayEasternDate,
} from '@/services/fiscal-data/date-input.js';

describe('normalizeFiscalDate', () => {
  it.each([
    ['2026-05-28', '2026-05-28', false],
    ['1993-04-01', '1993-04-01', false],
    ['2024-02-29', '2024-02-29', false],
    ['2000-02-29', '2000-02-29', false],
    ['2026-5-28', '2026-05-28', true],
    ['2025-07-4', '2025-07-04', true],
    ['2025-7-04', '2025-07-04', true],
    ['2025-7-4', '2025-07-04', true],
    ['2024-2-29', '2024-02-29', true],
    [' 2026-05-28 ', '2026-05-28', true],
    ['\t2026-5-8\n', '2026-05-08', true],
    ['0001-1-1', '0001-01-01', true],
    ['9999-12-31', '9999-12-31', false],
  ])('accepts %j as %s (normalized=%s)', (input, expected, normalized) => {
    expect(normalizeFiscalDate(input)).toEqual({
      ok: true,
      value: expected,
      normalized,
    });
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['prose', 'yesterday'],
    ['today word', 'today'],
    ['partial year', '2025'],
    ['partial year-month', '2025-07'],
    ['impossible Feb 30', '2026-02-30'],
    ['non-leap Feb 29', '2025-02-29'],
    ['century non-leap Feb 29', '1900-02-29'],
    ['impossible Apr 31', '2025-04-31'],
    ['month zero', '2025-00-10'],
    ['month 13', '2025-13-01'],
    ['day zero', '2025-05-00'],
    ['day 32', '2025-05-32'],
    ['year zero', '0000-01-01'],
    ['slashes Y/M/D', '2026/05/28'],
    ['ambiguous US slashes', '05/28/2026'],
    ['ISO timestamp', '2026-05-28T00:00:00Z'],
    ['compact digits', '20260528'],
    ['extra trailing chars', '2026-05-28abc'],
    ['two-digit year', '26-05-28'],
    ['three-digit day', '2026-05-028'],
    ['embedded comma', '2026-05-28,x:eq:1'],
    ['literal null', 'null'],
  ])('rejects %s (%j)', (_label, input) => {
    expect(normalizeFiscalDate(input)).toEqual({ ok: false, raw: input });
  });
});

describe('subtractDays', () => {
  it.each([
    ['2025-07-04', 7, '2025-06-27'],
    ['2025-07-04', 0, '2025-07-04'],
    ['2026-01-01', 7, '2025-12-25'],
    ['2024-03-03', 7, '2024-02-25'],
    ['2025-03-03', 7, '2025-02-24'],
    ['1993-04-01', 7, '1993-03-25'],
  ])('subtractDays(%s, %i) -> %s', (isoDate, days, expected) => {
    expect(subtractDays(isoDate, days)).toBe(expected);
  });
});

describe('todayEasternDate', () => {
  it('uses US Eastern date across UTC midnight in EST (winter)', () => {
    // 2026-12-24T04:59:59Z is 2026-12-23 23:59:59 EST
    expect(todayEasternDate(new Date('2026-12-24T04:59:59Z'))).toBe('2026-12-23');
    // 2026-12-24T05:00:00Z is 2026-12-24 00:00:00 EST
    expect(todayEasternDate(new Date('2026-12-24T05:00:00Z'))).toBe('2026-12-24');
  });

  it('uses US Eastern date across UTC midnight in EDT (summer)', () => {
    // 2026-07-05T03:59:59Z is 2026-07-04 23:59:59 EDT
    expect(todayEasternDate(new Date('2026-07-05T03:59:59Z'))).toBe('2026-07-04');
    // 2026-07-05T04:00:00Z is 2026-07-05 00:00:00 EDT
    expect(todayEasternDate(new Date('2026-07-05T04:00:00Z'))).toBe('2026-07-05');
  });
});

describe('invalidDateMessage and invalidDateRecovery', () => {
  it('names the parameter/field and YYYY-MM-DD', () => {
    expect(invalidDateMessage('start_date', 'yesterday')).toContain('start_date');
    expect(invalidDateMessage('start_date', 'yesterday')).toContain('yesterday');
    expect(invalidDateMessage('start_date', 'yesterday')).toContain('YYYY-MM-DD');
    expect(invalidDateRecovery('start_date')).toContain('start_date');
    expect(invalidDateRecovery('start_date')).toContain('YYYY-MM-DD');
  });
});

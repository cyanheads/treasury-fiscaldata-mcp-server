/**
 * @fileoverview Mode inference and conflicting convenience-tool inputs.
 * @module tests/tools/date-mode.test
 */
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { resolveDateMode } from '@/mcp-server/tools/date-mode.js';
import { getDebtTool } from '@/mcp-server/tools/definitions/get-debt.tool.js';

describe('convenience date modes', () => {
  const ctx = createMockContext({ errors: getDebtTool.errors });
  const date = '2025-09-10';
  it('distinguishes point lookups from exchange cutoffs and ignores blanks', () => {
    expect(resolveDateMode({ mode: 'latest', date }, ctx).mode).toBe('date');
    expect(resolveDateMode({ mode: 'latest', date }, ctx, 'latest').mode).toBe('latest');
    expect(resolveDateMode({ mode: 'latest', date: ' ', start_date: ' ' }, ctx)).toEqual({
      mode: 'latest',
      notices: [],
    });
    expect(
      resolveDateMode({ mode: 'latest', end_date: date, canvas_id: 'stage' }, ctx).notices,
    ).toEqual(['Using mode=series for the supplied dates.']);
    expect(resolveDateMode({ mode: 'latest', canvas_id: 'stage' }, ctx).notices[0]).toContain(
      'canvas_id',
    );
  });
  it.each([
    { mode: 'date', start_date: date },
    { mode: 'latest', date, end_date: date },
    { mode: 'series', date },
  ] as const)('refuses conflicting inputs %j', (input) => {
    expect(() => resolveDateMode(input, ctx)).toThrow(/Conflicting date inputs/);
  });
});

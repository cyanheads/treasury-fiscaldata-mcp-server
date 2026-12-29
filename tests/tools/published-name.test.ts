/**
 * @fileoverview Exact, folded and ambiguous Treasury names.
 * @module tests/tools/published-name.test
 */
import { expect, it } from 'vitest';
import { publishedName } from '@/mcp-server/tools/published-name.js';

const names = new Set([
  'TotalMarketable',
  'Total Marketable',
  'Treasury Floating Rate Notes (FRN)',
  'Treasury Inflation-Protected Securities (TIPS)',
  "Cote D'Ivoire",
  'Trinidad & Tobago',
  'Curacao',
  'Guinea Bissau',
  'Japan',
  'Korea',
  'Mexico',
]);
it.each([
  ['TotalMarketable', 'TotalMarketable'],
  ['Côte d’Ivoire', "Cote D'Ivoire"],
  ['FRN', 'Treasury Floating Rate Notes (FRN)'],
  ['tips', 'Treasury Inflation-Protected Securities (TIPS)'],
  ['Trinidad and Tobago', 'Trinidad & Tobago'],
  ['Curaçao', 'Curacao'],
  ['Guinea-Bissau', 'Guinea Bissau'],
  [' Japan ', 'Japan'],
])('resolves %s', (input, expected) => {
  expect(publishedName(input, names, true).match).toBe(expected);
});
it('keeps suggestions separate from matches', () => {
  expect(publishedName('totalmarketable', names)).toEqual({
    match: undefined,
    suggestions: ['TotalMarketable', 'Total Marketable'],
  });
  expect(publishedName('Mexico-Peso', names)).toEqual({
    match: undefined,
    suggestions: ['Mexico'],
  });
  expect(publishedName('South Korea', names)).toEqual({ match: undefined, suggestions: ['Korea'] });
  expect(publishedName('FRN', names).match).toBeUndefined();
});

/**
 * @fileoverview Array input for Treasury names that cannot contain commas.
 * @module mcp-server/tools/name-list
 */
import { z } from '@cyanheads/mcp-ts-core';

/** Leave JSON arrays and blanks to the framework. Its scalar-to-array repair skips transforms. */
export const nameList = z.preprocess((value, ctx) => {
  if (typeof value !== 'string') return value;
  const first = value.trimStart()[0];
  if (!first || first === '[' || first === '{') return value;
  if (!value.includes(',')) return /[\n\v\f\r\x85\p{Zl}\p{Zp}]/u.test(value) ? value : [value];
  const names = value.split(',').map((name) => name.trim());
  if (names.includes('')) {
    ctx.addIssue({
      code: 'custom',
      message: 'Remove empty entries from the comma-separated list.',
    });
    return z.NEVER;
  }
  return names;
}, z.array(z.string()));

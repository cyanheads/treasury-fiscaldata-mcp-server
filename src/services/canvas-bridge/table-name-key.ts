/** @fileoverview DuckDB table-name comparisons for describe and drop. */

/** Fold ASCII letters only. Unicode lowercasing also maps the Kelvin sign to k. */
export function tableNameKey(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

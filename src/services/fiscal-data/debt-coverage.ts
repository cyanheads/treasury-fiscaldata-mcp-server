/**
 * @fileoverview Historical coverage shared by the debt tool and dataset catalog.
 * @module services/fiscal-data/debt-coverage
 */

/** Treasury publishes total debt even on dates when it omits both components. */
export const DEBT_COVERAGE =
  'The public/intragovernmental split first appears on 1997-09-30. Both components read "null" before then and on some dates through 2005-03-30.';

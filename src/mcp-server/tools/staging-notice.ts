/** @fileoverview SQL guidance for a staged Fiscal Data series. */

/** The stored table contains all fetched rows even when the tool previews only a few. */
export function stagingNotice(canvasId: string, rowCount: number): string {
  return `The full retrieved set (${rowCount} rows) is staged as table "${canvasId}". Read its column schema with treasury_dataframe_describe, then query it with treasury_dataframe_query. Every column is VARCHAR. CAST to DECIMAL or DATE before arithmetic, numeric comparisons, ORDER BY, MIN or MAX.`;
}

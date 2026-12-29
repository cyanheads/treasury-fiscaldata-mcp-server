/**
 * @fileoverview Historical Treasury feeds that retain their original schemas.
 * @module services/fiscal-data/superseded-endpoints
 */

const replacements = new Map([
  ['/v1/accounting/od/auctions_query', '/v1/accounting/od/treasury_securities_auctions_v2'],
  ['/v1/accounting/od/upcoming_auctions', '/v1/accounting/od/upcoming_auctions_v2'],
  ['/v1/accounting/od/frn_daily_indexes', '/v1/accounting/od/frn_daily_indexes_v2'],
  ['/v1/accounting/od/tips_cpi_data_summary', '/v1/accounting/od/tips_cpi_data_summary_v2'],
  ['/v1/accounting/od/tips_cpi_data_detail', '/v1/accounting/od/tips_cpi_data_detail_v2'],
]);

/** Following a replacement automatically would change the caller's columns. */
export function replacementNotice(endpoint: string): string | undefined {
  const replacement = replacements.get(endpoint);
  if (!replacement) return undefined;
  const history =
    endpoint === '/v1/accounting/od/tips_cpi_data_detail'
      ? ' For index_date before 2026-12-01, history is on the original path while available.'
      : '';
  return `Treasury superseded this historical endpoint. Use ${replacement} for current data and check its field names.${history}`;
}

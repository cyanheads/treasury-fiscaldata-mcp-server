---
name: treasury-fiscaldata-guide
description: "Use treasury_* tools for multi-step Treasury fiscal analysis: establish comparable reporting periods, retrieve complete datasets, and analyze staged tables without double-counting fiscal totals."
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

Use this server for Treasury fiscal accounts, debt outstanding, monthly average borrowing costs, daily market par yields and quarterly reporting exchange rates. For a ten-year market yield choose `treasury_get_yield_curve`. Auction awards show the outcome of a sale and average rates describe outstanding debt. Spot FX requires a market data source.

## Identifiers

Search `treasury_list_datasets` by subject, path or field. Follow `next_offset` while present. Use `limit: 10` or less to see field names and types. A search miss can reflect a different term or a new endpoint. If you already know the path, call `treasury_query_dataset` with `page_size: 1` and no `fields` to inspect its columns. Prefer current auction paths for new reports. For TIPS detail before December 2026, follow the catalog’s historical path.

To discover a column’s vocabulary, select that field alone without filters and page through the distinct values. Generic text filters use the published spelling. The exchange and interest tools can resolve unambiguous spelling variants. Check the returned name before combining series.

The input `canvas_id` requests staging; it does not choose a table name or identify a destination canvas. The returned `canvas_id` is the server-assigned table name. Use that returned name for dataframe inspection and SQL. A SQL result persisted with `register_as` instead returns its name in `registered_as`.

## Gates

- Establish coverage before calculating a total, minimum, maximum or trend. A generic call retrieves one page by default. With staging, a single table can cover up to five consecutive pages. Distinguish the preview length, staged row count and total matching rows. For convenience series compare `retrieved_records` with `total_records`.
- Keep record identity in a field selection. A generic query that names `fields` returns the distinct combinations of those fields, and `total_count` and `total_pages` count those combinations, not records; two records that agree on every selected field come back as one row. On the Daily and Monthly Treasury Statements the merged row carries the sum of their amounts, so "November" selected from MTS Table 1 without `classification_id` adds two fiscal years together. Before counting or summing a selection, include the fields that identify a record, such as `record_date` on `debt_to_penny`.
- Verify that each staged table exists and inspect its provenance and schema before SQL. Staging can fail or be unavailable, and tables expire. An absent table requires re-fetching the source data, not inventing a table name.
- Use the staged schema rather than convenience-response property names. For example, a debt response's `total_debt` corresponds to the raw staged column `tot_pub_debt_out_amt`; interest responses rename `avg_interest_rate_amt` to `avg_interest_rate_pct` inline.
- Align row dates before comparing series. A filtered interest-rate latest result can be the last published month for a discontinued security type. Filtered exchange-rate latest results can span quarters; the top-level newest date does not date every row. Use a common reporting period or disclose the difference.
- Inspect fiscal row structure before aggregating. MTS hierarchy rows and MSPD security roll-ups include totals alongside components. Select a published total or mutually exclusive components; do not sum both. Discover the relevant identifiers and labels from the selected period rather than assuming fixed labels.
- Match units and period basis before combining measures. Some catalog datasets use millions or billions. A monthly amount and a fiscal-year-to-date amount are different measures; summing successive FYTD snapshots counts earlier months repeatedly. Preserve missing values rather than converting the string `"null"` into zero.
- Check SQL coverage as well as source coverage. `row_count_capped` means the response count is a cap, not the full result size; a smaller preview can hide additional rows even when the count is exact. Materializing a SQL result cannot restore source pages that were never staged.

## Core chain

Choose the fiscal measure and reporting period → discover endpoint, fields, and actual category values → retrieve the required pages or series → inspect staged schemas and coverage → calculate on comparable rows → report the measure, units, period, and any remaining coverage limit.

## Workflows

**Staged analysis.** Treasury source tools can stage results as DataCanvas tables, and the response carries a `canvas_id`. Call `treasury_dataframe_describe` for the staged table and column names before writing SQL, then `treasury_dataframe_query` with a read-only query. Each source staging request creates a separate table on the tenant's shared canvas; passing a previous output name back as input does not append rows. Tables expire, so retain the source selection needed to fetch them again.

**Multi-page pull.** Supply `canvas_id` with `page_count: 5` and `preview: 0` for a large SQL-only pull. Follow the next page number in the notice. Keep endpoint, fields, filters, sort and page size fixed. Inspect each table’s provenance and combine disjoint ranges with `UNION ALL` before aggregating. Reconcile changes in source totals across calls before claiming complete coverage.

**Latest comparison.** Compare rates on a shared observation date. For reporting exchange rates, set `date` to exclude later amendments. A series filters the quarter-end `record_date` instead. Keep both dates and the currency label because a country can report several currencies. Check [Treasury’s reporting guidance](https://fiscal.treasury.gov/resources/reporting-rates-exchange) separately for transaction periods.

**Yield spread.** Compare nominal maturities on the same row. Subtract `BC_2YEAR` from `BC_10YEAR` for the ten-year minus two-year spread in percentage points. A negative spread is an inversion for that pair. Use `TC_*` for real yields. Skip missing maturities, keep published zeroes and report the actual observation date after a holiday lookup.

**Fiscal breakdown.** Inspect a bounded period's hierarchy identifiers, descriptions, and amount columns. Select one consistent level and one period basis, verify units from the dataset description, then aggregate. Keep classification identifiers available so the chosen population remains auditable.

## References

- [SQL analysis patterns](references/sql-analysis.md): missing values, raw column names, disjoint-page unions, and comparable dates.

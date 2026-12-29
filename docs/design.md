# treasury-fiscaldata-mcp-server design

## MCP surface

[Server registration](../src/index.ts) defaults to stateless MCP sessions. Treasury requests are keyless GETs. A shared DataCanvas lets callers query staged tables across calls within the same tenant. Eight tools are available by default. Operators can enable a ninth to remove staged tables.

| Tool definition | Question it answers |
|:---|:---|
| [`treasury_list_datasets`](../src/mcp-server/tools/definitions/list-datasets.tool.ts) | Which Fiscal Data tables and fields cover a topic? |
| [`treasury_query_dataset`](../src/mcp-server/tools/definitions/query-dataset.tool.ts) | Which records or distinct field combinations match these filters? |
| [`treasury_get_debt`](../src/mcp-server/tools/definitions/get-debt.tool.ts) | How much federal debt was outstanding on a business day? |
| [`treasury_get_interest_rates`](../src/mcp-server/tools/definitions/get-interest-rates.tool.ts) | What average rate did Treasury pay on outstanding securities at month end? |
| [`treasury_get_yield_curve`](../src/mcp-server/tools/definitions/get-yield-curve.tool.ts) | What nominal or real par yields did the market imply at each maturity? |
| [`treasury_get_exchange_rates`](../src/mcp-server/tools/definitions/get-exchange-rates.tool.ts) | Which quarterly reporting rates and amendments did Treasury publish? |
| [`treasury_dataframe_describe`](../src/mcp-server/tools/definitions/dataframe-describe.tool.ts) | Which tables are live, what do their columns contain and when do they expire? |
| [`treasury_dataframe_query`](../src/mcp-server/tools/definitions/dataframe-query.tool.ts) | What does a DuckDB SELECT over these tables return? |
| [`treasury_dataframe_drop`](../src/mcp-server/tools/definitions/dataframe-drop.tool.ts) | Can this tenant remove a staged table and its provenance now? |

## Data sources

The [Fiscal Data service](../src/services/fiscal-data/fiscal-data-service.ts) queries `https://api.fiscaldata.treasury.gov/services/api/fiscal_service`. Its JSON responses contain rows in `data` and the field labels, data types and result counts in `meta`. The values in `links` are query fragments. Paging uses `meta["total-pages"]` and `meta["total-count"]`.

| Source | Interpretation |
|:---|:---|
| `/v2/accounting/od/debt_to_penny` | Daily totals in dollars since 1993-04-01. The public and intragovernmental components first appear on 1997-09-30. Both read `"null"` before then and on some dates through 2005-03-30. |
| `/v2/accounting/od/avg_interest_rates` | Monthly average interest rates on debt already issued, including aggregate totals. For the average coupon on outstanding notes, select `Treasury Notes`. |
| `/v1/accounting/od/treasury_securities_auctions_v2` | Auction results and announcements. Pair CUSIP with `comp_auction_close_date`. Check `inflation_protected` and `floating_rate` before comparing awards or yields. |
| `/v1/accounting/od/rates_of_exchange` | Quarterly federal reporting rates, in foreign currency units per USD. Each amendment retains the quarter's `record_date` and has its own `effective_date`. |

Daily market par yields come from [Treasury's XML feeds](https://home.treasury.gov/treasury-daily-interest-rate-xml-feed). For a ten-year market yield, read `BC_10YEAR` on the nominal curve or `TC_10YEAR` on the real (TIPS) curve. Treasury derives these percentages from closing market bids. An auction yield describes a particular sale, while an average coupon describes the stock of outstanding debt.

## Decisions log

### 1. Query statements by table

The Monthly Treasury Statement (MTS) mixes detail, subtotals and totals. A generic sum can count an amount several times. Use `treasury_query_dataset` to select the relevant table and rows.

- MTS Tables 1, 4 and 5 report dollars from 2015-03-31. In Table 1's `current_month_dfct_sur_amt`, deficits are positive and surpluses negative. Table 2's total surplus/deficit uses the opposite sign. The longer `mts_receipts_outlays_deficit_surplus` series reports millions of dollars from October 1980.
- For receipts such as customs duties (Table 4) and outlays by program (Table 5), join `parent_id` to `classification_id` within each release. Compare full description hierarchies across releases. Labels repeat and a line code can change meaning. For a federal fiscal year (October through September), use `record_fiscal_year` where available.
- On the Daily Treasury Statement's `operating_cash_balance`, `close_today_bal` reads `"null"` from 2022-04-18. Read `open_today_bal` on the `Treasury General Account (TGA) Closing Balance` row for the close in millions of dollars. Opening balance, deposits and withdrawals occupy separate rows.

### 2. Stage series for analysis

A nonempty `canvas_id` requests staging. The [canvas bridge](../src/services/canvas-bridge/canvas-bridge.ts) assigns the table name and returns it as `canvas_id` with `canvas_expires_at`. Convenience tools stage only series and explain an unused staging request on a snapshot. A large series can stage automatically.

| Tool | Retrieval per series | Automatic staging threshold | Inline preview |
|:---|:---|:---|:---|
| Debt | Up to 50,000 rows in pages of 10,000 | Over 500 matches | 20 rows |
| Monthly interest | One page of up to 10,000 rows | Over 200 matches | 20 rows |
| Daily yield curve | Calendar years intersecting the range | Over 500 observations | 20 rows |
| Exchange rates | Up to 50,000 rows in pages of 10,000 | Over 500 matches | 20 rows |

Previews start with the newest records. Staging uses the retrieved rows before preview and preserves source columns. For example, the debt table has `tot_pub_debt_out_amt` where the inline answer has `total_debt`. Staged provenance records the resolved mode and normalized bounds.

### 3. Bundle the Fiscal Data directory

`bun run generate:catalog` builds [catalog.json](../src/services/fiscal-data/catalog.json) from [Treasury's directory](https://api.fiscaldata.treasury.gov/services/dtg/metadata/). The snapshot covers 186 distinct endpoint paths, including historical feeds. Pathless entries cannot be queried. [Dataset metadata](../src/services/fiscal-data/datasets.ts) assigns categories by dataset ID and adds curated descriptions for 17 endpoints. Searching the bundle requires no upstream call.

`bun run verify:catalog` compares directory membership and live field metadata. A working URL alone cannot show that a feed still updates. The verifier checks publication dates against cadence with allowance for reporting delays, treats irregular and historical feeds separately and checks completed auctions using a non-null award and closing date. A future issue date can belong to an announcement.

### 4. Select reporting rates by quarter and amendment

Quarterly reporting rates are unsuitable for spot pricing. A requested `date` limits `latest` to rows with `effective_date` on or before that date. It does not establish when Treasury published a row or which transactions qualify. Undated `latest` uses published rows without imposing today's date.

1. Without `countries`, find the newest eligible quarter and fetch that quarter with the same cutoff. A fixed slice of recent rows can miss currencies.
2. With `countries`, keep each country's newest eligible quarter. A country that stopped reporting individually keeps its last quarter. This excludes older currency names and can produce `mixed_record_dates`. For current euro rates use `Euro Zone`.
3. Within the selected quarters, keep the greatest eligible `effective_date` per `country_currency_desc`. This preserves both Cuban currencies. Read both dates on each row. For example, Argentina's 2025-09-10 cutoff selects a 2025-06-30 record amended effective 2025-08-31.

A `series` compares inclusive bounds against quarter-end `record_date` and retains amendment history. A single mid-quarter day can therefore match no rows even when a rate was effective.

### 5. Keep the Fiscal Data filter grammar explicit

The service joins conditions with commas (logical AND). It supports `eq`, `gt`, `gte`, `lt`, `lte` and `in`. The last takes a parenthesized list on the wire. A single value works for `in`, a singleton list counts as one value, and multi-value `eq` becomes `in`. Ordered comparisons require one value. Empty values and commas inside individual values are refused because they can change the expression. Treasury decodes the filter twice, so `&` in `Trinidad & Tobago` and `+` in `Total Surplus (+) or Deficit (-)` need extra escaping in transport. It also strips a leading `(` and a trailing `)` from each `in` member. A single such value is sent as `eq` and a list holding one is refused. `applied_filters` preserves the readable expression.

### 6. Preserve source precision

Treasury dates, amounts and percentages stay strings. Converting an amount to a JavaScript number can lose cents. A missing value may be the literal string `"null"`. Data tools stage nullable `VARCHAR` columns. Convert before arithmetic, numeric or date comparisons, `ORDER BY`, `MIN` and `MAX`, since even a successful text comparison can give a wrong numeric answer.

```sql
SELECT MAX(TRY_CAST(NULLIF(tot_pub_debt_out_amt, 'null') AS DECIMAL(38, 6))) AS peak_debt
FROM df_example
```

Substitute a live table name and choose a scale that preserves the source precision. Use `DATE` for calendar operations. A `register_as` table keeps the types its SELECT produced. Describe reports DuckDB's actual type where available, including decimal precision and scale.

### 7. Bound generic paging explicitly

`treasury_query_dataset` defaults to page 1, 100 rows per page, one page inline. The API accepts at most 10,000 rows per page. Selecting `fields` returns distinct combinations, so the counts refer to those combinations. On the Daily and Monthly Treasury Statements Treasury also adds up the amounts of the records it merges, so select the identifying columns with any amount. A filter can reference an omitted field. A sort term must be selected. Adding one silently could change the row count.

With `canvas_id`, `page_count` requests consecutive pages beginning at `page_number`. Values over five clamp to five with a notice. The walk stops at the last page, and the staging notice gives the next page number when more remain. Fetching every page automatically could read millions of records. The server checks page lengths and counts before staging a single table. A failed page or inconsistent total aborts the batch. Matching counts cannot guarantee a stable snapshot.

`preview` accepts 0–10,000 rows. It defaults to the whole single page or 20 rows for a multi-page request. Set `preview: 0` to omit inline rows. A multi-page request or explicit preview requires a nonblank `canvas_id` and an enabled canvas (`staging_required`). Empty matches create no table. If registration fails for nonempty results, the call fails with `staging_failed`. An ordinary single-page request can still return the whole page inline if staging is unavailable.

### 8. Distinguish empty results from rejected queries

Fiscal Data can return HTTP 200 with an empty array and zero matches. A generic query keeps its field labels. For an exact text `eq` or `in` miss, request just that field without filters or sort to see distinct published values.

For exchange rates, `country_not_found` requires that every requested country be unknown across history. Known countries outside the selected range or cutoff get date-span guidance. Mixed requests retain matching rows and report unknown names separately. If a lookup that only explains a missing name fails, the matched rows still return and the notice says that name could not be checked. With no matched row, the failure ends the call. Incomplete retrieval cannot establish absence. A cutoff before the first effective date (2001-03-31) yields `no_data_for_date`. History probes contribute neither rows nor counts to the answer.

### 9. Allow unlisted endpoints

The directory can lag Treasury. An unlisted path goes to the API with a notice. A missing path gets `invalid_endpoint`. Historical paths remain queryable while Treasury serves them. [Replacement notices](../src/services/fiscal-data/superseded-endpoints.ts) identify the successor on success and in missing-path recovery. Redirecting silently would change fields or coverage.

| Historical path under `/v1/accounting/od/` | Current path under the same prefix |
|:---|:---|
| `auctions_query` | `treasury_securities_auctions_v2` |
| `upcoming_auctions` | `upcoming_auctions_v2` |
| `frn_daily_indexes` | `frn_daily_indexes_v2` |
| `tips_cpi_data_summary` | `tips_cpi_data_summary_v2` |
| `tips_cpi_data_detail` | `tips_cpi_data_detail_v2` |

For `index_date` before 2026-12-01 use the original TIPS detail path while available. Auction results use `grand_total_par_awarded` and `grand_total_par_recog` for accepted and tendered totals. The noncompetitive subtotal `subtot_noncomp_inside_awrd` includes FIMA awards.

### 10. Classify failures by status and evidence

An HTML error page alone says nothing about retryability. Fiscal Data client errors normally fail immediately. Transient statuses such as 408, 425 and 429 and server outages can retry. Legacy 400 JSON messages can identify a field, operator or page error. A new message pattern alone never turns a rejected input into an outage.

### 11. Give recovery steps the caller can use

SQL is limited to a single SELECT. The bridge rejects system catalogs and metadata views in SQL and as `register_as` targets (`system_catalog_access`). A registered table must be reachable by subsequent queries.

| Reason | Recovery |
|:---|:---|
| `invalid_sql` | For binding failures inspect source names and types with `treasury_dataframe_describe` and cast text before aggregation. For disallowed statements use a SELECT over staged tables. |
| `sql_execution_error` | Follow the runtime conversion, argument or range hint. Use `TRY_CAST` for unparseable values. |
| `query_out_of_memory` | Filter rows before aggregation, select fewer columns or aggregate in stages. If concurrent queries finish and the query still fails, ask the operator to raise `CANVAS_DEFAULT_MEMORY_LIMIT_MB`. |
| `register_as_clash` | Choose another name or query the existing table. Drop is optional. |
| `missing_table` | List live tables and re-stage expired inputs. |
| `invalid_query_bounds` | Keep `preview` at or below `row_limit` and respect the server ceiling. |
| `canvas_unavailable` | Enable DuckDB on the server. |

### 12. Derive dates and values from the response

Tool descriptions specify cadence and coverage. The latest figure comes from each call because schedules vary and amendments can change a rate without changing the quarter. Monthly interest `latest` takes the newest matching month, which can be older for a retired security.

### 13. Separate matches, retrieval and display

A series may match more rows than it retrieves, and retrieve more than it displays. Debt, exchange and yield series expose `total_records` and `retrieved_records`. The monthly interest series reports `total_records` and fetches a single page. Generic queries report the upstream total independently of their requested page range. A preview can omit every row while the staged table contains data.

For SQL, `row_limit` defaults to 1,000 and allows up to 10,000. The engine checks for a row beyond that bound. Only `row_count_capped` distinguishes an exact result at the limit from a larger one. A smaller `preview` trims the reply without changing the count. Use `register_as` to materialize the full SELECT and obtain its exact count.

A shortened preview reports `truncated`, `shown` and `cap`. Handlers compose mode, fallback, empty-result, paging and staging notices once because successive enrichment writes can replace the same notice. Guidance must reach both `structuredContent` and `content[]`.

### 14. Match a table to its subject

For the public and intragovernmental split by security class, use `/v1/debt/mspd/mspd_table_1` (millions of dollars). Exclude roll-ups before summing classes. The similarly named `/v1/accounting/od/securities_outstanding` covers TreasuryDirect holdings. A valid URL and field list cannot prove that a table answers the intended question.

### 15. Search all columns and page the field details

`treasury_list_datasets` combines category and search. Every query word must match across the name, path, description, field names or labels. Matching ignores case and punctuation, accepts prefixes and folds simple plurals. Single letters match whole words so `I bond` stays specific. Curated matches come first, then name or path matches, then the remaining matches. Ties keep directory order.

`limit` defaults to 25 and `offset` to zero. `total` counts all matches before paging. Follow `next_offset` when present. Every entry has a `field_count`. Pages of at most ten entries include complete `fields` lists, even on a short final page. Larger pages omit the lists to keep wide tables from dominating the response. Some tables lack `record_date`, so check the fields before sorting.

### 16. Probe a rejected query before blaming the endpoint

A plain HTTP 404 can mean a bad path or a rejected query. For a request with fields, filters, sort or a later page, retry the path alone with `page[size]=1`. A second 404 confirms `invalid_endpoint`. A 200 supplies the full field list. An inconclusive probe leaves a retryable service failure.

Check unknown names (`invalid_field`) before unselected sort terms (`sort_field_not_selected`), then check date types before classifying a later page as `page_out_of_range`. On page one, a rejected filter or sort gives `invalid_filter`. A selection of known fields alone leaves no identifiable input fault, so its rejection remains retryable.

### 17. Share one deadline across the upstream work

Each tool call has a 50-second upstream budget. Fiscal Data pages, probes, retries and backoff share it through the request start time. Each exchange has a 30-second timeout. Yield feed reads have a 15-second timeout and share their own call's 50-second deadline. A deadline per page could let a long series outlive the client's request. Caller cancellation propagates through the reads.

### 18. Normalize paths and names before querying

`endpoint` accepts a path with or without a leading slash, or a full URL under the exact Fiscal Data base. Repeated and trailing slashes collapse, and a path that leaves the base is refused. Query and fragment delimiters, including empty `?` or `#`, are refused before I/O because they can hide structured filters or paging. `path` aliases `endpoint`. Sending both fails even if they agree.

`fields` and `countries` accept arrays, JSON-encoded arrays, a single name or a comma-separated string. Empty comma-separated members fail. The query trims field names and individual sort terms, preserving a descending `-`. Generic text filter values stay exact. Requests, echoes and staged provenance use the normalized query.

### 19. Check fields the convenience tools own

The [endpoint fetcher](../src/mcp-server/tools/endpoint-fetcher.ts) checks each selected field against `meta.labels`. On an unprojected request it checks the fields the tool reads. An unknown fixed field or a missing label signals `upstream_schema_changed`, even on a successful empty response. Callers can inspect the endpoint through `treasury_query_dataset` without selecting fields. Invalid values point back to the input the caller supplied.

### 20. Resolve published names only after a miss

Exact country and security names take priority. After a miss the tools consult historical names without date bounds. [Name comparison](../src/mcp-server/tools/published-name.ts) ignores case, accents, punctuation and whitespace and treats `&` as “and”. Only a unique match is substituted, with a notice. Shared words and collisions such as `TotalMarketable` and `Total Marketable` yield suggestions. A country match can land on a retired label, such as `Burma/Myanmar` on `Burma Myanmar`. For latest rates the notice then gives that label's last quarter and names at most two current labels that share a word with it.

`security_type` first targets `security_desc`. It also accepts parenthetical abbreviations such as `TIPS` and `FRN` and categories from `security_type_desc` such as `Marketable`. Keeping the vocabulary open preserves retired and renamed securities. Date-span probes distinguish a real name outside the range from an unknown one. If an optional interest-name listing times out or the service is unavailable, return the empty answer with a notice explaining the missing guidance. Cancellation and schema errors still propagate.

### 21. Diagnose filtered 503 responses with live types

Fiscal Data can return the same HTTP 503 for a malformed value and an outage. On a filtered 503, one bare type probe per page fetch checks `meta.dataTypes`. A confirmed mismatch yields `invalid_filter` with the field, offending value and recovery guidance. Valid values and inconclusive probes retain normal retries. This avoids imposing one endpoint's numeric rules on every successful query.

Check each list member. `INTEGER` and `CURRENCY0` require signed 32-bit and 64-bit integers respectively. Decimal types include `CURRENCY`, `CURRENCY1`, `CURRENCY3`, `CURRENCY9`, `NUMBER`, `PERCENTAGE` and `PERCENTAGE_PRECISE`. A scalar `eq` with `"null"` retains its missing-value meaning.

### 22. Normalize calendar dates before interpreting a result

Fiscal Data can compare dates as strings. An unpadded date can change which pages exist, while malformed dates can produce empty results or a 503. Normalize unambiguous `YYYY-M-D` to `YYYY-MM-DD` and reject impossible, partial or ambiguous dates. The generic query checks trusted date columns before I/O. Other columns use live types from a successful response or a rejection probe. A projection can omit the filter column, requiring a bare lookup. A corrected date gets one new request before a page error is final.

[Date mode resolution](../src/mcp-server/tools/date-mode.ts) ignores blank dates. With omitted or explicit `latest`, either range bound selects `series`. A single `date` selects date mode for debt and yields, or qualifies `latest` for exchange rates. Monthly interest accepts ranges only. Inferred modes get a notice. Combining a date and a range, a date and series mode, or date mode and a range fails before I/O as `invalid_filter`.

For debt and yields, date mode returns the newest observation on or up to seven calendar days before the requested date. A fallback names both dates. A missing date, a future date in US Eastern time or an empty lookback window yields `no_data_for_date`. Debt uses one descending, date-bounded query with a one-row page.

### 23. Validate observations across yield feed periods

The [yield service](../src/services/yield-curve/yield-curve-service.ts) reads monthly XML for snapshots and calendar years for series, up to three years in parallel. Nominal coverage begins 1990-01-02 and real coverage begins 2003-01-02. Latest can cross into the previous month or year. A 404 during the first seven days of the current feed period can precede its first observation. Other missing periods fail as `missing_yield_feed`. An entry with a date and no yields, such as 2010-10-11 (a holiday), counts as no observation. A feed whose entries all lack yields is refused. Malformed observations, duplicate dates and dates outside the requested feed period fail as `invalid_yield_feed` so a failed read cannot masquerade as a holiday.

Each row uses Treasury's `NEW_DATE` as `record_date` and carries rates in percent. The service combines known maturities with observed `BC_*` (nominal) or `TC_*` (real) columns. It excludes `BC_30YEARDISPLAY`, which can show zero even when the actual 30-year yield is present. Missing maturities and XML nulls become `"null"`. Published zeroes such as `"0.00"` retain their precision.

### 24. Keep table names and provenance consistent

`CANVAS_PROVIDER_TYPE` defaults to `duckdb`. Setting it to `none` disables staging and dataframe operations. The bridge uses `DataCanvas.acquireShared` so concurrent first registrations share one tenant canvas. Staging and querying can create it. Describe, drop and expiry checks never do. The bridge stores per-table metadata in `ctx.state` and removes records for expired tables and replaced canvases.

`CANVAS_TTL_MS` defaults to 24 hours. It sets the shared canvas idle timeout and a fixed lifetime for each table. Queries do not extend a table's expiry. A restart or the canvas's absolute lifetime can remove tables earlier. The idle timeout cannot exceed `CANVAS_ABSOLUTE_CAP_MS` (default seven days).

Describe and drop follow DuckDB's ASCII case-insensitive lookup. A describe miss lists other live names when available. Drop requires `TREASURY_DATAFRAME_DROP_ENABLED=true`. It resolves a live tenant table before calling the provider, removes the table and its provenance and returns the stored spelling. An unknown name, including a malformed or reserved identifier, gives `missing_table` on either a fresh or populated canvas. A second drop has the same result.

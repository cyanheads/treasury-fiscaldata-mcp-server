# Treasury Fiscal Data MCP Server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `treasury_list_datasets` | Browse the catalog of available Fiscal Data datasets with endpoints, field names, and update cadence | `category` (optional filter), `search` (optional keyword) | `readOnlyHint`, `idempotentHint` |
| `treasury_query_dataset` | Generic parameterized query against any dataset by endpoint path — fields, filters, sort, pagination, and optional DataCanvas spillover for large results | `endpoint`, `fields[]`, `filters[]`, `sort`, `page_size`, `page_number`, `canvas_id` | `readOnlyHint`, `idempotentHint` |
| `treasury_get_debt` | National debt (Debt to the Penny) — latest, a specific date, or a time series with DataCanvas for multi-year pulls | `mode` (`latest`\|`date`\|`series`), `date`, `start_date`, `end_date`, `canvas_id` | `readOnlyHint`, `idempotentHint` |
| `treasury_get_interest_rates` | Average interest rates Treasury pays by security type — marketable issues, non-marketable series, and aggregate totals; latest snapshot or time series | `security_type` (optional filter), `mode` (`latest`\|`series`), `start_date`, `end_date`, `canvas_id` | `readOnlyHint`, `idempotentHint` |
| `treasury_get_exchange_rates` | Official Treasury reporting exchange rates for one or more currencies — most recently published quarter or historical series. These are statutory rates for federal USD reporting, not market rates. | `countries[]` (optional), `mode` (`latest`\|`series`), `start_date`, `end_date`, `canvas_id` | `readOnlyHint`, `idempotentHint` |
| `treasury_dataframe_describe` | List DataCanvas dataframes materialized by treasury tools — schema, row count, TTL, and source params | `name` (optional, filter to one) | `readOnlyHint`, `idempotentHint`, `openWorldHint: false` |
| `treasury_dataframe_query` | Run a SELECT against DataCanvas dataframes registered by treasury data tools | `sql`, `register_as`, `preview`, `row_limit` | `readOnlyHint`, `idempotentHint`, `openWorldHint: false` |

---

## Overview

The US Treasury Fiscal Data API is the authoritative source for the federal government's financial books — national debt, interest cost, official exchange rates, federal revenue and outlays, and 80+ other datasets under a single uniform query grammar. Every endpoint shares the same `fields` / `filter` / `sort` / pagination interface. The API is keyless.

This server wraps that API for LLM access: convenience tools for the three headline questions agents ask most (debt, interest rates, exchange rates), one generic query tool for the long tail, and a DataCanvas surface for multi-year time-series analysis.

**Audience:** economic and policy analysts, journalists, fintech/civic-tech builders, agents answering "what's the national debt?" or "what does Treasury pay in interest?" or "what exchange rate should I use for federal reporting?"

---

## Requirements

- Keyless API — no auth credentials required; no user-facing API key env var needed
- Read-only; all upstream requests are GET
- Base URL: `https://api.fiscaldata.treasury.gov/services/api/fiscal_service`
- Filter syntax: `filter=col:op:value[,col:op:value...]` — operators: `eq`, `gt`, `gte`, `lt`, `lte`, `in`; `in` takes a parenthesized comma-separated list
- All API response values are strings (including nulls, returned as the string `"null"`)
- Pagination: `page[size]` (default 100, hard ceiling 10,000 — above it the API rejects the request with a 404, not a clamped page; every tool caps at 10,000), `page[number]`
- Response envelope: `{ data: [...], meta: { count, labels, dataTypes, dataFormats, "total-count", "total-pages" }, links: { self, first, prev, next, last } }`
- No programmatic dataset catalog API — the endpoint list is static and must be embedded in the server
- DataCanvas for time-series results that exceed practical inline budgets (multi-year daily debt history, full exchange rate history)
- A missing path and every rejected query — unknown name in `fields`, a filter, or `sort`; a sort field `fields` leaves out; unsupported operator; page past the end — return the same `404 text/plain` `Not Found`. A 404 on a request carrying any of those is classified by one bare request to the same path (Decision 16); a 404 on a bare request is `invalid_endpoint`
- A `fields` selection returns the distinct combinations of those fields, and `total-count` counts them: `fields=record_calendar_year` on `debt_to_penny` reports 34 rows against 8,433 records
- Outage pages arrive as `503 text/html`; status, never content type, decides the error (5xx → retryable `ServiceUnavailable`)
- The earlier rejection shape — 400 JSON `{"error":"Invalid Query Param","message":"..."}` — no longer arrives; its message patterns are still classified if it returns
- "Not found" for domain data (no record for a date, no match for a country) returns `200 OK` with `data:[]` and `meta["total-count"]:0` — NOT a 4xx

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `fiscalDataService` | Treasury Fiscal Data REST API | All tools |
| `canvasBridge` | Framework DataCanvas | `treasury_query_dataset`, `treasury_get_debt`, `treasury_get_interest_rates`, `treasury_get_exchange_rates`, `treasury_dataframe_describe`, `treasury_dataframe_query` |

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `CANVAS_PROVIDER_TYPE` | No | DataCanvas for large time-series results; defaults to `duckdb`. With `none`, the data tools still answer, capped and with an enrichment notice saying the rows could not be staged and naming the variable, and `treasury_dataframe_describe` / `treasury_dataframe_query` fail closed with `canvas_unavailable` naming it too. |
| `CANVAS_TTL_MS` | No | Lifetime of each staged dataframe (default 24h), fixed at staging. The framework reads it too, as the shared canvas's idle TTL, so startup fails when it exceeds `CANVAS_ABSOLUTE_CAP_MS` (default 7 days). |

No API key env var — the API is fully keyless.

---

## Implementation Order

1. Config skeleton — `server-config.ts` (minimal, no API keys)
2. `fiscalDataService` — `fetchPage()` method, response envelope types, filter builder, 404 classification by bare probe
3. Embedded dataset catalog (`datasets.ts`) — static map of `{ endpoint, name, description, category, fields[] }`
4. `treasury_list_datasets` — read-only, no upstream calls
5. `treasury_query_dataset` — generic wrapper, registering the page on the canvas bridge when applicable
6. `treasury_get_debt` — convenience over `debt_to_penny`
7. `treasury_get_interest_rates` — convenience over `avg_interest_rates`
8. `treasury_get_exchange_rates` — convenience over `rates_of_exchange`
9. Canvas bridge accessor + `treasury_dataframe_describe` + `treasury_dataframe_query`
10. `createApp()` integration + server instructions

---

## Tool Specifications

### `treasury_list_datasets`

**Purpose:** Browse the catalog of all available Fiscal Data endpoints. Returns the endpoint path, dataset name, description, update cadence, and field list. Required context for `treasury_query_dataset` — agents need the path and field names to construct a useful generic query.

**Upstream:** No network calls. Returns from an embedded static catalog (`datasets.ts`) bundled with the server. Entries are curated from Treasury's published dataset directory and verified against the live API by `bun run verify:catalog`, which probes each endpoint and fails on a path that does not answer or a field name the endpoint does not have.

**Input schema:**
```ts
z.object({
  category: z.enum([
    'debt', 'interest_rates', 'exchange_rates', 'revenue_spending',
    'savings_bonds', 'securities', 'other'
  ]).optional()
    .describe('Filter by category. Omit to list all datasets.'),
  search: z.string().optional()
    .describe('Keyword filter against dataset name and description (case-insensitive substring match). Useful for narrowing results when the category is uncertain.'),
})
```

**Output schema:**
```ts
z.object({
  datasets: z.array(z.object({
    endpoint: z.string().describe('Endpoint path to pass to treasury_query_dataset (e.g., "/v2/accounting/od/debt_to_penny").'),
    name: z.string().describe('Human-readable dataset name.'),
    description: z.string().describe('What this dataset contains and when it is updated.'),
    category: z.string().describe('Broad category: debt, interest_rates, exchange_rates, revenue_spending, savings_bonds, securities, other.'),
    fields: z.array(z.object({
      name: z.string().describe('Field name as used in fields= and filter= parameters.'),
      label: z.string().describe('Human-readable label.'),
      type: z.string().describe('Data type (DATE, CURRENCY, PERCENTAGE, STRING, INTEGER, NUMBER, etc.).'),
    })).describe('Fields available on this endpoint.'),
    update_cadence: z.string().describe('How often the data is updated (e.g., "Daily", "Monthly", "Quarterly").'),
  })).describe('Matching datasets.'),
  total: z.number().describe('Total matching datasets.'),
})
```

**Errors:**
- No domain errors — static data, never throws.

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`

---

### `treasury_query_dataset`

**Purpose:** Parameterized query against any Fiscal Data endpoint. Translates structured inputs into the API's `fields` / `filter` / `sort` / pagination grammar. Returns rows, metadata (total count, applied filters), and optionally spills large results to a DataCanvas table for SQL analysis. Use `treasury_list_datasets` first to discover the endpoint path and field names.

**Upstream:** `GET {base}/{endpoint}?fields=...&filter=...&sort=...&page[size]=...&page[number]=...`

**Input schema:**
```ts
z.object({
  endpoint: z.string()
    .describe('Endpoint path returned by treasury_list_datasets (e.g., "/v2/accounting/od/debt_to_penny"). The leading slash is optional.'),
  fields: z.array(z.string()).optional()
    .describe('Fields to return. Omit to return all fields. Specify field names exactly as listed by treasury_list_datasets; an unknown name fails with an error listing every field the endpoint has. A selection returns the distinct combinations of its fields, so total_count and total_pages count those combinations rather than the records behind them.'),
  filters: z.array(z.object({
    field: z.string().describe('Field name to filter on.'),
    operator: z.enum(['eq', 'gt', 'gte', 'lt', 'lte', 'in'])
      .describe('Comparison operator. "in" matches any value in the provided list.'),
    // Both arms carry a min-length guard: an empty scalar serializes to a
    // trailing-colon expression the API rejects as a malformed filter, whose
    // invalid_filter hint points at the operator, and an empty list or member
    // serializes to something the API accepts and then does not apply as written.
    value: z.union([z.string().min(1, '…'), z.array(z.string().min(1, '…')).min(1, '…')])
      .describe('Filter value. For "in", pass an array of strings. Dates use YYYY-MM-DD format. A value cannot contain a comma: the API reads one as the start of another condition.'),
  })).optional()
    .describe('Filter conditions (ANDed together). Multiple filters on different fields are combined in one filter= parameter.'),
  sort: z.string().optional()
    .describe('Sort expression: field name optionally prefixed with "-" for descending (e.g., "-record_date" for newest-first). When fields is set, include each sort field in it — the API sorts only by fields it returns.'),
  page_size: z.number().int().min(1).max(10000).default(100)
    .describe('Rows per page. Default 100. Raise to 10000 to minimize round trips for small datasets. For large time-series pulls, use canvas_id with treasury_dataframe_query instead.'),
  page_number: z.number().int().min(1).default(1)
    .describe('Page to fetch (1-indexed). Check total_pages in the response to know if more pages exist.'),
  canvas_id: z.string().optional()
    .describe('Set any non-empty value to stage this page as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Omit to receive results inline only. Requires CANVAS_PROVIDER_TYPE=duckdb on the server.'),
})
```

**Output schema:**
```ts
z.object({
  endpoint: z.string().describe('Endpoint that was queried.'),
  data: z.array(z.record(z.string(), z.string()))
    .describe('Rows returned. All values are strings per API contract — including numeric and date fields. Convert in the calling context. Null values appear as the string "null".'),
  total_count: z.number().describe('Total rows matching the query (across all pages). With fields set, each row is a distinct combination of those fields, so this counts combinations, not records.'),
  total_pages: z.number().describe('Total pages at the current page_size.'),
  page_number: z.number().describe('Current page (1-indexed).'),
  page_size: z.number().describe('Rows per page.'),
  field_labels: z.record(z.string(), z.string()).describe('Human-readable label for each returned field.'),
  applied_filters: z.string().optional().describe('Filter expression sent to the API, for verification.'),
  canvas_id: z.string().optional().describe('DuckDB table name (df_XXXXX_XXXXX) holding this page. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.'),
  canvas_expires_at: z.string().optional().describe('ISO 8601 expiry for the canvas dataframe.'),
})
```

**Errors:**
```ts
errors: [
  {
    reason: 'invalid_endpoint',
    code: JsonRpcErrorCode.NotFound,
    when: 'The endpoint path does not exist — the API answers 404 to the request, and again to a bare request for the same path when the query carried fields, filters, sort, or a later page',
    recovery: 'Call treasury_list_datasets to find the correct endpoint path.',
  },
  {
    reason: 'invalid_field',
    code: JsonRpcErrorCode.ValidationError,
    when: 'A name in fields, a filter, or sort does not exist on this endpoint; the message names each unknown name and lists every field the endpoint has',
    recovery: 'Replace each unknown name with one of the field names this error lists for the endpoint.',
  },
  {
    reason: 'sort_field_not_selected',
    code: JsonRpcErrorCode.ValidationError,
    when: 'fields is set and leaves out a sort field — the API returns only the selected fields and sorts only by those, so it rejects the query',
    recovery: 'Add each sort field to fields, or omit fields.',
  },
  {
    reason: 'invalid_filter',
    code: JsonRpcErrorCode.ValidationError,
    when: 'A filter value contains a comma (refused before any request); a DATE field filter value is not a valid calendar date; a numeric field filter value cannot parse as its field type (HTTP 503 classified via bare meta.dataTypes probe); or the API rejected a page-1 query whose every field name exists and whose sort fields are all selected',
    recovery: 'Remove any comma from filter values: the API reads one as the start of another condition (write 1000, not 1,000). If none has one, resend without sort, then with one filter at a time, to find the expression the API refuses.',
  },
  {
    reason: 'page_out_of_range',
    code: JsonRpcErrorCode.ValidationError,
    when: 'page_number is past the last page of the matched set — the API rejects the query although every field name in it exists',
    recovery: 'Request a page_number within total_pages, which this tool returns on every successful response.',
  },
]
```

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`

**DataCanvas note:** registration goes through this server's own `canvasBridge.registerDataframe`, not the framework's `spillover()` helper — the bridge is what mints the `df_XXXXX_XXXXX` name, registers the rows under the framework's `inferSchemaFromRows` schema (every column nullable), and records per-table TTL and provenance in `ctx.state`. The caller's `canvas_id` is a request to stage, never the name.

**Enrichment:** `notice` (guidance for an off-catalog endpoint, a staged table, staging that was requested and produced none, or an empty match — composed into one string, since the field is last-wins) and `totalCount` (the full match behind this page).

---

### `treasury_get_debt`

**Purpose:** National debt (Debt to the Penny). Returns total public debt outstanding, broken into publicly-held debt and intragovernmental holdings. Three modes: `latest` (most recent daily record), `date` (a specific date), or `series` (a date range). A series stages to DataCanvas when `canvas_id` is set or the match exceeds 500 rows, and returns at most 20 rows inline regardless.

**Upstream:** `GET /v2/accounting/od/debt_to_penny?fields=record_date,tot_pub_debt_out_amt,debt_held_public_amt,intragov_hold_amt&sort=-record_date`

**Verified fields from live API:** `record_date` (DATE), `debt_held_public_amt` (CURRENCY), `intragov_hold_amt` (CURRENCY), `tot_pub_debt_out_amt` (CURRENCY), `src_line_nbr` (INTEGER), plus fiscal/calendar year/quarter/month/day fields.

**Input schema:**
```ts
z.object({
  mode: z.enum(['latest', 'date', 'series']).default('latest')
    .describe('"latest" returns the most recent day\'s record. "date" returns the record for a specific date. "series" returns a date range — use with start_date and end_date.'),
  date: z.string().optional()
    .describe('ISO 8601 date (YYYY-MM-DD) for mode=date. Non-business days (weekends, federal holidays, or unpublished recent dates) fall back to the most recent prior record within 7 days with a notice; dates strictly after today (US Eastern) fail as no_data_for_date.'),
  start_date: z.string().optional()
    .describe('ISO 8601 start date (YYYY-MM-DD) for mode=series (inclusive). Fiscal Data has daily debt records back to 1993-04-01.'),
  end_date: z.string().optional()
    .describe('ISO 8601 end date (YYYY-MM-DD) for mode=series (inclusive). Defaults to today.'),
  canvas_id: z.string().optional()
    .describe('Set any non-empty value to stage mode=series results as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. Staging also happens on its own when the range matches more than 500 rows. The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Requires CANVAS_PROVIDER_TYPE=duckdb.'),
})
```

**Output schema:**
```ts
z.object({
  record_date: z.string().describe('Date of this debt record (YYYY-MM-DD).'),
  total_debt: z.string().describe('Total public debt outstanding in USD, as a plain decimal string — no separators, no currency symbol, two decimal places. Convert as needed.'),
  debt_held_public: z.string().describe('Debt held by the public (external creditors, Fed, foreign govts) in USD.'),
  intragovernmental_holdings: z.string().describe('Intragovernmental holdings (debt owed to federal trust funds, Social Security, etc.) in USD.'),
  // for series mode:
  series: z.array(z.object({
    record_date: z.string(),
    total_debt: z.string(),
    debt_held_public: z.string(),
    intragovernmental_holdings: z.string(),
  })).optional().describe('Inline preview of the mode=series records — at most 20 rows, newest first. Compare series.length against retrieved_records to detect the cap.'),
  total_records: z.number().optional().describe('Records matching the date range upstream. Exceeds retrieved_records when the match is larger than the series row bound.'),
  retrieved_records: z.number().optional().describe('Records actually fetched across every page, and the row count of the canvas table when one was registered. Never larger than total_records.'),
  canvas_id: z.string().optional().describe('DuckDB table name (df_XXXXX_XXXXX) holding the full retrieved series. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.'),
  canvas_expires_at: z.string().optional(),
})
```

Three counts, not one, because they can genuinely disagree: `total_records` is what the API matched, `retrieved_records` is what paging actually walked (bounded at 50,000 rows), and `series.length` is what fits inline (bounded at 20). Collapsing any pair would let the response claim rows it never fetched.

**Enrichment:**
```ts
enrichment: {
  truncated: z.boolean().optional()
    .describe('True when the inline series array holds fewer rows than were retrieved.'),
  shown: z.number().optional().describe('Series rows returned inline.'),
  cap: z.number().optional().describe('The preview cap applied to the inline series array.'),
  notice: z.string().optional()
    .describe('Guidance when mode=date fell back to a prior business day within 7 days, when the inline series is a preview, when the series was staged as a DataCanvas table, or when paging stopped before the full matched set.'),
}
```

`truncated()` writes `notice` too, so the handler composes every segment into one string and flushes once — `truncated()` when the inline array is short, plain `notice()` otherwise. A staged series that fit inline in full still emits the pointer; it just must not also claim truncation.

**Errors:**
```ts
errors: [
  {
    reason: 'no_data_for_date',
    code: JsonRpcErrorCode.NotFound,
    when: 'date was omitted in mode=date, the requested date is strictly after today (US Eastern), or no debt record exists on or within 7 calendar days before the requested date (records start 1993-04-01)',
    recovery: 'Debt records start 1993-04-01 and are published on federal business days. Pass a date on or before today (US Eastern), or use mode=latest / mode=series.',
  },
  {
    reason: 'invalid_filter',
    code: JsonRpcErrorCode.ValidationError,
    when: 'A date value is malformed (not a valid calendar date in YYYY-MM-DD format) or contains a comma, which the API would read as the start of another filter condition — the call is refused before any request',
    recovery: 'Send date, start_date, and end_date as plain YYYY-MM-DD dates (e.g. 2026-05-28); no filter value can carry a comma.',
  },
  {
    reason: 'upstream_schema_changed',
    code: JsonRpcErrorCode.InternalError,
    when: 'The Debt to the Penny endpoint no longer has a field this tool requests, or its response no longer lists a field this tool reads — the API renamed or dropped it',
    recovery: 'Query /v2/accounting/od/debt_to_penny with treasury_query_dataset; omit fields to see the fields it has now.',
    thrownBy: 'service',
  },
]
```

> **Implementation note:** `mode=date` rejects dates strictly after today in `America/New_York` (US Eastern) pre-flight with 0 requests (`no_data_for_date`, pointing to `mode=latest`) so near-future dates within 7 days of the latest publication never return an earlier day's figure. Otherwise it queries a single bounded 7-day window (`record_date:gte:<date-7d>,record_date:lte:<date>`, `sort=-record_date`, `page[size]=1`) in 1 upstream request. When `row.record_date !== requestedDate`, `ctx.enrich.notice(...)` discloses both dates (encoded via `quotedNotice` on `content[]`). When `data[]` is empty (e.g., before `1993-04-01`), the handler throws `no_data_for_date`.

> **Coverage bound:** the earliest `debt_to_penny` record is `1993-04-01` — nothing exists before it, and 1993 holds 191 records, about nine months of business days. Every surface that names the bound says `1993-04-01`.

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`

---

### `treasury_get_interest_rates`

**Purpose:** Average interest rates Treasury pays on its outstanding securities, by security type. Answers "what is the government's cost of borrowing?" Covers every type Treasury reports — marketable issues, non-marketable series, and the aggregate totals. Updated monthly (end-of-month records). Two modes: `latest` (most recent month's rates for all or one security type) and `series` (time history for a security type).

**Upstream:** `GET /v2/accounting/od/avg_interest_rates?sort=-record_date`

**Verified fields from live API:** `record_date` (DATE), `security_type_desc` (STRING: `"Marketable"` | `"Non-marketable"` | `"Interest-bearing Debt"`), `security_desc` (STRING — the individual security type, e.g. `"Treasury Bills"`, `"Government Account Series"`, or an aggregate such as `"Total Interest-bearing Debt"`), `avg_interest_rate_amt` (PERCENTAGE as string, e.g., `"3.696"`), `src_line_nbr` (INTEGER).

> **Filtering note:** The `security_type` input parameter filters on `security_desc` (not `security_type_desc`), and the value must match exactly — full capitalization and parenthetical qualifiers included (`"Total Interest-bearing Debt"`, not `"Interest-bearing Debt"`). The `security_type_desc` field is a broader category and cannot be used alone to reach individual security types.

> **Decision — `security_type` is a string, not an enum.** The `security_desc` vocabulary moves: 16 distinct values appear in the current month against 22 across the full history, the difference being types retired (`Foreign Series` through 2026-03, `Hope Bonds`, `R.E.A. Series`), renamed (`Treasury Inflation-Indexed Notes`/`Bonds` → TIPS), added (`Special Purpose Vehicle` from 2020-05), and one upstream typo published for a single month (`TotalMarketable`). No enum can be right for both the current month and a historical `mode=series` range at once, and nothing here would catch upstream drift, so a closed list decays into rejecting values that plainly exist. What the enum bought — catching a typo before a round trip — is preserved on the response instead: an empty match names the security types read back off the data, so the guidance is current by construction.

**Input schema:**
```ts
z.object({
  mode: z.enum(['latest', 'series']).default('latest')
    .describe('"latest" returns the most recent month\'s rates. "series" returns a time range.'),
  security_type: z.string().optional()
    .describe('Filter to one security type, matched exactly against the security_desc field — full case and punctuation, as in "Treasury Inflation-Protected Securities (TIPS)". Omit for every type in the period, which is how to read the set of types on offer; the response names them when a filter matches nothing.'),
  start_date: z.string().optional()
    .describe('ISO 8601 start date for mode=series (YYYY-MM-DD, must be end-of-month for meaningful results).'),
  end_date: z.string().optional()
    .describe('ISO 8601 end date (YYYY-MM-DD) for mode=series. Defaults to today.'),
  canvas_id: z.string().optional()
    .describe('Set any non-empty value to stage mode=series results as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. Staging also happens on its own when a series matches more than 200 rows. The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Requires CANVAS_PROVIDER_TYPE=duckdb.'),
})
```

**Output schema:**
```ts
z.object({
  as_of_date: z.string().describe('Most recent record date returned (YYYY-MM-DD).'),
  rates: z.array(z.object({
    record_date: z.string(),
    security_type: z.string().describe('Security type (Marketable, Non-marketable, Interest-bearing Debt).'),
    security_desc: z.string().describe('Security description (e.g., Treasury Bills).'),
    avg_interest_rate_pct: z.string().describe('Average interest rate as a percentage string (e.g., "3.696"). Not basis points.'),
  })).describe('Interest rate records, newest first. Whole in mode=latest — a month is a bounded set. In mode=series an inline preview of at most 20 rows; compare its length against total_records to detect the cap, and reach the rest through canvas_id when one is returned.'),
  total_records: z.number().describe('In mode=latest, the number of rows in rates. In mode=series, the full upstream match — larger than rates.length whenever the preview cap applied.'),
  canvas_id: z.string().optional().describe('DuckDB table name (df_XXXXX_XXXXX) holding the staged series. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.'),
  canvas_expires_at: z.string().optional(),
})
```

**Enrichment:** `truncated` / `shown` / `cap` for the inline preview, and `notice` — the empty-result guidance below, the preview disclosure, and the staging state, composed into one string because the field is last-wins. The empty-result guidance cannot co-occur with the others: an empty match returns before staging is considered.

**Bounds.** `mode=series` fetches one page of 10,000, which covers the whole 4,993-row corpus; `mode=latest` fetches 100 and keeps the newest `record_date`, against an all-time widest month of 17 rows and 22 distinct `security_desc` values ever published. The inline `rates` array is capped at 20 in series mode **unconditionally** — not only when a canvas absorbed the remainder, since the default install has no canvas and used to return the entire fetched page.

**Errors:** `invalid_filter` and `upstream_schema_changed` (Decision 19), plus baseline errors. A `security_type` that matches nothing is not an error: the handler returns `total_records: 0` with the empty-result guidance.
```ts
errors: [
  {
    reason: 'invalid_filter',
    code: JsonRpcErrorCode.ValidationError,
    when: 'start_date or end_date is not a valid YYYY-MM-DD calendar date, or security_type, start_date, or end_date contains a comma — refused before any request',
    recovery: 'Send security_type as one exact security_desc name and start_date/end_date as plain YYYY-MM-DD dates; no filter value can carry a comma. Omit security_type to see the names on offer.',
  },
  {
    reason: 'upstream_schema_changed',
    code: JsonRpcErrorCode.InternalError,
    when: 'The average-interest-rates endpoint no longer has a field this tool requests, or its response no longer lists a field this tool reads — the API renamed or dropped it',
    recovery: 'Query /v2/accounting/od/avg_interest_rates with treasury_query_dataset; omit fields to see the fields it has now.',
    thrownBy: 'service',
  },
]
```

**Empty-result guidance.** The notice names only the constraint that was actually the problem, and reads the vocabulary off the data rather than restating one written here. Where a date range was sent, a pair of one-row probes (same `security_desc` filter, no date bound, sorted each way) separates *absent from this range* from *absent from the dataset*: when the type has records, the notice reports its count and date span so "widen the range" is actionable and never claims a real type does not exist; when it has none, the name is the fault and the range is not mentioned. In that case the most recent month is fetched and its security types are listed.

The probes are gated on a range having been sent, not on the mode. Latest mode sends none, and neither does a series given neither bound — and there the main fetch has already run that exact unbounded filter and matched nothing, so the probes could only return the same empty answer. Both cases skip straight to naming the current month's types. Every probe is on the empty path, so a matching query costs one upstream call as before.

The month listing is the one optional request: it runs after the answer (an empty match) and the verdict on the name are in hand, and adds only the names on offer. When it fails with `Timeout` or `ServiceUnavailable`, the call returns the empty answer with a notice that says the list could not be fetched and why, pointing at `mode=latest` with no `security_type` (Decision 20). The caller's cancellation still rethrows, and any other failure, `upstream_schema_changed` included, ends the call. The span probes decide which guidance applies, so a stalled probe still fails the call on the shared budget. The probes select only `record_date` and the listing `record_date` and `security_desc`, so the labels check of Decision 19 reads each against those fields alone.

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`

---

### `treasury_get_exchange_rates`

**Purpose:** Official Treasury reporting exchange rates — the rates US federal agencies are required to use when converting foreign currency to USD for official reporting. Published quarterly. These are **not market exchange rates** and not suitable for financial transaction pricing. Use for federal reporting compliance, inter-agency reconciliation, or auditing foreign-currency transactions in government financial statements.

Mode `latest` returns the most recently published quarter — never a fixed date, since a new quarter lands on Treasury's schedule. Exchange rate is expressed as foreign currency units per 1 USD (a Japan-Yen rate of 159.41 means 1 USD = 159.41 JPY).

**Upstream:** `GET /v1/accounting/od/rates_of_exchange?sort=-record_date`

**Verified fields from live API:** `record_date` (DATE), `country` (STRING), `currency` (STRING), `country_currency_desc` (STRING, format "Country-Currency", e.g., "Japan-Yen"), `exchange_rate` (NUMBER as string), `effective_date` (DATE), `src_line_nbr` (INTEGER).

**`effective_date` is not a copy of `record_date`.** Treasury amends a published quarter by reissuing a currency's rate under the same `record_date` with a later `effective_date`, so a recent quarter carries several distinct effective dates and can gain more after it is published. So `record_date` alone does not identify the operative rate, and a single top-level date cannot describe the set.

**Total rows:** ~19,000 (full history, earliest `record_date` 2001-03-31). A recent quarter holds ~170 rows across ~165 countries — more rows than countries, because a country can hold two legal tenders at once (Cuba-Chavito and Cuba-Peso) and because amendments add rows.

**Input schema:**
```ts
z.object({
  mode: z.enum(['latest', 'series']).default('latest')
    .describe('"latest" returns the most recently published quarter\'s rates. "series" returns a date range of quarterly reports.'),
  countries: z.array(z.string()).optional()
    .describe('Filter to specific countries by exact country name (e.g., ["Japan", "Germany", "France"]). Case-sensitive, matches the "country" field. Omit for every country in the quarter (~165).'),
  start_date: z.string().optional()
    .describe('ISO 8601 start date (YYYY-MM-DD) for mode=series. Rates are published end-of-quarter (March 31, June 30, Sep 30, Dec 31).'),
  end_date: z.string().optional()
    .describe('ISO 8601 end date (YYYY-MM-DD) for mode=series.'),
  canvas_id: z.string().optional()
    .describe('Set any non-empty value to stage mode=series results as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. Staging also happens on its own when a series matches more than 500 rows, which multi-year multi-country pulls do (~19,000 rows for the full history). The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Requires CANVAS_PROVIDER_TYPE=duckdb.'),
})
```

**Output schema:**
```ts
z.object({
  as_of_date: z.string().describe('Most recent quarter-end record_date among the returned rows (YYYY-MM-DD). Not necessarily a date every row shares — check mixed_record_dates.'),
  effective_date: z.string().describe('Effective date of the as_of_date row (YYYY-MM-DD). Every row carries its own effective_date; this one does not describe the rest.'),
  mixed_record_dates: z.boolean().describe("True when the retrieved rows were not all published on as_of_date — including rows past the inline preview. Read each row's record_date rather than applying the top-level date to the set."),
  rates: z.array(z.object({
    country: z.string(),
    currency: z.string(),
    country_currency_desc: z.string().describe('"Country-Currency" combined label (e.g., "Japan-Yen"). Use for in= filter values.'),
    exchange_rate: z.string().describe('Foreign currency units per 1 USD. A value of 159.41 for Japan-Yen means 1 USD = 159.41 JPY.'),
    record_date: z.string().describe('Quarter-end record date this rate was published under (YYYY-MM-DD).'),
    effective_date: z.string().describe('Date this rate takes effect (YYYY-MM-DD). Later than record_date when Treasury amends a rate mid-quarter.'),
  })).describe('Exchange rates for the requested countries/quarter, newest first. Whole in mode=latest — a quarter is a bounded set. In mode=series an inline preview of at most 20 rows; compare its length against retrieved_records to detect the cap, and reach the rest through canvas_id when one is returned.'),
  total_records: z.number().describe('In mode=latest, the number of rows in rates. In mode=series, the full upstream match — larger than rates.length whenever the preview cap applied, and larger than retrieved_records when paging stopped first.'),
  retrieved_records: z.number().optional().describe('Rows actually fetched for mode=series across every page, and the row count of the canvas table when one was registered. Never larger than total_records.'),
  note: z.string().describe('Contextual note reminding that these are official reporting rates, not market rates.'),
  canvas_id: z.string().optional().describe('DuckDB table name (df_XXXXX_XXXXX) holding the staged series. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.'),
  canvas_expires_at: z.string().optional(),
})
```

**Selection in `latest` mode.** Rows collapse to one per `country_currency_desc` — greatest `record_date`, then greatest `effective_date`. The identity is the currency, not the country: keying on country would drop one of a two-currency country outright rather than pick a newer version of it. Selection is explicit rather than trusting row order within a date, which the API does not document as meaningful, and no clock is read — an amendment published ahead of its effective date is still returned, with its `effective_date` disclosing when it takes hold.

An unfiltered `latest` narrows to the newest published quarter first; a country filter deliberately does not, so a country that stopped being published individually keeps its last rate instead of vanishing. That is why the returned rows can straddle quarters, why `mixed_record_dates` exists, and why `format()` withholds the single `**As of:**` header when it is set. A `series` spanning quarters sets the flag too, but earns no notice — a date range is the shape the caller asked for.

**Fetching.** An unfiltered `latest` costs two calls: a one-row probe names the newest `record_date`, then the real fetch filters on that date. A quarter is a bounded set — 170 to 201 rows across the last ten published, trending up — so a fixed slice of the newest rows silently drops whichever row falls past it, and nothing downstream can tell. Asking for the quarter by date bounds the fetch by the quarter itself, against the API's own 10,000-row page ceiling. A country filter takes one call and no date filter, since the point is to keep a country's last published rate. `series` walks `page[number]` to 50,000 rows, because the full history is ~19,000 against that 10,000 ceiling; `retrieved_records` reports what the walk reached.

**Enrichment:** `truncated` / `shown` / `cap` for the inline preview, and `notice` — unmatched country names, the preview disclosure, the staging state, a bounded fetch, and the mixed-date disclosure, composed into one string because the field is last-wins. The inline `rates` array is capped at 20 in series mode **unconditionally**, not only when a canvas absorbed the remainder.

**Errors:**
```ts
errors: [
  {
    reason: 'country_not_found',
    code: JsonRpcErrorCode.NotFound,
    when: 'One or more requested countries have no records — API returns HTTP 200 with empty data[]; service layer must detect total-count: 0 or a partial match (some countries returned, some absent)',
    recovery: 'Use mode=latest without countries filter to list all available country names, or check spelling — country names must match exactly (e.g., "Korea" not "South Korea").',
  },
  {
    reason: 'invalid_filter',
    code: JsonRpcErrorCode.ValidationError,
    when: 'start_date or end_date is not a valid YYYY-MM-DD calendar date, or a countries entry, start_date, or end_date contains a comma — refused before any request',
    recovery: 'Send each countries entry as one exact country name, listing several countries as separate entries, and start_date/end_date as plain YYYY-MM-DD dates; no filter value can carry a comma.',
  },
  {
    reason: 'upstream_schema_changed',
    code: JsonRpcErrorCode.InternalError,
    when: 'The exchange-rate endpoint no longer has a field this tool requests, or its response no longer lists a field this tool reads — the API renamed or dropped it',
    recovery: 'Query /v1/accounting/od/rates_of_exchange with treasury_query_dataset; omit fields to see the fields it has now.',
    thrownBy: 'service',
  },
]
```

> **Implementation note:** Unmatched country filter returns `200 OK` with `{"data":[],"meta":{"total-count":0,...}}`. The service layer must check the response for empty/missing results per requested country. For multi-country requests with `in:()` filter, compare returned country set against requested countries to detect partial misses.

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`

---

### `treasury_dataframe_describe`

**Purpose:** List DataCanvas dataframes materialized by treasury data tools. Shows schema, row count, TTL, source tool, and query parameters for each active dataframe. Use before `treasury_dataframe_query` to discover table names and column types.

**Input schema:**
```ts
z.object({
  name: z.string().optional()
    .describe('Optional dataframe table name (df_XXXXX_XXXXX) to describe a single dataframe. Omit to list all active dataframes.'),
})
```

**Output schema:** (mirrors secedgar pattern)
```ts
z.object({
  dataframes: z.array(z.object({
    name: z.string().describe('Canvas table name (df_XXXXX_XXXXX).'),
    source_tool: z.string().describe('Treasury tool that produced this dataframe.'),
    query_params: z.record(z.string(), z.unknown()).describe('Input parameters the source tool was called with.'),
    created_at: z.string(),
    expires_at: z.string().describe('ISO 8601 time this table expires, fixed when it was staged; queries do not extend it. A server restart, or the shared canvas reaching its maximum lifetime, can remove the table sooner.'),
    row_count: z.number(),
    truncated: z.boolean(),
    max_rows: z.number().optional(),
    column_schema: z.array(z.object({
      name: z.string(),
      type: z.string(),
      nullable: z.boolean(),
    })),
  })),
})
```

**Errors:**
```ts
errors: [
  {
    reason: 'canvas_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    when: 'CANVAS_PROVIDER_TYPE is not set to duckdb',
    recovery: 'Set CANVAS_PROVIDER_TYPE=duckdb in the server environment to enable DataCanvas.',
  },
]
```

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false`

**Canvas lifecycle.** Each tenant has one shared canvas, resolved through the framework's `DataCanvas.acquireShared` on the `canvas-id` state key, so concurrent first stagings converge on one canvas instead of each minting its own and stranding the others' tables. Staging and `treasury_dataframe_query` mint the canvas when none is live; describe, drop, and the expiry sweep never do, and with no live canvas describe lists nothing. When no live canvas holds the tenant's tables (the absolute cap, or a restart over persistent storage), every `df-meta/` record is deleted by key: past the cap the stored id has expired with the canvas, so the dead id is not always known. Describe also deletes any record whose table is no longer on the live canvas, reading the records before the canvas's table list so a table committing in between keeps its record. A table's `expires_at` is fixed at staging and is the latest it can remain; the canvas's cap or a restart can end it sooner.

**Column types.** A table a data tool stages is registered under the schema the framework infers from its rows: every Treasury value is a string, so every column is `VARCHAR`, and every inferred column is nullable. A `register_as` table takes its types from the SELECT that built it, so after the CTAS the bridge reads the new table back with `CanvasInstance.describe` and records those columns, `engineType` included. Describe reports a column's `engineType` — the type as DuckDB spells it (`DECIMAL(20,2)`, `INTEGER`) — when the record carries one, and the `type` tag otherwise. The tag is a registration approximation that maps `DECIMAL` and other types outside its list to `VARCHAR`, which would send a caller to CAST a column that is already numeric; for staged tables it is exact. A table dropped between the CTAS and that read fails the call as `missing_table`, with no record written.

---

### `treasury_dataframe_query`

**Purpose:** Run a SELECT query against DataCanvas dataframes registered by treasury data tools. Standard DuckDB SQL with joins, aggregates, window functions, and CTEs. Use `treasury_dataframe_describe` to list available table names and column schemas before querying.

**Input schema:**
```ts
z.object({
  sql: z.string().min(1)
    .describe('Single-statement SELECT against df_<id> tables. Tables staged from Treasury API rows hold every value as VARCHAR (strings), per the API contract — CAST to DECIMAL or DATE for arithmetic and date comparisons; a register_as table keeps the column types its SELECT produced. Example: SELECT record_date, CAST(tot_pub_debt_out_amt AS DECIMAL) AS debt FROM df_xxxxx ORDER BY record_date DESC LIMIT 10.'),
  register_as: z.string().optional()
    .describe('Persist the result as a new dataframe under this exact name, to chain analyses. Use a plain identifier (letters, digits, underscores, starting with a letter or underscore); a df_ prefix keeps it consistent with the tables the data tools mint, and a DuckDB system-catalog or metadata-view name (duckdb_tables, pg_tables, information_schema, …) is refused before anything is staged. Echoed back in registered_as.'),
  preview: z.number().int().min(0).max(10000).optional()
    .describe('Rows in the immediate response. Defaults to row_limit and may not exceed it. Set lower when using register_as.'),
  row_limit: z.number().int().min(1).max(10000).default(1000)
    .describe('Hard cap on rows the query may produce. Default 1000, max 10000. A query matching more rows than this stops at the cap and row_count_capped comes back true — raise it, or use register_as to materialize the whole result.'),
})
```

`preview` may never exceed `row_limit` — the canvas rejects that pair outright. So whenever `preview` is supplied it is the binding cap, and truncation guidance must name it rather than `row_limit`; at equality both have to move together.

The two caps truncate differently and only one is visible in the row arithmetic. `preview` trims the returned rows and leaves `row_count` exact, so `row_count > rows.length` detects it. `row_limit` bounds the query itself, so it produces exactly that many rows and `row_count === rows.length` — indistinguishable from a table holding exactly `row_limit` rows. The canvas reads one row past the cap and reports `truncated` on its `QueryResult`; that flag is the only signal, and it drives `row_count_capped`. Guidance for it names `row_limit` and `register_as`, never `preview`, which cannot move a cap it already sits at or below.

**Output schema:**
```ts
z.object({
  columns: z.array(z.string()),
  row_count: z.number().describe('Rows the query produced, up to row_limit. Exceeds rows.length when preview returned fewer. Read with row_count_capped: when that is true this number is row_limit itself, and the size of the full result is not in this response.'),
  row_count_capped: z.boolean().describe('True when the query matched more rows than row_limit, so row_count is that cap rather than a total. False means row_count is exact — including when it happens to equal row_limit.'),
  rows: z.array(z.record(z.string(), z.unknown())),
  registered_as: z.string().optional(),
  expires_at: z.string().optional(),
})
```

**Enrichment (reaches both structuredContent and content[] automatically):**
```ts
enrichment: {
  notice: z.string().optional()
    .describe('Guidance when the query returned no rows, or when results were capped by preview or row_limit.'),
  truncated: z.boolean().optional()
    .describe('True when the returned rows were capped below the full result set.'),
  shown: z.number().optional()
    .describe('Number of rows returned in this response.'),
  cap: z.number().optional()
    .describe('The row cap that was applied — preview when supplied, otherwise row_limit.'),
}
```

**Errors:**
```ts
errors: [
  {
    reason: 'canvas_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    when: 'CANVAS_PROVIDER_TYPE is not set to duckdb',
    recovery: 'Set CANVAS_PROVIDER_TYPE=duckdb in the server environment to enable DataCanvas.',
  },
  {
    reason: 'system_catalog_access',
    code: JsonRpcErrorCode.ValidationError,
    when: 'SQL references a denied DuckDB system catalog (information_schema, pg_catalog, sqlite_master, duckdb_*)',
    recovery: 'Query only df_<id> tables. Use treasury_dataframe_describe to list available dataframes.',
  },
  {
    reason: 'invalid_sql',
    code: JsonRpcErrorCode.ValidationError,
    when: 'SQL is not a SELECT, contains DDL/DML, uses disallowed table functions, fails to parse or prepare, or references file paths',
    recovery: 'Only SELECT statements are permitted. Reference dataframes by name from treasury_dataframe_describe.',
  },
  {
    reason: 'sql_execution_error',
    code: JsonRpcErrorCode.ValidationError,
    when: 'A valid SELECT failed during execution on staged data (for example, casting a non-numeric or "null" string, an invalid regex or strptime pattern, numeric overflow, or invalid table-function arguments)',
    recovery: 'Use TRY_CAST or NULLIF(..., \'null\') for string-typed staged columns, and call treasury_dataframe_describe to inspect column names and types.',
  },
  {
    reason: 'register_as_clash',
    code: JsonRpcErrorCode.ValidationError,
    when: 'register_as names a dataframe table that already exists on this tenant\'s DataCanvas (case-insensitive)',
    recovery: 'Choose a different register_as name; call treasury_dataframe_describe to list existing dataframe names.',
  },
  {
    reason: 'missing_table',
    code: JsonRpcErrorCode.NotFound,
    when: 'A df_<id> table named in the SQL is not on the canvas — its TTL expired, it was dropped, or it was never registered',
    recovery: 'Call treasury_dataframe_describe to list live tables, or re-stage the rows by passing canvas_id to treasury_query_dataset, or to treasury_get_debt, treasury_get_interest_rates, or treasury_get_exchange_rates with mode=series.',
  },
  {
    reason: 'invalid_query_bounds',
    code: JsonRpcErrorCode.ValidationError,
    when: 'preview exceeds row_limit, or row_limit exceeds the row ceiling this server allows',
    recovery: 'Keep preview at or below row_limit, and keep row_limit within the ceiling this server allows.',
  },
]
```

`missing_table`, `invalid_query_bounds`, `register_as_clash`, `sql_execution_error`, and DuckDB's `sql_read_only`/`sql_parse_error` originate in the framework canvas layer. The handler maps `SQL_GATE_REASONS` plus explicit `DUCKDB_ERROR_REASONS.sqlReadOnly` and `DUCKDB_ERROR_REASONS.sqlParseError` onto `invalid_sql` (carrying `canvas_reason`, never spreading `Object.values(DUCKDB_ERROR_REASONS)` so `export_out_of_memory` `DatabaseError` faults pass through untouched). `sql_execution_error` preserves DuckDB's four class-specific hints (`Conversion`, `Invalid Input`, `Out of Range`, execution `Binder`) with the contract recovery as fallback. `missing_table`, `invalid_query_bounds`, and `register_as_clash` replace generic framework wording (including drop-assuming advice, since `TREASURY_DATAFRAME_DROP_ENABLED` defaults `false`) with this server's tool and parameter names, and `missing_table` and `register_as_clash` pass `literals: [tableName]` for code-span rendering on `content[]`.

> **Implementation note (mirrors secedgar gold standard):** Use `ctx.enrich.notice(...)` in the handler for empty-result and row-cap conditions — not `format()` text — so the notice reaches both `structuredContent` (Claude Code) and `content[]` (Claude Desktop) automatically. Check `result.rowCount === 0`, then `result.truncated` (the `row_limit` cap), then `result.rowCount > result.rows.length` (the `preview` cap) after executing — in that order, since a `row_limit`-capped result satisfies neither of the arithmetic tests. `register_as` is forwarded to the canvas provider verbatim: neither this server's bridge nor the framework's `CanvasInstance.query()` checks it against the `df_XXXXX_XXXXX` shape, so its description must not assert one. The bridge does refuse a name the system-catalog deny would refuse in SQL (`duckdb_tables`, `pg_class`, …) with `system_catalog_access`, before any canvas is resolved: such a table is unreachable, and `duckdb_columns` / `duckdb_views` also break the canvas's own describe and later `register_as` calls for the tenant.

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false`

---

## Domain Mapping

| Noun | Operations | Tool |
|:-----|:-----------|:-----|
| Dataset catalog | list, search, filter | `treasury_list_datasets` |
| Any dataset | query (fields/filter/sort/paginate), spill to canvas | `treasury_query_dataset` |
| National debt | latest, by date, time series | `treasury_get_debt` |
| Interest rates | latest snapshot, time series, by security type | `treasury_get_interest_rates` |
| Exchange rates | latest quarter, time series, by country | `treasury_get_exchange_rates` |
| DataCanvas | describe tables, run SQL | `treasury_dataframe_describe`, `treasury_dataframe_query` |

---

## API Reference

### Query grammar (verified live)

```
GET {base}/{endpoint}
  ?fields=field1,field2,...
  &filter=col:op:value[,col:op:value]
  &sort=[-]fieldname
  &page[size]=N        # default 100; 10,000 max (404 above it)
  &page[number]=N      # 1-indexed
```

**Filter operators (verified):** `eq`, `gt`, `gte`, `lt`, `lte`, `in`
- `in` syntax: `field:in:(val1,val2,val3)`
- Multiple filters: comma-separated in one `filter=` parameter
- Invalid operator returns the plain `404 Not Found` every rejected query gets (it once returned `{"error":"Invalid Query Param","message":"Invalid query parameter: Operator ':xxx:' is not supported."}`)

**Response envelope:**
```json
{
  "data": [ /* rows — all values are strings */ ],
  "meta": {
    "count": 2,
    "labels": { "field": "Human Label" },
    "dataTypes": { "field": "DATE|CURRENCY|STRING|NUMBER|PERCENTAGE|INTEGER|YEAR|QUARTER|MONTH|DAY" },
    "dataFormats": { "field": "YYYY-MM-DD|$10.20|String|..." },
    "total-count": 8369,
    "total-pages": 4185
  },
  "links": {
    "self": "&page%5Bnumber%5D=1&page%5Bsize%5D=2",
    "first": "...", "prev": null, "next": "...", "last": "..."
  }
}
```

**Note:** `links` values are query-string fragments, not full URLs — `self`, `first`, etc. strip the base and endpoint. Pagination must be reconstructed from `meta["total-count"]` and `meta["total-pages"]`.

**Error shapes (verified live 2026-11-16):**
- **404 `text/plain` `Not Found`:** a missing path, and every rejected query on an existing one — an unknown name in `fields`, a filter, or `sort` (a `+` prefix or surrounding whitespace included; only `-` is stripped), a sort field `fields` leaves out (`fields=record_date&sort=-tot_pub_debt_out_amt`; the same query with `tot_pub_debt_out_amt` selected answers 200), an unsupported operator, an empty filter value, a page past the end, `page[size]` above 10,000. A filter field need not be selected: `fields=record_date&filter=tot_pub_debt_out_amt:gt:1` answers 200. A bare `?page[size]=1` on an existing path answers 200 with `meta.labels` keyed by every field (a filtered query that matches nothing carries the full `meta.labels` too). Classification: Decision 16.
- **Malformed filter values are not rejected:** `record_date:gte:notadate`, an extra colon, parentheses around an `eq` value, `in` without parentheses — 200 with zero rows. Duplicate names in `fields` are accepted.
- **A comma inside a filter value starts another condition:** `record_date:eq:2024-01-03,src_line_nbr:eq:1` answers 200 with the one row matching both, and `record_date:eq:2024-01-03,nope:eq:1` answers 404 for the unknown `nope`. A comma that begins no condition (`record_date:eq:2024-01-02,2024-01-03`) matches nothing, and `tot_pub_debt_out_amt:gt:1,000` answers 503 (verified live 2026-11-16). `fetchPage` refuses any comma in a filter value before sending, so none of these reaches the API.
- **A non-number on a numeric field answers 503 `text/html`:** `tot_pub_debt_out_amt:gt:abc` and `src_line_nbr:eq:abc` return the CDN's outage page, which retries as any 5xx does; a non-number on a year field (`record_fiscal_year:eq:abc`) matches nothing.
- **503 `text/html`:** outage page from the CDN — retryable `ServiceUnavailable`, like any 5xx.
- **400 JSON `{"error":"Invalid Query Param","message":"..."}`:** the earlier rejection shape, no longer sent. Its three message patterns are still classified if it returns: `Field 'X' does not exist` → `invalid_field`, `Operator ':op:' is not supported` → `invalid_filter`, `Page #N is out of range` → `page_out_of_range`. That body names the unknown field without listing the endpoint's fields, so its `invalid_field` hint sends the caller to a bare `treasury_query_dataset` call, whose `field_labels` and table header name every field.
- **Empty results (date/country not found):** Returns `200 OK` with `{"data":[],"meta":{"total-count":0,...}}`. NOT a 4xx. Service layer must check `meta["total-count"] === 0` to surface domain-level not-found conditions.

**Retry classification.** The status class decides retryability; content type never selects a reason, and the message patterns above only pick a more specific one. A 4xx carries the framework's `httpStatusToErrorCode` mapping, which `withRetry` treats as terminal — except 408/425/429, where waiting is the remedy. A 5xx, an outage page included, is `ServiceUnavailable` with `retryable: true` and keeps its retry budget. Message matching must never be what decides whether to retry: a fourth 400 message pattern nobody has seen yet still fails fast. The whole ladder runs inside one deadline shared by every request of the tool call (Decision 17).

**Null values:** Returned as the string `"null"`. All value conversion must be defensive (`val === "null" ? null : val`).

### Key endpoints (verified live)

| Endpoint | Dataset | Update cadence | Notable fields |
|:---------|:--------|:---------------|:---------------|
| `/v2/accounting/od/debt_to_penny` | Debt to the Penny | Daily (business days) | `tot_pub_debt_out_amt`, `debt_held_public_amt`, `intragov_hold_amt` |
| `/v2/accounting/od/avg_interest_rates` | Avg Interest Rates | Monthly | `security_desc`, `security_type_desc`, `avg_interest_rate_amt` |
| `/v1/accounting/od/rates_of_exchange` | Rates of Exchange | Quarterly | `country`, `currency`, `exchange_rate`, `effective_date` |
| `/v1/accounting/mts/mts_table_5` | MTS Table 5 (Outlays by agency) | Monthly | `classification_desc`, `current_fytd_gross_outly_amt` |
| `/v1/accounting/mts/mts_table_4` | MTS Table 4 (Receipts) | Monthly | `classification_desc`, `current_fytd_gross_rcpt_amt` |
| `/v1/accounting/dts/operating_cash_balance` | DTS Cash Balance | Daily | TGA balance |

---

## Workflow Analysis

### `treasury_get_debt` (mode=series, canvas)

| # | Action | Purpose |
|:--|:-------|:--------|
| 1 | Build filter: `record_date:gte:{start_date},record_date:lte:{end_date}` | Date-scoped query |
| 2 | `GET /v2/accounting/od/debt_to_penny?fields=record_date,tot_pub_debt_out_amt,debt_held_public_amt,intragov_hold_amt&filter=...&sort=-record_date&page[size]=10000&page[number]=N` | Walk pages until the match is exhausted or 50,000 rows are held |
| 3 | If `canvas_id` was set or `total-count` > 500: `canvasBridge.registerDataframe()` over every retrieved row | Register dataframe |
| 4 | Return inline preview (first 20 rows) + `canvas_id` + `total_records` + `retrieved_records` | Response |

One API call covers most series queries — 10,000 is the API's hard `page[size]` ceiling (above it the request is rejected, not clamped), and the whole daily history is still under 8,500 rows. Paging exists for the case where a filter is absent or a future history outgrows one page; it stops at 50,000 rows and reports `retrieved_records` below `total_records` rather than claiming rows it never fetched.

### `treasury_query_dataset` (generic, canvas)

| # | Action | Purpose |
|:--|:-------|:--------|
| 1 | Normalize names and the endpoint path (Decision 18), then check `endpoint` against the embedded catalog (warn, not block) | Catch typos early |
| 2 | Build `fields=`, `filter=`, `sort=` from structured inputs | Translation layer |
| 3 | `GET {endpoint}?...&page[size]={page_size}&page[number]={page_number}` | Fetch one page |
| 4 | If `canvas_id` is non-empty and the page has rows: register via `canvasBridge.registerDataframe()` | Canvas registration |
| 5 | Return rows, metadata, assigned table name | Response |

---

## Known Limitations

- **No programmatic dataset catalog.** The API has no `/datasets` discovery endpoint — the catalog must be embedded as static data in the server and maintained as Treasury moves datasets. The embedded catalog covers 17 curated endpoints out of the 179 Treasury publishes across 53 datasets; anything outside it is still reachable by passing the path to `treasury_query_dataset`. Treasury moves an endpoint between the `/v1/` and `/v2/` prefix and renames one outright without leaving a redirect, so drift is silent — `bun run verify:catalog` is what surfaces it.
- **All values are strings.** The API returns every value (including dates, numbers, currencies) as a JSON string. All parsing and type conversion is the consumer's responsibility. `"null"` is a string, not JSON null. Verified: MTS table 5 `current_fytd_gross_outly_amt` returns `"null"` for many rows.
- **Empty results ≠ 404.** Filtering for a date with no data (weekend, holiday) or an unrecognized country/security returns `200 OK` with `data:[]` and `meta["total-count"]:0`. Service layer must detect this pattern explicitly — it cannot rely on HTTP status codes for "not found" domain conditions.
- **`CURRENCY0` dataType variant.** Some endpoints (e.g., `operating_cash_balance`) use `CURRENCY0` in `meta.dataTypes` (whole-dollar amounts, no cents). The service layer and embedded catalog should handle this alongside `CURRENCY`.
- **`links` values are fragments, not absolute URLs.** `meta["total-count"]` and `meta["total-pages"]` are the reliable pagination signals.
- **Exchange rate dates.** Every `record_date` on `rates_of_exchange` is a quarter end; `filter=record_date:eq:2026-02-15` returns empty. `effective_date` is not so constrained — an amendment carries a mid-quarter one.
- **`avg_interest_rates` security name matching.** The `filter=security_desc:eq:...` filter requires exact string matching including full capitalization and parenthetical qualifiers (e.g., "Treasury Inflation-Protected Securities (TIPS)"). Partial matches do not work — `lt`/`gt`/`gte`/`lte` are not meaningful for string fields.
- **Fiscal year vs. calendar year.** The US federal fiscal year runs Oct 1 – Sep 30. Records carry both `record_fiscal_year` and `record_calendar_year` fields. Agents asking "FY2025 spending" should filter on `record_fiscal_year:eq:2025`, not calendar year.
- **MTS tables are complex.** MTS has 9+ tables with hierarchical `parent_id`/`classification_id` structure. Summarizing federal spending/receipts requires understanding the table hierarchy. The generic `treasury_query_dataset` exposes them; `treasury_list_datasets` documents the key tables. No dedicated MTS convenience tool is included in v1 — the hierarchical structure makes a clean convenience wrapper complex and the `treasury_query_dataset` tool covers the access pattern.

---

## Decisions Log

### 1. No dedicated MTS convenience tool

**Decision:** `treasury_get_debt`, `treasury_get_interest_rates`, and `treasury_get_exchange_rates` cover the three headline convenience tools. Monthly Treasury Statement (revenue/outlays/deficit) is not wrapped in a convenience tool for v1.

**Rationale:** MTS data is spread across 9 hierarchical tables with `parent_id`/`classification_id` nesting and `data_type_cd`/`record_type_cd` codes that require interpreting. A truly useful "get the deficit" tool would need to know which table (MTS Table 1 for surplus/deficit, Table 5 for outlays, Table 4 for receipts), which `line_code_nbr` (e.g., 120 for net outlays total), and how to filter out subtotal rows. The complexity is non-trivial and the data is already reachable via `treasury_query_dataset`. Defer to v2 after field-testing reveals how agents actually approach deficit/spending queries.

### 2. DataCanvas: YES — for series queries on `treasury_query_dataset`, `treasury_get_debt`, `treasury_get_interest_rates`, `treasury_get_exchange_rates`

**Decision:** DataCanvas opt-in via `canvas_id` parameter on the four data tools, plus dedicated `treasury_dataframe_describe` and `treasury_dataframe_query` tools. Pattern mirrors secedgar exactly.

**Rationale:** Treasury data is inherently time-series. Debt history from 1993 is ~8,400 rows and grows every business day; full exchange rate history is ~19,000 rows; a multi-security multi-year interest rate series can be 4,000+ rows. These are non-trivial to reason about inline but straightforward with SQL (`SELECT record_date, CAST(tot_pub_debt_out_amt AS DECIMAL) AS debt FROM df_xxxxx WHERE record_date >= '2020-01-01' ORDER BY record_date`). DataCanvas earns its keep here. However, for typical queries (latest debt, this quarter's FX rates, current month's interest rates), results are small enough to inline — canvas is additive, not required.

**Implementation note (as built):** registration goes through this server's own `canvasBridge.registerDataframe`, not `api-canvas`'s `spillover()` helper — the bridge owns `df_XXXXX_XXXXX` minting, the framework's `inferSchemaFromRows` schema, which makes every column nullable as Treasury's sparse "null" strings require, and per-table TTL and provenance in `ctx.state`. Staging triggers: the convenience tools stage on a non-empty `canvas_id` **or** on a row threshold (500 for debt and exchange rates, 200 for interest rates); `treasury_query_dataset` stages only on an explicit `canvas_id`, since the generic tool cannot judge result size without a count query first.

### 3. No programmatic catalog API — embedded static catalog

**Decision:** `treasury_list_datasets` serves from an embedded `datasets.ts` map, not a live API call.

**Rationale:** The Treasury API has no `/datasets` endpoint (verified — returns 404). The catalog is available only via the HTML documentation page. Embedding is the only option, and serving it costs no round trip. What embedding does not buy is accuracy: the catalog is the documented first step, and the recovery hint on `invalid_endpoint` points back at it, so a stale entry hands the caller a value that fails and then routes them to the source of the failure. (`invalid_field` lists the endpoint's live fields instead.) `bun run verify:catalog` closes that loop — it probes every entry against the live API and fails on a path that does not answer or a field the endpoint does not have. It is a script rather than a test because it needs the network; the catalog's own shape (unique paths, query-legal field names, `record_date` on every entry) is pinned offline in the `treasury_list_datasets` suite.

### 4. Exchange rate disambiguation — statutory vs. market rates

**Decision:** The tool is named `treasury_get_exchange_rates` (not "currency exchange" or "FX rates"). The description, `note` output field, and parameter descriptions all explicitly state: *these are official quarterly reporting rates required for federal USD conversion, not market exchange rates.*

**Rationale:** The `rates_of_exchange` dataset is the single most likely tool to be misused. An agent (or human) asking "what's the exchange rate for EUR/USD?" and using this answer for a financial transaction would get a quarterly rate that can be weeks stale and chosen for regulatory compliance, not price accuracy. The disambiguation is built into the tool's surface — not just documentation.

### 5. Filter operator list is exhaustive: `eq`, `gt`, `gte`, `lt`, `lte`, `in`

**Decision:** The six confirmed operators are the complete set. No `ne` (not equal), no `contains`, no regex.

**Rationale:** Verified by probing — an invalid operator is rejected (now with the plain 404 every rejected query gets; originally `{"error":"Invalid Query Param","message":"Invalid query parameter: Operator ':xxx:' is not supported."}`). The official docs list the same six. The Zod enum on `treasury_query_dataset.filters[].operator` should be constrained to exactly these six.

### 6. All API values are strings — no server-side coercion

**Decision:** The `data` field in `treasury_query_dataset` output is typed as `z.record(z.string(), z.string())`. The convenience tools (`treasury_get_debt` etc.) return string amounts in their output schema, with field descriptions noting the string type.

**Rationale:** The API specification explicitly states all values are strings, including dates, numbers, and currencies. Coercing on the server (e.g., `parseFloat(row.tot_pub_debt_out_amt)`) risks precision loss on large CURRENCY values (the national debt has 14 significant digits — JavaScript floats only have 15–16). The DataCanvas path (via DuckDB) can CAST safely; inline callers should be aware of the string contract. The output description documents this clearly.

### 7. `treasury_query_dataset` does not paginate internally

**Decision:** The tool fetches one page per call (specified by `page_size` and `page_number`). It does not auto-paginate across all pages.

**Rationale:** Auto-pagination would be unbounded and could generate dozens of API calls for a large dataset. The `total_count` and `total_pages` in the response let the agent paginate explicitly if needed. For large result sets, the `canvas_id` approach (register one page into canvas, then SQL across it) is preferable. If an agent needs all pages in one call, it can iterate explicitly with `page_number` increments.

### 8. Empty-results detection is the not-found signal — not HTTP status

**Decision:** The `no_data_for_date` and `country_not_found` errors are detected by checking `meta["total-count"] === 0` in a 200 OK response, not by catching an HTTP 404 or 4xx.

**Rationale:** Verified live: filtering for a weekend date or an unrecognized country returns `HTTP 200` with `{"data":[],"meta":{"total-count":0,...}}`. The API returns 404 for a missing endpoint path and for a rejected query alike — a bad field, operator, or page — and the service tells them apart with a bare probe (Decision 16). Domain-level "not found" conditions always come back as successful responses with empty data. The service layer handles three outcomes: (1) a 404 → `invalid_endpoint`, `invalid_field`, `sort_field_not_selected`, `page_out_of_range`, or `invalid_filter` by probe, (2) a 5xx → retryable `ServiceUnavailable`, (3) `200 OK` with `total-count: 0` → domain not-found per caller.

### 9. `treasury_list_datasets` uses embedded catalog, not runtime validation of `treasury_query_dataset` endpoint input

**Decision:** `treasury_query_dataset` does a soft catalog check (warn in enrichment if endpoint not found in catalog) but does not hard-block on unrecognized endpoints.

**Rationale:** The catalog might be stale if Treasury adds new endpoints before a server update. Hard-blocking would break access to new endpoints. Instead: validate against the catalog for known typos, surface a warning notice, but let the request through. The API will return its own 404 if the endpoint is genuinely invalid — the service layer converts that to an `invalid_endpoint` error.

### 10. Retryability keys on the HTTP status class, never on the error message

**Decision:** `FiscalDataService.fetchPage` derives the thrown error's code from the response status (`httpStatusToErrorCode` for 4xx, `ServiceUnavailable` otherwise) and lets `withRetry`'s code-based predicate follow from it. Message pattern matching only selects a more specific `reason`, and content type selects nothing: an HTML 503 outage page once read as `invalid_endpoint` and was never retried.

**Rationale:** The 400 message patterns are an open set — Fiscal Data returned one for bad fields, one for bad operators, one for out-of-range pages, and there is no published list. When retryability was decided by which patterns matched, every unmatched 400 defaulted to `ServiceUnavailable` and burned the full retry budget on a rejection the API would never reverse; the caller waited seconds for a verdict available on the first response and then read `(failed after 4 attempts)`, which reads like an upstream flake. Keying on the status class means an unrecognized 400 fails fast on its own, so adding a fourth message pattern is a reason refinement rather than a retry fix.

### 11. Recovery hints name only what the caller can reach

**Decision:** Every declared `recovery` hint and every `ctx.enrich` guidance string names an MCP tool on this server or an input parameter of the tool that was just called. Errors originating in the framework are rerouted through `ctx.fail` with both message and hint rewritten; guidance that varies by request state branches on what the caller actually sent.

**Rationale:** A hint the caller cannot act on is worse than none — it costs a round trip and reads as authoritative. Three shapes recur: a framework hint naming in-process methods (`registerTable()`, `describe()`) that no MCP client can call; a hint naming the remedy the caller already applied (advising `canvas_id` to someone who passed `canvas_id`, or explaining business days to someone who omitted `date` entirely); and a hint naming the wrong lever (advising `row_limit` when `preview` is the smaller, binding cap). Each is caught by asking one question of the string: from the caller's seat, is the thing it names reachable, and is it the thing that actually bound?

### 12. No hard-coded "as of" figure anywhere in the surface

**Decision:** No hard-coded "as of" figure anywhere in the surface. Descriptions carry scope and cadence; the values come from calling the tool.

**Rationale:** A dated snapshot in a `tools/list` string goes stale on the upstream's own publication schedule — daily for debt, monthly for interest rates, quarterly for exchange rates — and an agent that reads one plans against a number the very next call disproves.

### 13. A response that is incomplete says so, on both consumption paths

**Decision:** Every path that can return less than it matched discloses it. A fetch bounded by a page size or a row bound reports what it retrieved beside the upstream match (`retrieved_records` against `total_records`); an inline array capped below what was retrieved calls `ctx.enrich.truncated`; a query capped by `row_limit` sets `row_count_capped`; staging that was requested and produced no table says why. Where a bound can be removed rather than disclosed, it is: `treasury_get_exchange_rates` asks for the newest quarter by its own date instead of taking a fixed slice of the newest rows, and walks pages for a series rather than stopping at one.

**Rationale:** Silent incompleteness is the worst failure this surface can have, because the caller cannot detect it and the response looks authoritative. Three shapes produced it. A fixed fetch bound sized against a set that grows past it — a 200-row page against a quarter that reached 201, dropping a currency with nothing in the response to say so. A cap applied only on the branch that had somewhere to put the remainder — `canvasId ? rows.slice(0, 20) : rows` returns everything when no canvas is configured, which is the default install. And a cap the row arithmetic cannot see — `row_limit` produces exactly the rows it permits, so `row_count > rows.length` never fires and 1,000 rows of 19,000 read as complete. The test each of them fails: from the response alone, can the caller tell a complete answer from a truncated one? Disclosure has to reach both `structuredContent` and `content[]`, which is why it rides `ctx.enrich` or an output field rendered by `format()`, never `format()` text alone.

### 14. A catalog entry follows its dataset, not an endpoint that shares its name

**Decision:** When a catalog path stops resolving, the replacement is the endpoint serving the subject the entry's name, description, and fields describe — even where a live endpoint carries the old path's name. `Securities Outstanding` resolved to `/v1/debt/mspd/mspd_table_1` (MSPD Summary of Treasury Securities Outstanding) rather than to `/v1/accounting/od/securities_outstanding`, which does answer but belongs to Electronic Securities Transactions and reports TreasuryDirect holdings only.

**Rationale:** The entry described marketable and non-marketable securities outstanding split into debt held by the public and intragovernmental holdings, and its field names were near-misses of MSPD table 1's (`outstanding_held_public_mil_amt` for `debt_held_public_mil_amt`). Repointing on the name match would have kept the entry green while silently changing what it returns — a caller who picked it for the public/intragovernmental split would get a narrower dataset that has no such split, with nothing in the catalog to say so. A path that resolves is the gate's bar, not the catalog's; the catalog's bar is that the data answers the description a caller chose it from.

### 15. Field lists mirror the endpoint, except where the surface is unmanageable

**Decision:** Each entry lists the endpoint's full field set. `treasury_offset_program` (42 fields) and `auctions_query` (114) carry a curated subset instead, and say so in the description.

**Rationale:** Under-listing is the milder half of catalog drift — `fields` is optional on `treasury_query_dataset`, so an omitted name costs discoverability rather than a failed call — but a caller after an unlisted field has to find it first, by a bare `treasury_query_dataset` call or by a failed one whose `invalid_field` lists every name the endpoint has. Mirroring also keeps the verifier's informational output meaningful: with the full set listed, a new upstream column surfaces as the one unlisted-field finding in the report instead of vanishing into standing noise from every entry at once. The two exceptions earn it — 114 fields would dominate a `treasury_list_datasets` response that has sixteen other entries to carry.

### 16. A 404 on a query is classified by one bare probe

**Decision:** When a request carrying `fields`, a filter, `sort`, or `page_number` > 1 gets a 404, `fetchPage` sends one bare request to the same path (`page[size]=1`, nothing else) and classifies from its answer. A 404 is `invalid_endpoint`. A 200 lists every field in `meta.labels`, and the verdicts run in order from there. A requested name absent from it is `invalid_field`, whose message names each unknown name and lists every field. With every name present, a sort field the query's `fields` leaves out is `sort_field_not_selected`, whose message names each one. Then the rejection is `page_out_of_range` past page 1, and on page 1 `invalid_filter` when the query carries a filter or sort. A page-1 query of `fields` alone, every name present, carries nothing the API rejects, so its 404 is a retryable `ServiceUnavailable`. A probe that cannot answer — any other status, an HTML or unparseable body, a network error, its own timeout — is a retryable `ServiceUnavailable` that says the query was rejected, never `invalid_endpoint`. A success never probes, and neither does a 404 on a request carrying none of those parameters: that one is `invalid_endpoint` directly.

**Rationale:** The API answers every rejected query with the same `404 text/plain` it gives a missing path, so the status alone reported existing endpoints as nonexistent and routed callers back to a path they already held. A bare request is the cheapest question that separates the two — about 0.3 s, paid only on a failure that already cost a round trip — and its `meta.labels` covers fields the catalog omits and endpoints it does not carry. The order runs from the most specific fault to the least. An unknown name is checked first because the sort check compares names against `fields` and would otherwise blame a misspelled sort field for not being selected. The sort check comes before the page check because a later page of a query the API refuses outright is not past any end, and before `invalid_filter`, whose hint would send the caller after filter values that are fine. Malformed filter values come back 200 with zero rows rather than rejected, so with every name valid and every sort field selected on page 1, what remains is the filter or sort expression itself, which the probe-route hint tells the caller to find by bisection: resend without sort, then with one filter at a time. A comma inside a value never gets this far, since `fetchPage` refuses it before sending (Decision 18). A later page that is really a malformed filter reads as `page_out_of_range`; its hint leads the caller to page 1, where the same query surfaces as `invalid_filter`.

### 17. One budget bounds every request a tool call makes

**Decision:** Every attempt, backoff, and probe of every Fiscal Data request one tool call makes runs inside a single 50 s budget. `treasury_get_debt`, `treasury_get_interest_rates`, and `treasury_get_exchange_rates` read the clock as their handler begins and bind that instant once, in the `createEndpointFetcher` request function every request goes through, which passes it to `fetchPage` as `budgetStart`; `fetchPage` hands `withRetry` only what is left as its `deadlineMs`, and a call that finds nothing left fails at once as the same `Timeout` (`reason: 'retry_deadline_exceeded'`) without sending a request. `treasury_query_dataset` makes one request and passes no `budgetStart`, which starts the budget at that call. Each HTTP exchange — the query or the probe — keeps its own 30 s timer, and both run on the ladder's signal, which composes the deadline with the caller's. A caller cancellation passes through unchanged. A probe is never retried on its own: one that cannot answer fails its attempt, and the ladder repeats query and probe together within the same budget.

A call that starts with part of the budget already spent names that spend in its expiry — `Fiscal Data request for endpoint "…" (29999ms into this tool call's 50000ms budget) exceeded its 20001ms retry deadline after 1 attempt.` — since the remainder alone reads as a per-request limit.

**Rationale:** MCP SDK clients abandon a request at 60 s. Four 30 s attempts plus backoff came to more than two minutes, so a stalled upstream reached the caller as a transport timeout instead of this server's error, and a probe inside each attempt would only have lengthened it. A total budget is the one bound that an attempt count and a per-attempt timer cannot express between them; the 10 s left under 60 s covers the handler's own work and the transport. A budget per `fetchPage` call does not hold that bound for a tool that chains calls — a debt series walking pages, the exchange-rate probe for the newest quarter, the span probes and month listing behind an empty interest-rate match — because a stall on a later call ran its own 50 s on top of what the earlier ones spent: 80 s for a series whose fourth page stalled after three 10 s pages. The start instant travels as an explicit option rather than state keyed off the request context. Each convenience tool binds it once, in the per-call request function every request goes through (`createEndpointFetcher`, Decision 19), so no request can leave it out.

### 18. `treasury_query_dataset` normalizes input that has one clear reading

**Decision:** Before anything reads them, the handler trims each `fields` entry, each filter `field`, and each comma-separated `sort` term (keeping its `-`), and trims `endpoint` and adds a missing leading `/`. The catalog check, the request, the echoed `endpoint`, error data, and the staged table's provenance all carry the normalized values. Filter values pass through as sent, and nothing that changes which rows come back is rewritten: a sort field missing from `fields` fails as `sort_field_not_selected` rather than being added, because adding a field to a selection changes its distinct combinations. A filter value holding a comma is refused in `fetchPage` before any request, for every tool, as `invalid_filter` with `field` and `value` in `data`.

**Rationale:** The API strips no whitespace from a name and the base URL has no trailing slash, so each of these inputs failed as something it was not. `v2/accounting/od/debt_to_penny` read as `invalid_endpoint`, and `sort: "record_date, -tot_pub_debt_out_amt"` failed as an unknown field named `" -tot_pub_debt_out_amt"`; replacing that with the listed name dropped the `-` and flipped the sort. Each input has one reading, so sending it is safe, where rejecting it would cost a round trip and invite a wrong repair. A comma in a filter value has no such reading: the API takes it as the start of another condition — `record_date:eq:2024-01-03,src_line_nbr:eq:1` returns the rows of a different query, `…,nope:eq:1` answers 404, `…:gt:1,000` answers 503 — and no live country, currency, or security name contains one, so refusing it before the request costs no real input.

### 19. A convenience tool reads the service's rejections, and each answer's field list, as its own

**Decision:** `treasury_get_debt`, `treasury_get_interest_rates`, and `treasury_get_exchange_rates` send every request through one per-call function built by `createEndpointFetcher` (`src/mcp-server/tools/endpoint-fetcher.ts`). It adds `budgetStart` (Decision 17), converts two service reasons with `{ cause }`, and checks every 200. The service's `invalid_field` becomes `upstream_schema_changed` (`InternalError`), carrying the service's message (the missing field, the endpoint, the fields it has now); the contract's recovery points at querying the endpoint through `treasury_query_dataset`. The service's pre-flight comma refusal (Decision 18), an `invalid_filter` whose `data` names the filter `field` and `value`, becomes the tool's `invalid_filter` with `data: { endpoint, input, value }`, where `input` is the parameter the value came from (`date`, `start_date`, `end_date`, `security_type`, or `countries`), and the message `<input> value "<value>" contains a comma, so the call was refused before any request: the API reads a comma inside a filter value as the start of another condition.` Every other failure passes through, the probe route's `invalid_filter` (no `field` in its data) included. On a 200, every field the request selected, or every field the tool reads from a row when it selected none, must be a key of `meta.labels`; any that is missing fails as `upstream_schema_changed` with `data: { endpoint }` and the message `Field "<name>" this tool reads is gone from endpoint "<endpoint>". The response lists N fields: <list>.`, ending `The response lists no fields.` when the labels are empty. Several missing fields read `Fields "<a>", "<b>" this tool reads are gone from endpoint "<endpoint>".` Both entries carry `thrownBy: 'service'` in each contract, because the throw sits in the shared function below the handler the contract lint reads.

**Rationale:** Every field name, operator, and sort term these tools send is fixed in their source; the caller supplies only values. The service's hints are written for `treasury_query_dataset`, whose caller chose the names, and here they sent a caller after a field or an expression they never wrote. An unknown field is upstream drift, which no rephrasing fixes. A comma is the one value the API cannot take: it reads a comma inside a value as the start of another condition, so `security_type: "Treasury Bills,record_date:gte:2026-01-01"` came back 200 with a silently narrowed match, and a tail naming an unknown field drew the 404. Both are now refused before any request, and the refusal names the input the caller wrote rather than the field the tool built from it. The labels check covers what a 404 cannot. A request that selects no fields never names the fields the tool reads, so a renamed or dropped one would come back 200 and read as an empty string in every row. `meta.labels` is present on every 200, an empty match included, and lists only the selected fields when a request selects some (verified live 2026-11-16), so the interest-rate span probes, which select `record_date` alone, are checked against that field only. The `?? ''` fallbacks in each row mapping stay: they model a row that omits a field its response still lists, a sparse `country_currency_desc` among them, which the labels check leaves alone.

### 20. A lookup that only enriches an answer already in hand degrades rather than fails

**Decision:** When a request that runs after the answer arrives and only adds guidance fails with `Timeout` or `ServiceUnavailable`, the tool returns the answer with a notice saying what could not be fetched and why. The caller's cancellation still rethrows; every other code ends the call. Requests that build the answer (main fetches, series pages, the exchange-rate newest-quarter probe, and the interest-rate span probes that pick the guidance) fail as before. Today the interest-rate month listing is the only request of the first kind.

**Rationale:** Verified live: `{mode: latest, security_type: "Nope Bills"}` spent 29 s on the main query and 22 s on the listing, and ended as `Timeout retry_deadline_exceeded` at 50.0 s. That threw away an empty answer and a correct "no record carries that name" for want of a list of alternatives.

### 21. Filtered `503` numeric mismatches are classified via one bare `meta.dataTypes` probe

**Decision:** When a filtered `fetchPage` request receives HTTP `503`, the service sends at most one bare `?page[size]=1` probe per `fetchPage` call (memoized across retries, sharing the 50 s budget and caller signal) and checks each filter value against `meta.dataTypes`. Only numeric column types (`INTEGER`, `CURRENCY0`, `CURRENCY`, `NUMBER`, `PERCENTAGE`) are checked — `INTEGER` requires a 32-bit signed integer (`-2147483648..2147483647`), `CURRENCY0` requires a 64-bit signed integer (`-9223372036854775808..9223372036854775807`), and `CURRENCY`, `NUMBER`, and `PERCENTAGE` accept plain decimal/scientific numbers plus `NaN`/`Infinity`; `operator: "eq"` with literal `"null"` is always valid on numeric types. Any incompatible or out-of-range value (scalar or inside an `in` list) fails immediately as `invalid_filter` (`ValidationError`, zero retries) naming the field, value, and type with a type-specific recovery hint. Unfiltered `503`s, non-`503` 5xxs, `200`s, non-numeric columns (`DATE`, `YEAR`, `QUARTER`, `MONTH`, `DAY`, `STRING`), valid numeric values, or failed probes never trigger `invalid_filter` and keep retrying as `ServiceUnavailable` (capped at 5 total requests in a filtered outage).

**Rationale:** Verified live across all 11 catalog `meta.dataTypes`: the Fiscal Data API returns `503 text/html` whenever a filter value cannot parse for a numeric column, while non-numeric columns return `200 OK` with `total-count: 0`. Column-level decimal acceptance varies even within the same `meta.dataTypes` (`mspd_table_1.total_mil_amt` accepts decimals while `operating_cash_balance.close_today_bal` rejects them), so pre-flight static validation would cause false rejections. Reacting only on filtered `503` mirrors Decision 16 (stateless, zero overhead on `200`, halves bad-filter requests from 4 to 2). `createEndpointFetcher` guards its comma-refusal rewrite with `value.includes(',')` so non-comma `invalid_filter` errors pass through intact.

### 22. Calendar-validated `YYYY-MM-DD` date normalization across all tools

**Decision:** Shared `src/services/fiscal-data/date-input.ts` trims and zero-pads unambiguous `YYYY-M-D` calendar dates to `YYYY-MM-DD` and rejects malformed, partial (`YYYY`, `YYYY-MM`), ambiguous slash, timestamp, or impossible calendar dates (`2026-02-30`, non-leap `2025-02-29`) as `invalid_filter` naming the parameter/field and `YYYY-MM-DD`. Convenience tools (`treasury_get_debt`, `treasury_get_interest_rates`, `treasury_get_exchange_rates`) validate pre-flight (0 requests) while preserving whitespace-only omission and comma-refusal precedence. `treasury_query_dataset` validates catalogued `DATE` fields pre-flight from `DATASETS` (0 extra requests, even when `fields=` omits the date column) and checks `envelope.meta.dataTypes` after `200` for off-catalog/unlisted `DATE` fields (firing one bare `?page[size]=1` probe when `fields=` omits an uncatalogued filter column whose value is not already a valid `YYYY-MM-DD` or `eq:null`, and re-fetching once on the shared budget when unpadded dates normalize), preserving `eq:null` and comma-refusal precedence. `scripts/verify-catalog.ts` enforces `meta.dataTypes` parity alongside `meta.labels`.

**Rationale:** The Fiscal Data API compares `DATE` columns lexicographically as strings, so unpadded dates return 0 rows on `eq` and silently corrupt `gte`/`lte` ranges (`lte:2026-5-28` returns all rows; `gte:2025-7-31` drops all of 2025). Pre-flight static catalog lookup plus post-200 `meta.dataTypes` inspection avoids doubling requests on every generic query.

<div align="center">
  <h1>@cyanheads/treasury-fiscaldata-mcp-server</h1>
  <p><b>Query US Treasury national debt, interest rates, exchange rates, and fiscal datasets via MCP.</b>
  <div>9 Tools · dataframe drop is opt-in</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.5.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/treasury-fiscaldata-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/treasury-fiscaldata-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/treasury-fiscaldata-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/treasury-fiscaldata-mcp-server/releases/latest/download/treasury-fiscaldata-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22treasury-fiscaldata-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Ftreasury-fiscaldata-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://treasury-fiscaldata.caseyjhand.com/mcp](https://treasury-fiscaldata.caseyjhand.com/mcp)

</div>

---

## Overview

Query US Treasury Fiscal Data and Treasury’s daily par yield curves. Pull headline numbers in one call, search the bundled directory, query an endpoint directly or run SQL over staged data.

### Tools

| Tool | Description |
|:-----|:------------|
| `treasury_list_datasets` | Search Treasury’s directory by subject, endpoint or field and retrieve field names, types and publication schedules |
| `treasury_query_dataset` | Query an endpoint by path, fields, filters, sort and page. Optionally stage consecutive pages for SQL |
| `treasury_get_debt` | Fetch national debt (Debt to the Penny) — latest record, specific date, or date-range series with optional DataCanvas spill |
| `treasury_get_interest_rates` | Average interest rates Treasury pays on outstanding securities by type — marketable issues, non-marketable series, and aggregate totals |
| `treasury_get_yield_curve` | Daily nominal or real Treasury par yields by maturity |
| `treasury_get_exchange_rates` | Quarterly reporting rates and amendments, including rates as of a specified effective date |
| `treasury_dataframe_describe` | List DataCanvas dataframes materialized by the treasury_* tools with schema, row count, and TTL |
| `treasury_dataframe_query` | Run a single-statement SELECT against DataCanvas dataframes using standard DuckDB SQL |
| `treasury_dataframe_drop` | Delete a staged dataframe and its provenance (disabled unless `TREASURY_DATAFRAME_DROP_ENABLED=true`) |

## Capability reference

### `treasury_list_datasets` <sub>tool</sub>

- Filter by category (`debt`, `interest_rates`, `exchange_rates`, `revenue_spending`, `savings_bonds`, `securities`, `other`) or keyword search.
- Search words can appear in any order across names, descriptions, paths and fields. The bundled directory requires no network call. Superseded paths point to replacements.
- `limit` defaults to 25 and `offset` starts at 0. Follow `next_offset` while present. Each result gives a path, cadence and `field_count`. Pages with at most ten entries include the field names, labels and types.

---

### `treasury_query_dataset` <sub>tool</sub>

- Supply `endpoint` or its alias `path`, including for unlisted endpoints. A full Treasury Fiscal Data API URL works without a query string or fragment. Pass query options separately.
- Use `{ field, operator, value }` filters with `eq`, `gt`, `gte`, `lt`, `lte` or `in`. A multi-value `eq` becomes `in`. Ordered comparisons take one value. Text matches exactly. Treasury drops a parenthesis that starts or ends an `in` member, so query such a value on its own with `eq`.
- `fields` accepts a list or comma-separated names. A projection returns distinct combinations, and on the Daily and Monthly Treasury Statements Treasury adds up the amounts of the records it merges. Include the identifying columns with any amount. The response includes field labels, `total_count` and `total_pages`. A bad path, field, filter, unselected sort field or page gives `invalid_endpoint`, `invalid_field`, `invalid_filter`, `sort_field_not_selected` or `page_out_of_range`.
- `page_number` starts at 1. `page_size` defaults to 100 and goes up to 10,000. Set `canvas_id` to request staging and `page_count` to fetch up to five consecutive pages into one table. One page returns all rows by default. Multiple pages default to a 20-row preview. With staging, set `preview: 0` to omit inline rows. Use the returned `canvas_id` for SQL. A preview or multiple pages require a usable canvas (`staging_required`). If registration fails, the tool reports `staging_failed` instead of returning an unreachable preview.

---

### `treasury_get_debt` <sub>tool</sub>

- `mode=latest` returns the newest business-day record; `mode=date` accepts a YYYY-MM-DD date and falls back to the most recent prior record within 7 days on weekends, holidays, or unpublished days (with a notice); `mode=series` accepts a date range. Coverage begins 1993-04-01.
- Returns debt totals and a 20-row series preview; compare `retrieved_records` with `total_records`. Dates strictly after today (US Eastern) or with no record in the 7-day window return `no_data_for_date`.
- The public and intragovernmental split first appears on 1997-09-30 and has gaps through 2005-03-30. Series staging starts above 500 rows or on request via `canvas_id`. Paging stops at 50,000 rows.

---

### `treasury_get_interest_rates` <sub>tool</sub>

- Monthly averages on outstanding debt, in percent. `mode=latest` returns the newest matching month. A series previews up to 20 rows.
- `security_type` accepts published descriptions, abbreviations such as `TIPS` and `FRN`, and categories such as `Marketable`. Exact spellings take precedence. An ambiguous name needs clarification.
- Series staging starts above 200 rows or on request via `canvas_id`.

---

### `treasury_get_yield_curve` <sub>tool</sub>

- Get [daily Treasury par yields](https://home.treasury.gov/treasury-daily-interest-rate-xml-feed) from closing market bid prices. `curve` selects nominal (default, since 1990) or real TIPS yields (since 2003). Values are percentages. `"null"` marks an unpublished maturity and `"0.00"` is a reported zero.
- Use `latest`, `date` (up to seven days of lookback) or `series`. The newest 20 days appear inline. A series stages above 500 rows or on request via `canvas_id`.

---

### `treasury_get_exchange_rates` <sub>tool</sub>

- Official reporting rates in foreign currency units per USD. Supply `countries` as a list or comma-separated names. A unique spelling match can resolve differences in case, accents and punctuation.
- With countries, `latest` keeps each country’s newest quarter and latest amendment per currency. Without countries it uses the newest quarter overall. Set `date` for an inclusive effective-date cutoff. Series bounds apply to quarter-end record dates.
- Each row carries `record_date` and `effective_date`; `mixed_record_dates` flags a result spanning quarters. Series previews hold 20 rows; `retrieved_records` discloses progress against `total_records`.
- Series staging starts above 500 rows or on request via `canvas_id`; paging stops at 50,000 rows.
- A known country outside the range gets a coverage notice. `country_not_found` means none of the requested names could be found.

---

### `treasury_dataframe_describe` <sub>tool</sub>

- Omit `name` to list all active tables. Names match without regard to case. A miss lists the available names.
- Returns provenance, created/expiry timestamps, row count, and column schema; `truncated` / `max_rows` disclose a capped source pull.
- Table expiry defaults to 24h after staging, configurable with `CANVAS_TTL_MS`. Queries do not extend it, and a server restart or the shared canvas reaching its maximum lifetime (`CANVAS_ABSOLUTE_CAP_MS`, default 7 days) can remove a table sooner; describe lists only tables still on the canvas. Over unauthenticated HTTP, a full pool can reclaim the least recently used idle canvas after 10 minutes.

---

### `treasury_dataframe_query` <sub>tool</sub>

- Accepts one read-only SELECT; `row_limit` defaults to 1000 (max 10000) and `preview` may not exceed it. System catalogs, external-file functions, and SQL mutations are denied.
- Returns rows and `row_count_capped`; errors distinguish `canvas_unavailable`, `system_catalog_access`, `invalid_sql`, `sql_execution_error`, `query_out_of_memory`, `register_as_clash`, `missing_table`, and `invalid_query_bounds`.
- `register_as` materializes the full result as a new dataframe with a fresh TTL. A name the system-catalog deny would refuse in SQL (`duckdb_tables`, `pg_class`, …) is refused with `system_catalog_access` before anything is staged.

---

### `treasury_dataframe_drop` <sub>tool</sub>

- Pass a name from `treasury_dataframe_describe`, a source tool’s `canvas_id` or a query’s `registered_as`. The lookup ignores ASCII letter case and removes only that table and its provenance.
- Returns `name` and `dropped: true`; an absent or expired table returns `missing_table` with guidance to list active tables.
- Disabled by default. Set `TREASURY_DATAFRAME_DROP_ENABLED=true` and `CANVAS_PROVIDER_TYPE=duckdb` to make it callable; the HTTP landing page shows the disabled tool and enable hint otherwise.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Fiscal Data-specific:

- Treasury returns numbers and dates as strings, with `"null"` for missing values. Staged source columns are VARCHAR. Cast before arithmetic, date functions, numeric comparisons, `ORDER BY`, `MIN` or `MAX`. A `register_as` table keeps the types its SELECT produced. DataCanvas requires `CANVAS_PROVIDER_TYPE=duckdb`.
- Commas separate conditions in the API. Individual filter values containing commas fail as `invalid_filter`. The Fiscal Data convenience tools report `upstream_schema_changed` if a required field disappears.
- With omitted or explicit `latest`, a range selects `series`. A single `date` selects a debt or yield observation, or sets the exchange-rate cutoff. Conflicting dates fail before any request.
- DataCanvas integration: large pulls register as `df_<id>` dataframes queryable via DuckDB SQL, with automatic staging thresholds per tool
- No API key required — the US Treasury Fiscal Data API is free and public

Agent-friendly output:

- Provenance: filter-expression echo (`applied_filters`) and field-label maps (`field_labels`) let agents verify what was sent and read raw field names
- Enrichment notices: empty-result guidance, partial-country mismatches, canvas staging confirmations, and truncated-series warnings all name the next tool call
- Graceful truncation: series and query results carry `truncated` / `retrieved_records` / `row_count_capped` fields instead of silently dropping rows
- Canvas provenance: source tool, original query parameters, row count, and column schema surfaced by `treasury_dataframe_describe`

## Getting started

Connect Claude Code to the public instance:

```sh
claude mcp add --transport http treasury-fiscaldata-mcp-server https://treasury-fiscaldata.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add treasury-fiscaldata-mcp-server -- npx -y @cyanheads/treasury-fiscaldata-mcp-server
```

For other MCP clients:

```json
{
  "mcpServers": {
    "treasury-fiscaldata-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/treasury-fiscaldata-mcp-server"]
    }
  }
}
```

No API key is required. DataCanvas is enabled by default in npm and Docker installs; `CANVAS_PROVIDER_TYPE=none` disables it. The portable Claude Desktop `.mcpb` bundle omits DuckDB native bindings and supports Treasury API queries with DataCanvas disabled. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `CANVAS_PROVIDER_TYPE` | `duckdb` backs dataframe describe/query, and drop when enabled. With `none`, callable canvas tools return `canvas_unavailable`; drop stays off the tool list unless separately enabled. | `duckdb` (`none` in the desktop bundle) |
| `CANVAS_TTL_MS` | Lifetime of each staged DataCanvas dataframe in milliseconds, fixed at staging. Also the shared canvas's idle TTL, so startup fails when it exceeds `CANVAS_ABSOLUTE_CAP_MS` (default 7 days). | `86400000` (24h) |
| `TREASURY_DATAFRAME_DROP_ENABLED` | Register `treasury_dataframe_drop` as callable. Also requires `CANVAS_PROVIDER_TYPE=duckdb`. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_SESSION_MODE` | HTTP session handling: `auto`, `stateful`, or `stateless`. Setting it overrides the server's own declaration; leaving it unset falls through to that declaration, not to the schema default. | `stateless` (declared in `src/index.ts`) |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `notice`, `warning`, `error`). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js/Bun only). A relative path resolves against the server's own package directory. | `<package-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log failed-call arguments and results, redacted by key name. Secrets inside free-form values are not redacted. | `false` |
| `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` | Byte cap for each logged failed-call payload. | `16384` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) spans and metrics. | `false` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base OTLP endpoint for traces and metrics. | Unset |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Explicit OTLP log endpoint; the base endpoint does not enable log export. | Unset |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher to build; the installed server also runs on Node.js v24+.

```sh
git clone https://github.com/cyanheads/treasury-fiscaldata-mcp-server.git
cd treasury-fiscaldata-mcp-server && bun install
cp .env.example .env
```

- **Build and run:**

  ```sh
  bun run rebuild

  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck         # Lint, format, typecheck, security
  bun run test             # Vitest test suite
  bun run lint:mcp         # Validate MCP definitions against spec
  bun run lint:deps        # Detect unused and missing dependencies with Knip
  bun run generate:catalog # Refresh the bundled Treasury directory
  bun run verify:catalog   # Check live paths, fields and publication dates
  ```

  `verify:catalog` makes live Fiscal Data requests and runs separately from `devcheck` and the test suite. Run it after editing `src/services/fiscal-data/datasets.ts` and before a release.

  Builds type-check and emit declarations with TypeScript, then use Bun to bundle server code as Node-compatible ESM in `dist/index.js`. Package dependencies remain external, including the framework and DuckDB native bindings. The installed server runs on Node or Bun; building from source requires Bun. Dependency checks use `knip.jsonc` to cover source, scripts, and tests.

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/treasury-fiscaldata-mcp-server:latest
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/treasury-fiscaldata-mcp-server`. The dependency stage installs only the target architecture’s glibc DuckDB bindings and preserves the release-age and security checks. OpenTelemetry peers are installed at the framework's declared ranges — build with `--build-arg OTEL_ENABLED=false` to omit them.

To build locally, run `docker build -t treasury-fiscaldata-mcp-server .`. For stdio, use `docker run -i --rm -e MCP_TRANSPORT_TYPE=stdio ghcr.io/cyanheads/treasury-fiscaldata-mcp-server:latest` as the MCP client's launch command.

### DataCanvas SQL workflow

Use the hosted endpoint, npm or Docker. Pass `canvas_id` to request staging, then look up the returned table name with `treasury_dataframe_describe`. The input does not name the table. In `treasury_dataframe_query`, use the staged column names. Cast text before arithmetic, date functions, numeric comparisons, `ORDER BY`, `MIN` or `MAX`. For amounts, `TRY_CAST(NULLIF(col, 'null') AS DECIMAL(38, 6))` keeps missing values out of numeric calculations.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools and inits services. |
| `src/config/` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools/definitions/` | Tool definitions (`*.tool.ts`) — 6 data tools + 3 DataCanvas tools, including opt-in drop. |
| `src/mcp-server/tools/markdown-encoding.ts` | Encoders that keep table cells, code spans, and notices intact through a Markdown parse. |
| `src/mcp-server/tools/endpoint-fetcher.ts` | Shared request budget, error mapping and response checks for debt, average interest and exchange rates. |
| `src/services/fiscal-data/` | Treasury Fiscal Data API client, generated catalog, curated descriptions and types. |
| `src/services/yield-curve/` | Treasury’s nominal and real XML feeds. |
| `src/services/canvas-bridge/` | Adapter over the framework DataCanvas: one shared canvas per tenant, `df_<id>` minting, fixed per-table expiry, `register_as` catalog-name refusal. |
| `tests/` | Unit and integration tests mirroring `src/`. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) and [`AGENTS.md`](./AGENTS.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Cast staged text before numeric operations, sorting and extrema. Preserve missing values.
- Register new tools via the arrays in `src/index.ts`

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.

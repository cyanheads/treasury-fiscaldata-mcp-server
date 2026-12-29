# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.6.0](changelog/0.6.x/0.6.0.md) — 2026-12-29 · ⚠️ Breaking

Adds treasury_get_yield_curve for daily par yields, searches all 186 Fiscal Data endpoints, stages up to five pages as one table, and honors dates, lists and name spellings that earlier versions ignored. Breaking: conflicting debt dates and endpoints carrying a query string are refused.

## [0.5.1](changelog/0.5.x/0.5.1.md) — 2026-12-23

Classify numeric 503 filter mismatches immediately, validate and normalize YYYY-MM-DD dates across query tools, fall back within 7 days on non-business debt dates, declare DuckDB refusal reasons in treasury_dataframe_query, and adopt mcp-ts-core ^0.13.27 with opt-in usage reporting.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-11-16 · ⚠️ Breaking

Rejected queries report the reason the API implies instead of a missing endpoint, table cells read back exactly as structuredContent, concurrent stagings share one canvas, and DuckDB metadata-view names are refused in dataframe SQL and as register_as targets (breaking).

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-10-28

Treasury fiscal-analysis guidance served over MCP and shipped in installable packages, with mcp-ts-core 0.13.18 and DuckDB 2.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-10-25 · ⚠️ Breaking

Default-on DataCanvas for npm and Docker, portable desktop packaging, and framework validation updates.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-03

Opt-in cleanup for staged Treasury dataframes, with normalized environment settings and refreshed runtime and build dependencies.

## [0.1.11](changelog/0.1.x/0.1.11.md) — 2026-09-20 · 🛡️ Security

mcp-ts-core moves to ^0.13.6 — the skill tree relocates to framework-skills/, the server declares a stateless session mode explicitly, and the one CodeQL workflow ships. treasury_dataframe_query's Markdown formatter now escapes backslashes ahead of pipes, closing a CodeQL incomplete-sanitization finding.

## [0.1.10](changelog/0.1.x/0.1.10.md) — 2026-08-25

@cyanheads/mcp-ts-core ^0.12.3 brings the MCP SDK v2 migration: HTTP serves protocol revision 2026-07-28 alongside the 2025 era, advertised schemas are JSON Schema 2020-12 with strict tool inputs and a declared error envelope, and treasury_query_dataset's filter objects are strict too

## [0.1.9](changelog/0.1.x/0.1.9.md) — 2026-08-13

treasury_get_interest_rates skips its empty-result span probes when a series carries no date range, since the main fetch already ran that exact query; scripts/verify-catalog.ts imports BASE_URL from fiscal-data-service.ts instead of duplicating it

## [0.1.8](changelog/0.1.x/0.1.8.md) — 2026-08-13

treasury_get_interest_rates' security_type accepts any live security_desc rather than a closed enum of 8; all 17 treasury_list_datasets endpoints and their field lists resolve against the live API, checked by a new verify:catalog gate

## [0.1.7](changelog/0.1.x/0.1.7.md) — 2026-08-13

treasury_get_exchange_rates collapses mode=latest on the currency and pages its full series; inline series arrays, row_limit-capped queries, and unavailable staging now disclose themselves; empty filter values are rejected at the schema

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-08-12

treasury_get_debt pages the full debt series and discloses its inline preview, rerouted errors carry their declared recovery hints, and 4xx responses stop burning the retry budget — on mcp-ts-core ^0.11.5 and TypeScript 7

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-06-20

Adopt mcp-ts-core ^0.10.9 — check-dependency-specifiers + plugin-manifest packaging gates, ctx.content collector, fresh-scaffold devcheck guards; @duckdb/node-api and @types/node bumps

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-06-12

Adopt mcp-ts-core ^0.10.6 — total-count disclosure, slimmer SQL gate, Docker healthcheck, display-identity fields

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-06-04

Correct catalog endpoint count — 17 curated endpoints, not 80+

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-06-02

Public hosted endpoint — https://treasury-fiscaldata.caseyjhand.com/mcp

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-06-01 · 🛡️ Security

Initial public release — 7 Treasury Fiscal Data tools with DataCanvas SQL, security hardening of SQL gate, Dockerfile duckdb native binary fix, and metadata/plugin polish

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-05-31

Initial scaffold from @cyanheads/mcp-ts-core

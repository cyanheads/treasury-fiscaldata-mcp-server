/**
 * @fileoverview Generic parameterized query against any Treasury Fiscal Data
 * endpoint. Translates structured inputs into the API's fields/filter/sort/
 * pagination grammar and optionally registers results on DataCanvas.
 * @module mcp-server/tools/definitions/query-dataset
 */

import { type Context, type TypedFail, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { codeLiteral, markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { nameList } from '@/mcp-server/tools/name-list.js';
import { getCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import { queryFields } from '@/services/fiscal-data/datasets.js';
import {
  invalidDateMessage,
  invalidDateRecovery,
  normalizeFiscalDate,
} from '@/services/fiscal-data/date-input.js';
import {
  BASE_URL,
  type FiscalDataService,
  getFiscalDataService,
} from '@/services/fiscal-data/fiscal-data-service.js';
import { replacementNotice } from '@/services/fiscal-data/superseded-endpoints.js';
import type { FilterCondition, FiscalDataEnvelope } from '@/services/fiscal-data/types.js';

export const queryDatasetTool = tool('treasury_query_dataset', {
  title: 'Query Treasury Fiscal Data Dataset',
  description:
    'Query any Treasury Fiscal Data endpoint by path, field list, filters, sort, and page. Call treasury_list_datasets first to get the correct endpoint path and exact field names; a field name the endpoint lacks fails with an error listing every field it has. Filter syntax: each condition is { field, operator, value } where operator is eq/gt/gte/lt/lte/in (e.g., record_date:gte:2024-01-01). Multiple conditions are ANDed together. All response values are strings per the API contract, including numbers and dates; "null" (string) means no value. Supply canvas_id to stage one page or up to five consecutive pages (page_count) with an optional inline preview as a DataCanvas table — read its column schema with treasury_dataframe_describe, then run SQL over it with treasury_dataframe_query (requires CANVAS_PROVIDER_TYPE=duckdb on the server).',
  annotations: { readOnlyHint: true, idempotentHint: true },

  enrichment: {
    truncated: z
      .boolean()
      .optional()
      .describe('True when data shows fewer rows than the staged table.'),
    shown: z.number().optional().describe('Rows shown inline when the preview is truncated.'),
    cap: z.number().optional().describe('Inline preview limit when truncated.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when results are empty, the endpoint is superseded or absent from the catalog, or staging was requested.',
      ),
    totalCount: z
      .number()
      .optional()
      .describe(
        'Total rows matching the query across all pages — discloses that this page is a subset.',
      ),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },

  errors: [
    {
      reason: 'staging_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A multi-page request or preview lacks a nonempty canvas_id or an enabled canvas.',
      recovery: 'Set canvas_id with DuckDB enabled or omit page_count and preview.',
    },
    {
      reason: 'staging_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A requested preview or multi-page table could not be registered.',
      recovery: 'Retry staging or omit page_count and preview to retrieve each page inline.',
    },
    {
      reason: 'invalid_endpoint',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'The input contains a query, fragment or foreign URL, or the endpoint path does not exist — the API answers 404 to the request, and again to a bare request for the same path when the query carried fields, filters, sort, or a later page',
      recovery: 'Call treasury_list_datasets to find the correct endpoint path.',
    },
    {
      reason: 'invalid_field',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A name in fields, a filter, or sort does not exist on this endpoint; the message names each unknown name and lists every field the endpoint has',
      recovery:
        'Replace each unknown name with one of the field names this error lists for the endpoint.',
    },
    {
      reason: 'sort_field_not_selected',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'fields is set and leaves out a sort field — the API returns only the selected fields and sorts only by those, so it rejects the query',
      recovery: 'Add each sort field to fields, or omit fields.',
    },
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A comparison other than eq or in received multiple values, a list holds a value that starts with "(" or ends with ")", a filter value contains a comma, which the API reads as the start of another condition, so the call is refused before any request; a DATE filter value is not a valid YYYY-MM-DD calendar date; a numeric filter value does not match its column type on a 503 response; or the API rejected a page-1 query with a filter or sort whose every field name exists on the endpoint and whose sort fields are all selected, so the filter or sort expression itself was refused',
      recovery:
        'Remove any comma from filter values: the API reads one as the start of another condition (write 1000, not 1,000). If none has one, resend without sort, then with one filter at a time, to find the expression the API refuses.',
    },
    {
      reason: 'page_out_of_range',
      thrownBy: 'service',
      code: JsonRpcErrorCode.ValidationError,
      when: 'page_number is past the last page of the matched set — the API rejects the query although every field name in it exists',
      recovery:
        'Request a page_number within total_pages, which this tool returns on every successful response.',
    },
  ],

  inputAliases: { path: 'endpoint' },
  input: z.object({
    endpoint: z
      .string()
      .describe(
        'Endpoint path returned by treasury_list_datasets (e.g., "/v2/accounting/od/debt_to_penny"). The leading slash is optional. A full Fiscal Data API URL without query or fragment also works.',
      ),
    fields: nameList
      .optional()
      .describe(
        'Fields to return. Omit to return all fields. Specify field names exactly as listed by treasury_list_datasets; an unknown name fails with an error listing every field the endpoint has. A selection returns the distinct combinations of its fields, so total_count and total_pages count those combinations rather than the records behind them. On the Daily and Monthly Treasury Statements, Treasury also adds up the amounts of the records it merges, so select the columns that identify a record (classification_id on MTS tables) with any amount.',
      ),
    filters: z
      .array(
        z
          .object({
            field: z.string().describe('Field name to filter on.'),
            operator: z
              .enum(['eq', 'gt', 'gte', 'lt', 'lte', 'in'])
              .describe('Comparison operator. "in" matches any value in the provided list.'),
            /**
             * Emptiness is caught here rather than upstream. An empty value
             * serializes to a trailing-colon expression (`record_date:eq:`) the
             * API rejects as a malformed filter, and `invalid_filter`'s hint
             * sends the caller after the operator, a token that was never
             * wrong; an empty list serializes to
             * `field:in:()` and an empty member to `field:in:(Japan,)`, both of
             * which the API accepts and then does not apply as written.
             */
            value: z
              .union([
                z
                  .string()
                  .min(1, 'Filter value cannot be empty — supply the value to compare against.')
                  .describe('Single filter value. Dates use YYYY-MM-DD format.'),
                z
                  .array(
                    z
                      .string()
                      .min(
                        1,
                        'Filter value list cannot contain an empty entry — remove it or supply its value.',
                      ),
                  )
                  .min(1, 'Filter value list cannot be empty — supply at least one value.')
                  .describe('List of values for "in" operator.'),
              ])
              .describe(
                'Text values must match exactly, including case and punctuation. For multiple values use in or eq (converted to in). Query a value that starts with "(" or ends with ")" on its own with eq. Other comparisons require one value. Dates use YYYY-MM-DD format. A value cannot contain a comma: the API reads one as the start of another condition.',
              ),
          })
          /**
           * Strict for the same reason the root is: a key this object does not
           * declare is a filter the caller believes they set, and stripping it
           * hands back rows the filter never narrowed. Root-level strictness
           * does not reach a nested object, so it is marked here.
           */
          .strict()
          .describe('One filter condition.'),
      )
      .optional()
      .describe(
        'Filter conditions (ANDed together). Multiple filters on different fields are combined in one filter= parameter.',
      ),
    sort: z
      .string()
      .optional()
      .describe(
        'Sort expression: field name optionally prefixed with "-" for descending (e.g., "-record_date" for newest-first). When fields is set, include each sort field in it — the API sorts only by fields it returns.',
      ),
    page_size: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(100)
      .describe(
        'Rows per page. Default 100. Raise to 10000 to minimize round trips for small datasets. For larger pulls set canvas_id and page_count, then query the staged rows with treasury_dataframe_query.',
      ),
    page_count: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Consecutive pages starting at page_number. Defaults to 1. Above 1 requires canvas_id. Values above 5 are clamped to 5 with a notice.',
      ),
    preview: z
      .number()
      .int()
      .min(0)
      .max(10000)
      .optional()
      .describe(
        'First rows to show inline when staging with canvas_id. Defaults to the entire page for one page or 20 rows for multiple pages. Zero stages without inline rows.',
      ),
    page_number: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe(
        'Page to fetch (1-indexed). Check total_pages in the response to know if more pages exist.',
      ),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Set any non-empty value to stage the requested pages as a DataCanvas table for SQL analysis — the value only requests staging; the server picks the table name. The assigned name (df_XXXXX_XXXXX) comes back in the output canvas_id; pass it to treasury_dataframe_describe, then treasury_dataframe_query. Omit to receive results inline only. Requires CANVAS_PROVIDER_TYPE=duckdb on the server.',
      ),
  }),

  output: z.object({
    endpoint: z.string().describe('Endpoint that was queried.'),
    data: z
      .array(z.record(z.string(), z.string()))
      .describe(
        'Rows returned inline, possibly a preview of the staged table. All values are strings per API contract — including numeric and date fields. Convert in the calling context. Null values appear as the string "null".',
      ),
    total_count: z
      .number()
      .describe(
        'Total rows matching the query (across all pages). With fields set, each row is a distinct combination of those fields, so this counts combinations, not records.',
      ),
    total_pages: z.number().describe('Total pages at the current page_size.'),
    page_number: z.number().describe('Starting page (1-indexed).'),
    page_size: z.number().describe('Rows per page.'),
    field_labels: z
      .record(z.string(), z.string())
      .describe('Human-readable label for each returned field.'),
    applied_filters: z
      .string()
      .optional()
      .describe('Filter expression sent to the API, for verification.'),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'DuckDB table name (df_XXXXX_XXXXX) holding the retrieved pages. Pass it to treasury_dataframe_describe for the column schema, then use it as the FROM target in treasury_dataframe_query SQL. Absent when nothing was staged.',
      ),
    canvas_expires_at: z.string().optional().describe('ISO 8601 expiry for the canvas dataframe.'),
  }),

  async handler(input, ctx) {
    const svc = getFiscalDataService();

    /**
     * Whitespace around a name and a missing leading slash have one reading
     * each, and neither survives the request as sent: the API strips no
     * whitespace from a name, and a path without its slash runs into the base
     * URL. Unpadded `YYYY-M-D` values on `DATE` fields are normalized to
     * `YYYY-MM-DD` below; non-date filter values pass through as sent.
     * Everything downstream — the catalog check, the request, `applied_filters`,
     * and the staged provenance — reads the normalized values.
     */
    const budgetStart = Date.now();
    const endpoint = normalizeEndpoint(ctx, input.endpoint.trim());
    const pageCount = Math.min(input.page_count ?? 1, 5);
    const needsTable = pageCount > 1 || input.preview !== undefined;
    const bridge = input.canvas_id ? getCanvasBridge() : undefined;
    if (needsTable && (!input.canvas_id?.trim() || !bridge))
      throw ctx.fail(
        'staging_required',
        'Multi-page queries and previews require canvas_id and an enabled DataCanvas.',
      );
    const fields = input.fields?.map((name) => name.trim());
    let filters = input.filters?.map(({ field, operator, value }): FilterCondition => {
      field = field.trim();
      if (Array.isArray(value)) {
        if (value.length === 1 && value[0] !== undefined) value = value[0];
        else if (operator === 'eq') operator = 'in';
        else if (operator !== 'in')
          throw ctx.fail('invalid_filter', `Filter ${field} with ${operator} requires one value.`, {
            field,
            operator,
            recovery: {
              hint: 'Pass a single comparison value or use in for a list of alternatives.',
            },
          });
      }
      if (operator === 'in') {
        const lossy = (Array.isArray(value) ? value : [value]).find(hasEdgeParenthesis);
        if (lossy !== undefined && Array.isArray(value))
          throw ctx.fail(
            'invalid_filter',
            `The API cannot match ${JSON.stringify(lossy)} inside a list for ${field}: it drops a parenthesis that starts or ends a list member.`,
            {
              field,
              operator,
              value: lossy,
              recovery: {
                hint: 'Send a separate eq query for each value that starts with "(" or ends with ")".',
              },
            },
          );
        if (lossy !== undefined) operator = 'eq';
      }
      return { field, operator, value };
    });
    const sort = input.sort
      ?.split(',')
      .map((term) => term.trim())
      .join(',');

    /**
     * One flush at the end — `ctx.enrich.notice` is last-wins, so an earlier
     * call would be erased by a later one. Three sources can fire on the same
     * request: an off-catalog endpoint, a staged canvas table, and an empty
     * match.
     */
    const noticeSegments: string[] = [];
    if (input.page_count && input.page_count > pageCount)
      noticeSegments.push(`Clamped page_count from ${input.page_count} to ${pageCount}.`);

    // Soft catalog check — warn but don't block if endpoint isn't in the catalog
    const catalogFields = queryFields(endpoint);
    const replacement = replacementNotice(endpoint);
    if (replacement) noticeSegments.push(replacement);
    else if (!catalogFields) {
      noticeSegments.push(
        `Endpoint "${endpoint}" was not found in the local catalog. The request was sent to the API anyway; treasury_list_datasets will not list this endpoint's field names.`,
      );
    }

    /**
     * Pre-flight `DATE` normalization and validation for catalogued `DATE`
     * fields (zero extra upstream requests). Skip when any filter carries a
     * comma so `fetchPage`'s pre-flight comma refusal still fires first with
     * its exact message and recovery.
     */
    const catalogFieldNames = new Set(catalogFields?.map((f) => f.name) ?? []);
    const catalogDateFields = new Set(
      catalogFields?.filter((f) => f.type === 'DATE').map((f) => f.name) ?? [],
    );
    if (filters?.length && catalogDateFields.size > 0 && !hasCommaInFilterValues(filters)) {
      filters = validateAndNormalizeDateFilters(ctx, endpoint, filters, catalogDateFields).filters;
    }

    const fetchOpts: Parameters<typeof svc.fetchPage>[2] = {
      pageSize: input.page_size,
      pageNumber: input.page_number,
    };
    if (fields?.length) fetchOpts.fields = fields;
    if (filters?.length) fetchOpts.filters = filters;
    if (sort) fetchOpts.sort = sort;

    let envelope: FiscalDataEnvelope;
    const initialFilters = filters;
    if (
      initialFilters?.some((f) => !catalogFieldNames.has(f.field) && filterMayNeedDateHandling(f))
    ) {
      fetchOpts.inspectTypes = (types) => {
        const dates = new Set(
          initialFilters.filter((f) => types[f.field] === 'DATE').map((f) => f.field),
        );
        const checked = validateAndNormalizeDateFilters(ctx, endpoint, initialFilters, dates);
        if (checked.changed) throw new CorrectedDates(checked.filters);
      };
    }
    try {
      envelope = await fetchPageWithReroute(ctx, svc, endpoint, fetchOpts);
    } catch (error) {
      if (!(error instanceof CorrectedDates)) throw error;
      filters = error.filters;
      fetchOpts.filters = filters;
      delete fetchOpts.inspectTypes;
      envelope = await fetchPageWithReroute(ctx, svc, endpoint, { ...fetchOpts, budgetStart });
    }
    delete fetchOpts.inspectTypes;

    /**
     * Fallback for off-catalog endpoints or unlisted fields on curated-subset
     * catalog endpoints: inspect `envelope.meta.dataTypes` on the 200 answer.
     * When `fields` is set, Fiscal Data restricts `meta.dataTypes` to selected
     * columns only — if a non-catalogued filter field is absent from it and
     * carries a value that is not already a valid normalized `YYYY-MM-DD` (or
     * `eq:null`), one bare `?page[size]=1` probe reads the full `meta.dataTypes`
     * map on the same 50 s budget. Invalid `DATE` values fail immediately;
     * valid unpadded dates re-fetch once with normalized `YYYY-MM-DD` values.
     */
    let dataTypes = envelope.meta?.dataTypes;
    if (filters?.length) {
      if (fields?.length) {
        const needsTypeProbe = filters.some(
          (f) =>
            !catalogFieldNames.has(f.field) &&
            (!dataTypes || !Object.hasOwn(dataTypes, f.field)) &&
            filterMayNeedDateHandling(f),
        );
        if (needsTypeProbe) {
          try {
            const probe = await svc.fetchPage(ctx, endpoint, { pageSize: 1, budgetStart });
            if (probe.meta?.dataTypes) {
              dataTypes = { ...dataTypes, ...probe.meta.dataTypes };
            }
          } catch (err) {
            if (ctx.signal.aborted || (err instanceof Error && err.name === 'AbortError'))
              throw err;
            noticeSegments.push(
              'Could not verify the omitted filter column types. Check date formatting before relying on this result.',
            );
          }
        }
      }
      if (dataTypes) {
        const runtimeDateFields = new Set<string>();
        for (const f of filters) {
          if (
            !catalogDateFields.has(f.field) &&
            Object.hasOwn(dataTypes, f.field) &&
            dataTypes[f.field] === 'DATE'
          ) {
            runtimeDateFields.add(f.field);
          }
        }
        if (runtimeDateFields.size > 0) {
          const checked = validateAndNormalizeDateFilters(
            ctx,
            endpoint,
            filters,
            runtimeDateFields,
          );
          if (checked.changed) {
            filters = checked.filters;
            fetchOpts.filters = filters;
            envelope = await fetchPageWithReroute(ctx, svc, endpoint, {
              ...fetchOpts,
              budgetStart,
            });
          }
        }
      }
    }

    const appliedFilters = filters?.length ? svc.buildFilterParam(filters) : undefined;

    const totalCount = envelope.meta['total-count'];
    const totalPages = envelope.meta['total-pages'];
    const fieldLabels = envelope.meta.labels ?? {};
    const rows = envelope.data;
    const lastPage = Math.min(input.page_number + pageCount - 1, totalPages);
    if (pageCount > 1 && totalCount > 0) {
      for (let n = input.page_number; n <= lastPage; n++) {
        const page =
          n === input.page_number
            ? envelope
            : await fetchPageWithReroute(ctx, svc, endpoint, {
                ...fetchOpts,
                budgetStart,
                pageNumber: n,
              });
        const expected = Math.min(input.page_size, totalCount - (n - 1) * input.page_size);
        if (
          page.meta['total-count'] !== totalCount ||
          page.meta['total-pages'] !== totalPages ||
          page.data.length !== expected
        ) {
          throw serviceUnavailable(
            `Page ${n} is incomplete or the result set changed. Retry the full page range.`,
            { retryable: true },
          );
        }
        if (n !== input.page_number) rows.push(...page.data);
      }
    }
    const cap = input.preview ?? (pageCount > 1 ? 20 : rows.length);
    const data = cap < rows.length ? rows.slice(0, cap) : rows;

    ctx.log.info('Dataset queried', {
      endpoint,
      totalCount,
      rows: envelope.data.length,
    });

    // Disclose the full match count so the agent knows this page is a subset.
    ctx.enrich.total(totalCount);

    // Canvas registration when canvas_id is provided
    let canvasId: string | undefined;
    let canvasExpiresAt: string | undefined;

    if (input.canvas_id) {
      ctx.signal.throwIfAborted();
      const registered =
        bridge && rows.length > 0
          ? await bridge.registerDataframe(ctx, {
              rows,
              sourceTool: 'treasury_query_dataset',
              queryParams: {
                endpoint,
                fields,
                filters,
                sort,
                page_size: input.page_size,
                page_number: input.page_number,
                ...(pageCount > 1 && { page_count: lastPage - input.page_number + 1 }),
              },
            })
          : undefined;
      if (registered) {
        canvasId = registered.tableName;
        canvasExpiresAt = registered.expiresAt;
        noticeSegments.push(
          `Staged ${pageCount > 1 ? `pages ${input.page_number}–${lastPage} with` : "this page's"} ${rows.length} rows as table "${canvasId}". Read its column schema with treasury_dataframe_describe, then query it with treasury_dataframe_query — every column is VARCHAR, so CAST to DECIMAL or DATE for arithmetic, numeric comparisons, ORDER BY, MIN and MAX.`,
        );
        if (lastPage < totalPages)
          noticeSegments.push(`Continue with page_number: ${lastPage + 1}.`);
        if (data.length < rows.length)
          noticeSegments.push(`Showing ${data.length} of ${rows.length} staged rows inline.`);
      } else if (needsTable && rows.length) {
        throw ctx.fail('staging_failed', 'Could not stage all retrieved rows.', {
          retryable: true,
        });
      } else if (rows.length > 0) {
        noticeSegments.push(
          'Staging was requested but no table was created — DataCanvas requires CANVAS_PROVIDER_TYPE=duckdb on the server. The rows returned are the whole page.',
        );
      }
    }

    /**
     * An unknown field name never reaches here — the API rejects it and the
     * service reports `invalid_field` — so an empty match is about values.
     */
    if (totalCount === 0) {
      noticeSegments.push(
        `No rows matched the query on endpoint "${endpoint}". If filtering, check the values: dates use YYYY-MM-DD, an eq date matches only a day the dataset has a record for (gte/lte cover a range), and text values must match exactly.`,
      );
      const textFields = new Set<string>();
      for (const { field, operator } of filters ?? []) {
        if (operator !== 'eq' && operator !== 'in') continue;
        const type =
          dataTypes && Object.hasOwn(dataTypes, field)
            ? dataTypes[field]
            : catalogFields?.find((column) => column.name === field)?.type;
        if (type === 'STRING') textFields.add(field);
      }
      for (const field of textFields) {
        noticeSegments.push(
          `List published values with treasury_query_dataset on the same endpoint, fields: ${JSON.stringify([field])} and no filters or sort.`,
        );
      }
    }

    if (data.length < rows.length)
      ctx.enrich.truncated({ shown: data.length, cap, guidance: noticeSegments.join(' ') });
    else if (noticeSegments.length > 0) ctx.enrich.notice(noticeSegments.join(' '));

    return {
      endpoint,
      data,
      total_count: totalCount,
      total_pages: totalPages,
      page_number: input.page_number,
      page_size: input.page_size,
      field_labels: fieldLabels,
      ...(appliedFilters !== undefined && { applied_filters: appliedFilters }),
      ...(canvasId !== undefined && { canvas_id: canvasId }),
      ...(canvasExpiresAt !== undefined && { canvas_expires_at: canvasExpiresAt }),
    };
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(`**Endpoint:** ${codeLiteral(result.endpoint)}`);
    lines.push(
      `**Rows:** ${result.data.length} of ${result.total_count} total (page ${result.page_number}/${result.total_pages}, page_size ${result.page_size})`,
    );
    if (result.applied_filters) {
      lines.push(`**Filter:** ${codeLiteral(result.applied_filters)}`);
    }
    if (result.canvas_id) {
      lines.push(
        `**Canvas:** \`${result.canvas_id}\` (expires ${result.canvas_expires_at ?? 'unknown'})`,
      );
    }
    if (result.data.length === 0 && !result.canvas_id) lines.push('\n_No rows returned._');
    /**
     * The header names each field — what a caller passes back in `fields`,
     * `filters`, and `sort`, and what keys every row in `structuredContent` —
     * beside the label upstream gives it. An empty page still carries
     * `field_labels`, so its fields are listed as a header with no rows.
     */
    const cols = Object.keys(result.data[0] ?? result.field_labels);
    if (cols.length === 0) return [{ type: 'text', text: lines.join('\n') }];
    const header = cols.map((field) => {
      const label = result.field_labels[field];
      return label && label !== field
        ? `${markdownValue(label)} (${markdownValue(field)})`
        : markdownValue(field);
    });
    lines.push('');
    lines.push(`| ${header.join(' | ')} |`);
    lines.push(`| ${cols.map(() => '---').join(' | ')} |`);
    for (const row of result.data) {
      // The upstream's "null" sentinel renders as itself, as structuredContent carries it.
      const cells = cols.map((c) => markdownValue(row[c] ?? ''));
      lines.push(`| ${cells.join(' | ')} |`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

/** Leave the rejected request's retry loop before resending a corrected selection. */
class CorrectedDates extends McpError {
  readonly filters: FilterCondition[];
  constructor(filters: FilterCondition[]) {
    super(JsonRpcErrorCode.ValidationError, 'Unpadded dates in rejected query', {
      retryable: false,
    });
    this.filters = filters;
  }
}

/** The path as the catalog spells it. Only a path that stays under the API root is sent. */
function normalizeEndpoint(ctx: QueryDatasetCtx, raw: string): string {
  if (/[?#]/.test(raw)) {
    throw ctx.fail(
      'invalid_endpoint',
      'Expected a Fiscal Data endpoint path without a query or fragment.',
      {
        recovery: {
          hint: 'Pass fields, filters, sort, page_size and page_number through their own inputs.',
        },
      },
    );
  }
  const path = raw.startsWith(`${BASE_URL}/`) ? raw.slice(BASE_URL.length) : raw;
  const endpoint = `/${path.split('/').filter(Boolean).join('/')}`;
  if (
    endpoint === '/' ||
    endpoint.includes(':') ||
    !new URL(BASE_URL + endpoint).href.startsWith(`${BASE_URL}/`)
  ) {
    throw ctx.fail(
      'invalid_endpoint',
      `Expected a Fiscal Data endpoint path such as /v2/accounting/od/debt_to_penny, or that path under ${BASE_URL}.`,
      ctx.recoveryFor('invalid_endpoint'),
    );
  }
  return endpoint;
}

/** Treasury strips a leading "(" and a trailing ")" from each in-list member. Interior ones match. */
function hasEdgeParenthesis(value: string): boolean {
  const member = value.trim();
  return member.startsWith('(') || member.endsWith(')');
}

type QueryDatasetReason =
  | 'invalid_endpoint'
  | 'invalid_field'
  | 'invalid_filter'
  | 'page_out_of_range'
  | 'sort_field_not_selected';

type QueryDatasetCtx = Context & {
  fail: TypedFail<QueryDatasetReason>;
  recoveryFor: (reason: QueryDatasetReason) => { recovery: { hint: string } };
};

/** Whether any filter value contains a comma (caught pre-flight by `FiscalDataService.fetchPage`). */
function hasCommaInFilterValues(filters: readonly FilterCondition[]): boolean {
  return filters.some((f) =>
    (Array.isArray(f.value) ? f.value : [f.value]).some((v) => v.includes(',')),
  );
}

/**
 * Whether `filter` carries at least one value that would either normalize or
 * fail if its column turns out to be `DATE`. Already-canonical `YYYY-MM-DD`
 * values and scalar `eq:null` need no type probe when `fields` omits the column.
 */
function filterMayNeedDateHandling(filter: FilterCondition): boolean {
  if (filter.operator === 'eq' && filter.value === 'null') return false;
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  return values.some((raw) => {
    const parsed = normalizeFiscalDate(raw);
    return !parsed.ok || parsed.normalized;
  });
}

/**
 * Validate and normalize every filter targeting a `DATE` field in `dateFields`.
 * Preserves literal `"null"` for scalar `operator === 'eq'` and rejects
 * malformed, partial, or impossible calendar dates as `invalid_filter`.
 */
function validateAndNormalizeDateFilters(
  ctx: QueryDatasetCtx,
  endpoint: string,
  filters: readonly FilterCondition[],
  dateFields: ReadonlySet<string>,
): { changed: boolean; filters: FilterCondition[] } {
  let changed = false;
  const parseOrFail = (field: string, raw: string) => {
    const parsed = normalizeFiscalDate(raw);
    if (!parsed.ok) {
      throw ctx.fail('invalid_filter', invalidDateMessage(field, raw), {
        endpoint,
        field,
        value: raw,
        expectedType: 'DATE',
        recovery: { hint: invalidDateRecovery(field) },
      });
    }
    if (parsed.normalized) changed = true;
    return parsed.value;
  };

  const normalized: FilterCondition[] = filters.map((f) => {
    if (!dateFields.has(f.field)) return f;
    if (f.operator === 'eq' && f.value === 'null') return f;
    const value = Array.isArray(f.value)
      ? f.value.map((raw) => parseOrFail(f.field, raw))
      : parseOrFail(f.field, f.value);
    return { ...f, value };
  });

  return { changed, filters: normalized };
}

/**
 * Fetch one page and re-route service-layer classification errors through
 * `ctx.fail` so `data.reason` and the JSON-RPC error code match the declared
 * tool contract.
 */
async function fetchPageWithReroute(
  ctx: QueryDatasetCtx,
  svc: FiscalDataService,
  endpoint: string,
  fetchOpts: Parameters<FiscalDataService['fetchPage']>[2],
): Promise<FiscalDataEnvelope> {
  try {
    return await svc.fetchPage(ctx, endpoint, fetchOpts);
  } catch (err) {
    if (!(err instanceof McpError)) throw err;
    const reason = err.data?.reason;
    const data = { endpoint };
    const cause = { cause: err };
    switch (reason) {
      case 'invalid_endpoint': {
        const hint = replacementNotice(endpoint);
        throw ctx.fail(
          'invalid_endpoint',
          err.message,
          { ...data, ...(hint ? { recovery: { hint } } : ctx.recoveryFor('invalid_endpoint')) },
          cause,
        );
      }
      case 'invalid_field':
        /**
         * The service's hint wins here: the API's legacy 400 names the
         * unknown field but lists none, so the contract's "names this error
         * lists" would point at nothing, and that route's hint says where the
         * names are. The probe route's hint is the contract's own.
         */
        throw ctx.fail(
          'invalid_field',
          err.message,
          {
            ...data,
            ...(err.data?.recovery
              ? { recovery: err.data.recovery }
              : ctx.recoveryFor('invalid_field')),
          },
          cause,
        );
      case 'invalid_filter': {
        /**
         * Numeric type mismatches classified on 503 carry `expectedType` and a
         * type-specific recovery hint the static contract cannot express, so
         * their service hint wins; comma refusals and generic 404 filter
         * refusals keep the contract's hint.
         */
        const field = typeof err.data?.field === 'string' ? err.data.field : undefined;
        const value = typeof err.data?.value === 'string' ? err.data.value : undefined;
        const expectedType =
          typeof err.data?.expectedType === 'string' ? err.data.expectedType : undefined;
        throw ctx.fail(
          'invalid_filter',
          err.message,
          {
            ...data,
            ...(field !== undefined && { field }),
            ...(value !== undefined && { value }),
            ...(expectedType !== undefined && { expectedType }),
            ...(expectedType !== undefined && err.data?.recovery
              ? { recovery: err.data.recovery }
              : ctx.recoveryFor('invalid_filter')),
          },
          cause,
        );
      }
      case 'page_out_of_range':
      case 'sort_field_not_selected':
        throw ctx.fail(reason, err.message, { ...data, ...ctx.recoveryFor(reason) }, cause);
    }
    throw err;
  }
}

/**
 * @fileoverview Run a SELECT query against DataCanvas dataframes registered by
 * Treasury Fiscal Data tools. Standard DuckDB SQL with joins, aggregates,
 * window functions, and CTEs. System catalogs are denied at the bridge layer.
 * @module mcp-server/tools/definitions/dataframe-query
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { DUCKDB_ERROR_REASONS, SQL_GATE_REASONS } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { markdownValue } from '@/mcp-server/tools/markdown-encoding.js';
import { getCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';

/**
 * Every framework reason mapped onto this tool's `invalid_sql` contract entry:
 * the read-only SQL gate's reasons (minus `system_catalog_access`, handled
 * separately) plus the two DuckDB engine refusals that are malformed or
 * read-only SQL (`sql_read_only`, `sql_parse_error`). Listed explicitly rather
 * than spreading `Object.values(DUCKDB_ERROR_REASONS)` so `sql_execution_error`,
 * unreachable `view_unreadable`, and `DatabaseError` `export_out_of_memory`
 * never collapse into `invalid_sql`.
 */
const INVALID_SQL_REASONS: ReadonlySet<string> = new Set([
  ...Object.values(SQL_GATE_REASONS),
  DUCKDB_ERROR_REASONS.sqlReadOnly,
  DUCKDB_ERROR_REASONS.sqlParseError,
]);

/** A result value as cell text: an object or array as its JSON, null as an empty cell. */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export const dataframeQueryTool = tool('treasury_dataframe_query', {
  title: 'Query Treasury Dataframes',
  description:
    'Run a single-statement SELECT against DataCanvas dataframes registered by treasury_query_dataset, treasury_get_debt, treasury_get_interest_rates, treasury_get_exchange_rates and treasury_get_yield_curve. Read-only: writes, DDL, DROP, COPY, PRAGMA, ATTACH, and external-file table functions are rejected. System catalogs (information_schema, pg_catalog, sqlite_master, duckdb_*) are denied at the bridge layer. Tables staged from Treasury API rows hold every column as VARCHAR — CAST to DECIMAL or DATE before arithmetic, numeric or date comparisons, ORDER BY, MIN and MAX. A register_as table keeps the column types its SELECT produced. Use treasury_dataframe_describe to list available table names and column schemas before querying.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when the query returned no rows, or when results were capped by preview or row_limit.',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe('True when the returned rows were capped below the full result set.'),
    shown: z.number().optional().describe('Number of rows returned in this response.'),
    cap: z
      .number()
      .optional()
      .describe('The row cap that was applied — preview when supplied, otherwise row_limit.'),
  },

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
      when: 'SQL references a denied DuckDB system catalog or metadata view (information_schema, pg_catalog, sqlite_master, duckdb_*), or register_as names one',
      recovery:
        'Query only df_<id> tables. Use treasury_dataframe_describe to list available dataframes.',
    },
    {
      reason: 'invalid_sql',
      code: JsonRpcErrorCode.ValidationError,
      when: 'SQL is not a SELECT, fails to parse or prepare, references a file path, contains DDL/DML, uses disallowed table functions, or produces conflicting output names',
      recovery:
        'Only SELECT statements are permitted. Reference dataframes by name from treasury_dataframe_describe.',
    },
    {
      reason: 'sql_execution_error',
      code: JsonRpcErrorCode.ValidationError,
      when: 'SQL prepared as a valid SELECT but failed during execution on staged data (e.g., type conversion on "null" or non-numeric strings, invalid regex or strptime pattern, numeric overflow, or invalid table-function arguments)',
      recovery:
        "Use TRY_CAST or NULLIF(..., 'null') when converting VARCHAR columns, fix invalid function arguments, or call treasury_dataframe_describe to inspect staged column types.",
    },
    {
      reason: 'query_out_of_memory',
      code: JsonRpcErrorCode.DatabaseError,
      thrownBy: 'service',
      when: 'DuckDB cannot complete the query within the shared canvas memory limit',
      recovery:
        'Filter rows before aggregating, select fewer columns, or aggregate in stages. If other queries are running, retry once they finish. If the query still does not fit, ask the operator to raise CANVAS_DEFAULT_MEMORY_LIMIT_MB.',
    },
    {
      reason: 'register_as_clash',
      code: JsonRpcErrorCode.ValidationError,
      when: 'register_as names a dataframe table that already exists on this tenant canvas (matched case-insensitively)',
      recovery:
        'Choose an unused register_as table name, or query the existing table instead. Call treasury_dataframe_describe to list live dataframes.',
    },
    {
      reason: 'missing_table',
      code: JsonRpcErrorCode.NotFound,
      when: 'A df_<id> table named in the SQL is not on the canvas — its TTL expired, it was dropped, or it was never registered',
      recovery:
        'Call treasury_dataframe_describe to list live tables. To stage the rows again, pass canvas_id to treasury_query_dataset or use treasury_get_yield_curve, treasury_get_debt, treasury_get_interest_rates, or treasury_get_exchange_rates with mode=series and canvas_id.',
    },
    {
      reason: 'invalid_query_bounds',
      code: JsonRpcErrorCode.ValidationError,
      when: 'preview exceeds row_limit, or row_limit exceeds the row ceiling this server allows',
      recovery:
        'Keep preview at or below row_limit, and keep row_limit within the ceiling this server allows.',
    },
  ],

  input: z.object({
    sql: z
      .string()
      .min(1)
      .describe(
        'Single-statement SELECT against df_<id> tables. Tables staged from Treasury API rows hold every value as VARCHAR (strings), per the API contract — CAST to DECIMAL or DATE before arithmetic, numeric or date comparisons, ORDER BY, MIN and MAX. A register_as table keeps the column types its SELECT produced. Example: SELECT record_date, CAST(tot_pub_debt_out_amt AS DECIMAL(38, 6)) AS debt FROM df_xxxxx ORDER BY record_date DESC LIMIT 10.',
      ),
    register_as: z
      .string()
      .optional()
      .describe(
        'Persist the result as a new dataframe under this exact name, to chain analyses. Use a plain identifier (letters, digits, underscores, starting with a letter or underscore); a df_ prefix keeps it consistent with the tables the data tools mint, and a DuckDB system-catalog or metadata-view name (duckdb_tables, pg_tables, information_schema, …) is refused before anything is staged. Echoed back in registered_as.',
      ),
    preview: z
      .number()
      .int()
      .min(0)
      .max(10000)
      .optional()
      .describe(
        'Rows in the immediate response. Defaults to row_limit and may not exceed it. Set lower when using register_as.',
      ),
    row_limit: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(1000)
      .describe(
        'Hard cap on rows the query may produce. Default 1000, max 10000. A query matching more rows than this stops at the cap and row_count_capped comes back true — raise it, or use register_as to materialize the whole result.',
      ),
  }),

  output: z.object({
    columns: z.array(z.string()).describe('Column names in projection order.'),
    row_count: z
      .number()
      .describe(
        'Rows the query produced, up to row_limit. Exceeds rows.length when preview returned fewer. Read with row_count_capped: when that is true this number is row_limit itself, and the size of the full result is not in this response.',
      ),
    row_count_capped: z
      .boolean()
      .describe(
        'True when the query matched more rows than row_limit, so row_count is that cap rather than a total. False means row_count is exact — including when it happens to equal row_limit.',
      ),
    rows: z
      .array(z.record(z.string(), z.unknown()))
      .describe('Materialized rows, bounded by preview / row_limit.'),
    registered_as: z
      .string()
      .optional()
      .describe('Set when register_as was supplied and the new dataframe was materialized.'),
    expires_at: z
      .string()
      .optional()
      .describe('ISO 8601 expiry timestamp for the newly registered dataframe, when applicable.'),
  }),

  async handler(input, ctx) {
    const bridge = getCanvasBridge();
    if (!bridge) {
      throw ctx.fail('canvas_unavailable', 'DataCanvas is not configured on this server.');
    }

    let queryOutput: Awaited<ReturnType<typeof bridge.query>>;
    try {
      queryOutput = await bridge.query(ctx, input.sql, {
        ...(input.register_as !== undefined && { registerAs: input.register_as }),
        ...(input.preview !== undefined && { preview: input.preview }),
        rowLimit: input.row_limit,
        sourceTool: 'treasury_dataframe_query',
        queryParams: { sql: input.sql },
      });
    } catch (err) {
      /**
       * Surface the framework canvas layer's SQL gate violations, and the
       * bridge's refusal of a register_as name, as typed contract reasons.
       * Explicit recovery forwards preserve the direct-handler contract tested
       * by this server; the framework also fills absent hints at the response
       * boundary.
       */
      if (!(err instanceof McpError)) throw err;
      const reason = err.data?.reason;
      const msg = err.message;
      if (reason === 'system_catalog_access') {
        /**
         * Two refusals share this reason. SQL that reads a catalog takes the
         * contract's hint, which names this server's tools where the gate's
         * own hint does not. A register_as name spelled like a catalog is
         * refused by the bridge with a hint of its own — rename the target —
         * and the SQL hint would send the caller after a query that was fine.
         */
        throw ctx.fail(
          'system_catalog_access',
          msg,
          err.data?.registerAs === undefined
            ? { ...ctx.recoveryFor('system_catalog_access') }
            : { recovery: err.data.recovery },
          { cause: err },
        );
      }
      /**
       * A vanished table is the likeliest failure this tool has — names are
       * minted at random, expire on a TTL, and do not survive a restart. The
       * framework's own message and hint point at registerTable() and
       * describe(), in-process methods no MCP client can call, so both the
       * message and the hint are rewritten here in terms of this server's tools.
       */
      if (reason === 'missing_table') {
        const tableName = typeof err.data?.tableName === 'string' ? err.data.tableName : undefined;
        throw ctx.fail(
          'missing_table',
          tableName
            ? `Canvas table "${tableName}" is not on the canvas. It expired, was dropped, or was never registered.`
            : 'A canvas table named in this query is not on the canvas. It expired, was dropped, or was never registered.',
          { ...(tableName !== undefined && { tableName }), ...ctx.recoveryFor('missing_table') },
          { cause: err, ...(tableName ? { literals: [tableName] } : {}) },
        );
      }
      /**
       * The canvas validates its bounds under the framework's own field names
       * (`rowLimit`, `preview`); restate the violation using the parameter names
       * the caller actually supplied.
       */
      if (reason === 'invalid_query_bounds') {
        throw ctx.fail(
          'invalid_query_bounds',
          err.data?.field === 'preview'
            ? `preview (${input.preview}) may not exceed row_limit (${input.row_limit}).`
            : `row_limit (${input.row_limit}) exceeds the row ceiling this server allows.`,
          { ...ctx.recoveryFor('invalid_query_bounds') },
          { cause: err },
        );
      }
      /**
       * A prepared SELECT that failed during execution on staged data or a
       * runtime function argument. DuckDB supplies class-specific hints for
       * Conversion (`TRY_CAST`), Invalid Input (`TRY_STRPTIME`), Out of Range
       * (`HUGEINT`), and execution-time Binder (`range`/`generate_series`),
       * none of which leak internal method names; preserve them when present
       * and fall back to the contract hint otherwise.
       */
      if (reason === DUCKDB_ERROR_REASONS.sqlExecutionError) {
        throw ctx.fail(
          'sql_execution_error',
          msg,
          err.data?.recovery !== undefined
            ? { recovery: err.data.recovery }
            : { ...ctx.recoveryFor('sql_execution_error') },
          { cause: err },
        );
      }
      /**
       * `register_as` collided with an already-staged table (case-insensitive).
       * Rewrite both the provider's message ("Drop it before reusing the name."
       * — drop is disabled by default) and its generic hint so the caller gets
       * actionable guidance naming `treasury_dataframe_describe`, while keeping
       * `tableName` and `literals` for verbatim copy-back on `content[]`.
       */
      if (reason === 'register_as_clash') {
        const tableName =
          typeof err.data?.tableName === 'string' ? err.data.tableName : input.register_as;
        const message = tableName
          ? `Canvas table "${tableName}" already exists. Choose a different register_as name.`
          : 'A canvas table with that register_as name already exists. Choose a different register_as name.';
        throw ctx.fail(
          'register_as_clash',
          message,
          {
            ...(tableName !== undefined && { tableName }),
            ...ctx.recoveryFor('register_as_clash'),
          },
          { cause: err, ...(tableName ? { literals: [tableName] } : {}) },
        );
      }
      /**
       * Collapse every remaining framework SQL-gate and read-only/parse engine
       * reason onto invalid_sql, keeping the specific one as `canvas_reason`.
       */
      if (typeof reason === 'string' && INVALID_SQL_REASONS.has(reason)) {
        const binder = err.data?.binderMessage;
        const recovery =
          typeof binder !== 'string'
            ? ctx.recoveryFor('invalid_sql').recovery
            : binder.startsWith('Binder Error:')
              ? {
                  hint: "Check staged column names and types with treasury_dataframe_describe. Treasury stores columns as text under the source names. For numeric operations use TRY_CAST(NULLIF(col, 'null') AS DECIMAL(38, 6)). For date functions use TRY_CAST(col AS DATE). For function calls, check argument types and counts.",
                }
              : (err.data?.recovery ?? ctx.recoveryFor('invalid_sql').recovery);
        throw ctx.fail('invalid_sql', msg, { canvas_reason: reason, recovery }, { cause: err });
      }
      throw err;
    }

    const { result, meta } = queryOutput;
    // A generated suffix can coincide with an explicit alias, losing one value in the row object.
    if (new Set(result.columns).size !== result.columns.length) {
      throw ctx.fail('invalid_sql', 'The query produced conflicting column names.', {
        recovery: {
          hint: 'Give each projected column a distinct alias with AS, then run the SELECT again.',
        },
      });
    }

    ctx.log.info('Dataframe query executed', {
      rowCount: result.rowCount,
      returned: result.rows.length,
      registeredAs: meta?.tableName,
    });

    if (result.rowCount === 0) {
      ctx.enrich.notice(
        'Query returned 0 rows. Verify dataframe names (use treasury_dataframe_describe) and check your WHERE conditions. Columns staged from Treasury API rows are VARCHAR — use CAST for arithmetic, numeric and date comparisons, ORDER BY, MIN and MAX.',
      );
    } else if (result.truncated) {
      /**
       * `row_limit` is applied as a cap on the query itself, so it produces
       * exactly that many rows and `rowCount` equals `rows.length` — the
       * row arithmetic below cannot see it. The canvas reads one row past the
       * cap and reports `truncated`, which is the only signal separating a
       * capped result from a table that holds exactly `row_limit` rows.
       *
       * Raising `preview` moves nothing here: it can never exceed `row_limit`,
       * which is already the binding cap. It is named only when it kept rows
       * back that `row_limit` did fetch.
       */
      const previewAlsoBinds = result.rows.length < result.rowCount;
      ctx.enrich.truncated({
        shown: result.rows.length,
        cap: input.preview ?? input.row_limit,
        guidance:
          `Showing ${result.rows.length} rows. The query matched more than row_limit (${input.row_limit}), so row_count is that cap and the full size is not in this response. ` +
          `Use register_as to materialize the whole result — its row_count is then exact — or raise row_limit (max 10000)` +
          (previewAlsoBinds
            ? `, and raise preview (currently ${input.preview}) to see more of it inline.`
            : '.'),
      });
    } else if (result.rowCount > result.rows.length) {
      /**
       * Name the cap that actually bound. `preview` may never exceed `row_limit`
       * — the canvas rejects that pair outright — so whenever it is supplied it
       * is the lower of the two, and raising `row_limit` on its own moves
       * nothing. At equality both have to move together.
       */
      const raise =
        input.preview === undefined
          ? 'raise row_limit (max 10000)'
          : input.preview < input.row_limit
            ? `raise preview (currently ${input.preview}, up to row_limit ${input.row_limit})`
            : `raise preview and row_limit together (both ${input.row_limit}, max 10000)`;
      ctx.enrich.truncated({
        shown: result.rows.length,
        cap: input.preview ?? input.row_limit,
        guidance: `Showing ${result.rows.length} of ${result.rowCount} rows (capped). Use register_as to persist the full result, or ${raise}.`,
      });
    }

    return {
      columns: result.columns,
      row_count: result.rowCount,
      row_count_capped: result.truncated === true,
      rows: result.rows,
      registered_as: meta?.tableName,
      expires_at: meta?.expiresAt,
    };
  },

  format: (result) => {
    const lines: string[] = [];
    if (result.registered_as) {
      lines.push(
        `Registered as \`${result.registered_as}\` (expires ${result.expires_at ?? 'unknown'}).`,
      );
    }
    /**
     * A bare row count reads as the size of the result. When row_limit capped
     * the query it is the cap instead, and the header has to say so — this
     * block is the whole disclosure for clients that forward only `content[]`.
     */
    const shownNote =
      result.rows.length < result.row_count ? `, showing ${result.rows.length}` : '';
    const cappedNote = result.row_count_capped
      ? ` — capped at row_limit${shownNote}; more rows matched`
      : shownNote
        ? ` (showing ${result.rows.length} of ${result.row_count})`
        : '';
    lines.push(`**${result.row_count} rows**${cappedNote}\n`);

    if (result.rows.length === 0) {
      lines.push('_No rows._');
      return [{ type: 'text', text: lines.join('\n') }];
    }

    const cols = [...result.columns];
    const seen = new Set(cols);
    for (const row of result.rows) {
      for (const key of Object.keys(row)) {
        if (!seen.has(key)) {
          seen.add(key);
          cols.push(key);
        }
      }
    }

    const header = `| ${cols.map(markdownValue).join(' | ')} |`;
    const sep = `| ${cols.map(() => '---').join(' | ')} |`;
    lines.push(header, sep);
    for (const row of result.rows) {
      const cells = cols.map((c) => markdownValue(cellText(row[c])));
      lines.push(`| ${cells.join(' | ')} |`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

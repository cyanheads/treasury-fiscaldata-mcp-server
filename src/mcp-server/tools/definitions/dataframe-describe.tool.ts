/**
 * @fileoverview List DataCanvas dataframes materialized by Treasury Fiscal Data
 * tools. Shows schema, row count, TTL, source tool, and query parameters for
 * each active dataframe. Use before treasury_dataframe_query to discover table
 * names and column types.
 * @module mcp-server/tools/definitions/dataframe-describe
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { getCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import { tableNameKey } from '@/services/canvas-bridge/table-name-key.js';

export const dataframeDescribeTool = tool('treasury_dataframe_describe', {
  title: 'Describe Treasury Dataframes',
  description:
    'List DataCanvas dataframes materialized by treasury_query_dataset, treasury_get_debt, treasury_get_interest_rates, treasury_get_exchange_rates, treasury_get_yield_curve and treasury_dataframe_query (register_as). Each entry surfaces source tool, query parameters, creation/expiry timestamps, row count, and column schema. Use this tool before treasury_dataframe_query to discover table names and column types. Requires CANVAS_PROVIDER_TYPE=duckdb.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  errors: [
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'CANVAS_PROVIDER_TYPE is not set to duckdb',
      recovery: 'Set CANVAS_PROVIDER_TYPE=duckdb in the server environment to enable DataCanvas.',
    },
  ],

  input: z.object({
    name: z
      .string()
      .optional()
      .describe(
        'Case-insensitive table name from canvas_id or registered_as. Omit to list all active dataframes.',
      ),
  }),

  enrichment: {
    notice: z.string().optional().describe('Why no tables matched and which names are available.'),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },

  output: z.object({
    dataframes: z
      .array(
        z
          .object({
            name: z.string().describe('Stored table name, with its original spelling.'),
            source_tool: z.string().describe('Treasury tool that produced this dataframe.'),
            query_params: z
              .record(z.string(), z.unknown())
              .describe('Input parameters the source tool was called with.'),
            created_at: z.string().describe('ISO 8601 creation timestamp.'),
            expires_at: z
              .string()
              .describe(
                'ISO 8601 time this table expires, fixed when it was staged; queries do not extend it. A server restart, or the shared canvas reaching its maximum lifetime, can remove the table sooner.',
              ),
            row_count: z.number().describe('Rows materialized in the dataframe.'),
            truncated: z
              .boolean()
              .describe('True when the upstream source had more rows than were materialized.'),
            max_rows: z
              .number()
              .optional()
              .describe('Materialization cap that produced `truncated`, when applicable.'),
            column_schema: z
              .array(
                z
                  .object({
                    name: z.string().describe('Column name.'),
                    type: z
                      .string()
                      .describe(
                        'Canvas column type (VARCHAR, BIGINT, DOUBLE, ...). Treasury API values are VARCHAR.',
                      ),
                    nullable: z
                      .boolean()
                      .describe(
                        'Whether the column permits NULL (all Treasury columns are nullable).',
                      ),
                  })
                  .describe('One column declaration in the dataframe schema.'),
              )
              .describe('Resolved column schema.'),
          })
          .describe('Provenance and schema for one dataframe.'),
      )
      .describe('Active dataframes for this tenant, newest first. Empty when none match.'),
  }),

  async handler(input, ctx) {
    const bridge = getCanvasBridge();
    if (!bridge) {
      throw ctx.fail('canvas_unavailable', 'DataCanvas is not configured on this server.');
    }

    const tables = await bridge.describe(ctx);
    const name = input.name?.trim();
    const key = name && tableNameKey(name);
    const entries = key ? tables.filter((t) => tableNameKey(t.tableName) === key) : tables;
    if (entries.length === 0) {
      const available = tables.length
        ? `Available tables: ${tables.map((t) => t.tableName).join(', ')}.`
        : 'No active dataframes.';
      ctx.enrich.notice(name ? `Table "${name}" is not staged. ${available}` : available);
    }
    return {
      dataframes: entries.map((meta) => ({
        name: meta.tableName,
        source_tool: meta.sourceTool,
        query_params: meta.queryParams,
        created_at: meta.createdAt,
        expires_at: meta.expiresAt,
        row_count: meta.rowCount,
        truncated: meta.truncated,
        max_rows: meta.maxRows,
        /**
         * A register_as table's record carries the engine's exact type; the
         * tag beside it maps DECIMAL(20,2) to VARCHAR, which would send a
         * caller to CAST a column that is already numeric. A staged table's
         * record has the tag alone, and it is exact for the types staging uses.
         */
        column_schema: meta.columnSchema.map((c) => ({
          name: c.name,
          type: c.engineType ?? c.type,
          nullable: c.nullable ?? true,
        })),
      })),
    };
  },

  format: (result) => {
    if (result.dataframes.length === 0) return [];
    const lines: string[] = [`**${result.dataframes.length} active dataframe(s):**\n`];
    for (const df of result.dataframes) {
      const truncated = df.truncated
        ? ` (truncated${df.max_rows ? ` at ${df.max_rows}` : ''})`
        : '';
      lines.push(`### ${markdownValue(df.name)}`);
      lines.push(`- Source: ${df.source_tool}`);
      lines.push(`- Rows: ${df.row_count}${truncated}`);
      lines.push(`- Created: ${df.created_at} — Expires: ${df.expires_at}`);
      /**
       * The source tools pass their whole input through, so an optional
       * parameter the caller never supplied arrives here as an undefined value.
       * `JSON.stringify(undefined)` is undefined, which interpolates to the
       * literal text `undefined` and reads as a filter the dataframe was built
       * with. An unset parameter has nothing to report, so it is left out; an
       * explicit null is a value and stays.
       */
      const params = Object.entries(df.query_params)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
        .join(', ');
      // Each joined line is escaped whole: two values escaped apart can still form syntax edge to edge.
      if (params) lines.push(`- Params: ${markdownValue(params)}`);
      const cols = df.column_schema
        .map((c) => `${c.name}:${c.type} (nullable:${c.nullable})`)
        .join(', ');
      lines.push(`- Columns: ${markdownValue(cols)}`);
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n').trimEnd() }];
  },
});

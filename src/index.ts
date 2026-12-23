#!/usr/bin/env node
/**
 * @fileoverview treasury-fiscaldata-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { normalizeEnv } from '@cyanheads/mcp-ts-core/config';
import { isErrorWithCode } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from './config/server-config.js';
import { dataframeDescribeTool } from './mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQueryTool } from './mcp-server/tools/definitions/dataframe-query.tool.js';
import { getDebtTool } from './mcp-server/tools/definitions/get-debt.tool.js';
import { getExchangeRatesTool } from './mcp-server/tools/definitions/get-exchange-rates.tool.js';
import { getInterestRatesTool } from './mcp-server/tools/definitions/get-interest-rates.tool.js';
import { listDatasetsTool } from './mcp-server/tools/definitions/list-datasets.tool.js';
import { queryDatasetTool } from './mcp-server/tools/definitions/query-dataset.tool.js';
import { initCanvasBridge } from './services/canvas-bridge/canvas-bridge.js';
import { initFiscalDataService } from './services/fiscal-data/fiscal-data-service.js';

// Load Node's .env before evaluating server defaults and the opt-in tool flag.
try {
  process.loadEnvFile();
} catch (error) {
  if (!isErrorWithCode(error) || error.code !== 'ENOENT') throw error;
}
// DataCanvas defaults on; set CANVAS_PROVIDER_TYPE=none to disable it.
process.env.CANVAS_PROVIDER_TYPE = normalizeEnv(process.env).CANVAS_PROVIDER_TYPE ?? 'duckdb';
// Evaluate the opt-in flag after .env is loaded on Node.
const { dataframeDropTool } = await import('./mcp-server/tools/definitions/dataframe-drop.tool.js');

/**
 * Server-level orientation, sent to clients on every `initialize`. One template
 * literal rather than concatenated fragments: each `+` join depended on a
 * hand-carried trailing space, and dropping one silently fused two words in the
 * string the model reads.
 */
const INSTRUCTIONS = `Use the treasury_* tools to query the US Treasury Fiscal Data API — national debt, interest rates, exchange rates, and other fiscal datasets.
Workflow: treasury_list_datasets to discover endpoint paths and field names for the curated catalog → treasury_query_dataset for any dataset (including endpoints not in the catalog, if you know the path). Convenience tools: treasury_get_debt / treasury_get_interest_rates / treasury_get_exchange_rates.
For large time-series pulls, pass canvas_id to stage the rows as a df_<id> table — read its column schema with treasury_dataframe_describe, then SQL it via treasury_dataframe_query.
All API values are strings — including numeric and date fields. Null values appear as the string "null".
Exchange rates are official Treasury reporting rates (foreign currency units per 1 USD), not market rates.
Debt records are published on business days since 1993-04-01 (treasury_get_debt mode="date" falls back to the most recent prior record within 7 days). Interest rate records are end-of-month.`;

await createApp({
  name: 'treasury-fiscaldata-mcp-server',
  title: 'treasury-fiscaldata-mcp-server',
  tools: [
    listDatasetsTool,
    queryDatasetTool,
    getDebtTool,
    getInterestRatesTool,
    getExchangeRatesTool,
    dataframeDescribeTool,
    dataframeQueryTool,
    dataframeDropTool,
  ],
  resources: [],
  prompts: [],
  skills: 'skills',
  instructions: INSTRUCTIONS,
  /**
   * Every tool here answers from the Fiscal Data API or the tenant's canvas in
   * one round trip — none gates on `ctx.requestInput`, so there is nothing a
   * stateful session would carry between calls. Declared in `src/` rather than
   * left to a deployment's `MCP_SESSION_MODE`, which still wins whenever it
   * carries a meaningful value. `require: 'stateful'` is deliberately unset:
   * refusing a stateless start would strand a posture this server serves fine.
   */
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  setup(core) {
    getServerConfig();
    initFiscalDataService();
    initCanvasBridge(core.canvas);
  },
});

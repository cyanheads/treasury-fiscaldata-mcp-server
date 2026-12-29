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
import { getYieldCurveTool } from './mcp-server/tools/definitions/get-yield-curve.tool.js';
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
const INSTRUCTIONS = `Use treasury_list_datasets to search the bundled US Treasury Fiscal Data directory. Set limit to 10 or less for field names. treasury_query_dataset also accepts unlisted endpoint paths.
treasury_get_debt covers business days since 1993-04-01 and looks back up to 7 days for a requested date. For monthly average rates on outstanding debt use treasury_get_interest_rates. For daily nominal or real market par yields use treasury_get_yield_curve.
treasury_get_exchange_rates returns quarterly reporting rates in foreign currency units per USD. Use date to apply an effective-date cutoff and check each row's record_date. Use a series for quarter-end history. These rates are unsuitable for spot FX.
For SQL, supply canvas_id to request staging. treasury_query_dataset can stage up to five consecutive pages with page_count and limit inline rows with preview. Inspect the returned table name and columns with treasury_dataframe_describe before calling treasury_dataframe_query.
Treasury values are strings, including dates and numbers. Convert "null" to SQL NULL and cast before arithmetic, numeric comparisons, ORDER BY, MIN or MAX.`;

await createApp({
  name: 'treasury-fiscaldata-mcp-server',
  title: 'treasury-fiscaldata-mcp-server',
  tools: [
    listDatasetsTool,
    queryDatasetTool,
    getDebtTool,
    getInterestRatesTool,
    getYieldCurveTool,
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

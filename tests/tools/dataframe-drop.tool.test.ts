/**
 * @fileoverview Dataframe lifecycle and drop contracts against the real DuckDB boundary.
 * @module tests/tools/dataframe-drop.tool.test
 */
import { tmpdir } from 'node:os';
import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let canvas: DataCanvas;
let ctx: ReturnType<typeof createMockContext>;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('CANVAS_TTL_MS', undefined);
  vi.stubEnv('TREASURY_DATAFRAME_DROP_ENABLED', 'true');
  const provider = new DuckdbProvider({
    defaultRowLimit: 1000,
    exportRootPath: tmpdir(),
    memoryLimitMb: 64,
    schemaSniffRows: 100,
  });
  canvas = new DataCanvas(provider, new CanvasRegistry(provider));
  ctx = createMockContext({ tenantId: 'drop-test' });
});

afterEach(async () => {
  await canvas.shutdown(ctx);
  vi.unstubAllEnvs();
});

async function bridge() {
  const module = await import('@/services/canvas-bridge/canvas-bridge.js');
  module.initCanvasBridge(canvas);
  return module.getCanvasBridge()!;
}

async function stage() {
  const service = await bridge();
  const registered = await service.registerDataframe(ctx, {
    rows: [{ amount: '42' }],
    sourceTool: 'treasury_query_dataset',
    queryParams: {},
  });
  expect(registered).toBeDefined();
  return { service, name: registered!.tableName };
}

async function dropName(name: string) {
  const { dataframeDropTool } = await import(
    '@/mcp-server/tools/definitions/dataframe-drop.tool.js'
  );
  expect(dataframeDropTool).not.toHaveProperty('__mcpDisabled');
  const seededTool: typeof dataframeDropTool = {
    ...dataframeDropTool,
    // Reuse the fixture's real storage so the contract call sees the staged table.
    handler: (input, context) => dataframeDropTool.handler(input, { ...context, state: ctx.state }),
  };
  return runToolContract(seededTool, { name }, { context: { tenantId: 'drop-test' } });
}

describe('dataframe lifecycle', () => {
  it('stages, describes and queries rows through the existing bridge', async () => {
    const { service, name } = await stage();
    expect(await service.describe(ctx)).toMatchObject([{ tableName: name, rowCount: 1 }]);
    expect((await service.query(ctx, `SELECT amount FROM "${name}"`)).result.rows).toEqual([
      { amount: '42' },
    ]);
  });
});

describe('treasury_dataframe_drop', () => {
  it('keeps its definition disabled with an enable hint by default', async () => {
    vi.stubEnv('TREASURY_DATAFRAME_DROP_ENABLED', undefined);
    const { dataframeDropTool } = await import(
      '@/mcp-server/tools/definitions/dataframe-drop.tool.js'
    );
    expect(dataframeDropTool).toMatchObject({
      name: 'treasury_dataframe_drop',
      __mcpDisabled: { hint: 'TREASURY_DATAFRAME_DROP_ENABLED=true' },
    });
  });

  it('drops only the named table and its metadata, with equivalent response surfaces', async () => {
    const { service, name } = await stage();
    const other = await service.registerDataframe(ctx, {
      rows: [{ amount: '100' }],
      sourceTool: 'treasury_query_dataset',
      queryParams: {},
    });
    const result = await dropName(name);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ name, dropped: true });
    expect(result.content).toEqual([
      { type: 'text', text: `Dropped dataframe ${name}. dropped: true` },
    ]);
    // Read before any describe, whose orphan sweep would delete a record the drop left.
    expect(await ctx.state.get(`df-meta/${name}`)).toBeNull();
    expect(await ctx.state.get(`df-meta/${other!.tableName}`)).not.toBeNull();
    expect((await service.describe(ctx)).map((meta) => meta.tableName)).not.toContain(name);
    await expect(service.query(ctx, `SELECT * FROM "${name}"`)).rejects.toMatchObject({
      data: { reason: 'missing_table' },
    });
    expect(await service.describe(ctx)).toMatchObject([{ tableName: other!.tableName }]);
  });

  it('looks up stored case, distinguishes a miss, then removes the table and its provenance', async () => {
    const service = await bridge();
    await service.query(ctx, 'SELECT 11 AS amount', { registerAs: 'df_Typed' });
    await service.query(ctx, 'SELECT 12 AS amount', { registerAs: 'df_Typed_2' });
    const { dataframeDescribeTool } = await import(
      '@/mcp-server/tools/definitions/dataframe-describe.tool.js'
    );
    const seededDescribe: typeof dataframeDescribeTool = {
      ...dataframeDescribeTool,
      handler: (input, context) =>
        dataframeDescribeTool.handler(input, { ...context, state: ctx.state }),
    };
    const describeName = (name: string) =>
      runToolContract(seededDescribe, { name }, { context: { tenantId: 'drop-test' } });

    const found = await describeName('  DF_TYPED ');
    expect(found.structuredContent).toMatchObject({ dataframes: [{ name: 'df_Typed' }] });
    expect(JSON.stringify(found.content)).toContain('df_Typed');
    const miss = await describeName('df_typed_3');
    expect(miss.structuredContent).toMatchObject({
      dataframes: [],
      notice: expect.stringContaining('df_Typed_2'),
    });
    expect(JSON.stringify(miss.content)).toContain('df_Typed_2');
    expect(JSON.stringify(miss.content)).not.toContain('No active dataframes');
    const dropped = await dropName('DF_TYPED');
    expect(dropped.structuredContent).toEqual({ name: 'df_Typed', dropped: true });
    expect(JSON.stringify(dropped.content)).toContain('df_Typed');
    expect(await ctx.state.get('df-meta/df_Typed')).toBeNull();
    expect(await ctx.state.get('df-meta/df_Typed_2')).not.toBeNull();
    expect((await dropName('df_typed')).structuredContent).toMatchObject({
      error: { data: { reason: 'missing_table' } },
    });
    expect((await service.describe(ctx)).map((entry) => entry.tableName)).toEqual(['df_Typed_2']);
  });

  it.each(['123-bad', 'select', 'x'.repeat(64)])(
    'treats %s as missing on a populated canvas',
    async (name) => {
      const { service } = await stage();
      const wire = await dropName(name);
      expect(wire.structuredContent).toMatchObject({
        error: { code: -32001, data: { reason: 'missing_table' } },
      });
      expect(JSON.stringify(wire.content)).toContain('treasury_dataframe_describe');
      expect(await service.describe(ctx)).toHaveLength(1);
    },
  );

  it('returns missing_table with actionable recovery on both surfaces', async () => {
    await bridge();
    const { dataframeDropTool } = await import(
      '@/mcp-server/tools/definitions/dataframe-drop.tool.js'
    );
    const result = await runToolContract(dataframeDropTool, { name: 'df_ABSENT' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: -32001,
        data: {
          reason: 'missing_table',
          recovery: { hint: expect.stringContaining('treasury_dataframe_describe') },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('treasury_dataframe_describe');
  });

  it('returns canvas_unavailable with the configuration hint', async () => {
    const { initCanvasBridge } = await import('@/services/canvas-bridge/canvas-bridge.js');
    initCanvasBridge(undefined);
    const { dataframeDropTool } = await import(
      '@/mcp-server/tools/definitions/dataframe-drop.tool.js'
    );
    const result = await runToolContract(dataframeDropTool, { name: 'df_ABSENT' });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'canvas_unavailable' } },
    });
    expect(JSON.stringify(result.content)).toContain('CANVAS_PROVIDER_TYPE=duckdb');
  });

  it.each(['', ' ', true, { name: 'df_test' }])(
    'rejects invalid names before deleting anything: %j',
    async (name) => {
      const { service, name: stagedName } = await stage();
      const { dataframeDropTool } = await import(
        '@/mcp-server/tools/definitions/dataframe-drop.tool.js'
      );
      const result = await runToolContract(dataframeDropTool, { name } as never);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { code: -32602 } });
      expect(JSON.stringify(result.content)).toContain('name');
      expect(await service.describe(ctx)).toMatchObject([{ tableName: stagedName }]);
    },
  );

  it('cannot drop a table from another tenant', async () => {
    const { service, name } = await stage();
    const { dataframeDropTool } = await import(
      '@/mcp-server/tools/definitions/dataframe-drop.tool.js'
    );
    const result = await runToolContract(
      dataframeDropTool,
      { name },
      { context: { tenantId: 'other' } },
    );
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'missing_table' } },
    });
    expect(await service.describe(ctx)).toMatchObject([{ tableName: name }]);
  });
});

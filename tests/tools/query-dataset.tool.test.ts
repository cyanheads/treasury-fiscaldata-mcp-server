/**
 * @fileoverview Tests for treasury_query_dataset tool.
 * @module tests/tools/query-dataset.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FiscalDataEnvelope } from '@/services/fiscal-data/types.js';
import {
  envelopeBody,
  hang,
  htmlPage,
  jsonOk,
  labelsOk,
  notFoundText,
  probeUrl,
} from '../helpers/fiscal-data-upstream.js';
import {
  contentText,
  HOSTILE_VALUE,
  readBlockquotes,
  readParagraphs,
  readTables,
} from '../helpers/markdown-read-back.js';

// Mock the service module — must be hoisted before imports
vi.mock('@/services/fiscal-data/fiscal-data-service.js', async (importOriginal) => ({
  BASE_URL: (await importOriginal<typeof import('@/services/fiscal-data/fiscal-data-service.js')>())
    .BASE_URL,
  getFiscalDataService: vi.fn(),
  initFiscalDataService: vi.fn(),
}));
vi.mock('@/services/canvas-bridge/canvas-bridge.js', () => ({
  getCanvasBridge: vi.fn().mockReturnValue(undefined),
  initCanvasBridge: vi.fn(),
}));

import { queryDatasetTool } from '@/mcp-server/tools/definitions/query-dataset.tool.js';
import { getCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import { getFiscalDataService } from '@/services/fiscal-data/fiscal-data-service.js';

function makeEnvelope(
  data: Record<string, string>[],
  totalCount = data.length,
): FiscalDataEnvelope {
  return {
    data,
    meta: {
      count: data.length,
      labels: { record_date: 'Record Date', tot_pub_debt_out_amt: 'Total Public Debt' },
      dataTypes: { record_date: 'DATE', tot_pub_debt_out_amt: 'CURRENCY' },
      dataFormats: {},
      'total-count': totalCount,
      'total-pages': Math.max(1, Math.ceil(totalCount / 100)),
    },
    links: { self: '', first: null, prev: null, next: null, last: null },
  };
}

function rejectWith(error: unknown) {
  vi.mocked(getFiscalDataService).mockReturnValue({
    fetchPage: vi.fn().mockRejectedValue(error),
    buildFilterParam: vi.fn().mockReturnValue(''),
  } as unknown as ReturnType<typeof getFiscalDataService>);
}

/** An endpoint absent from the embedded catalog, which triggers the soft-catalog notice. */
const OFF_CATALOG_ENDPOINT = '/v9/not/in/catalog';

/** Install a canvas bridge whose registration succeeds under `tableName`. */
function useBridge(tableName: string) {
  const registerDataframe = vi.fn().mockResolvedValue({
    tableName,
    rowCount: 1,
    expiresAt: '2026-08-13T00:00:00.000Z',
    columnSchema: [],
  });
  vi.mocked(getCanvasBridge).mockReturnValue({ registerDataframe } as unknown as ReturnType<
    typeof getCanvasBridge
  >);
  return registerDataframe;
}

describe('queryDatasetTool', () => {
  beforeEach(() => {
    vi.mocked(getCanvasBridge).mockReset().mockReturnValue(undefined);
    vi.mocked(getFiscalDataService).mockReturnValue({
      fetchPage: vi
        .fn()
        .mockResolvedValue(
          makeEnvelope([{ record_date: '2026-05-01', tot_pub_debt_out_amt: '36000000000000.00' }]),
        ),
      buildFilterParam: vi.fn().mockReturnValue(''),
    } as unknown as ReturnType<typeof getFiscalDataService>);
  });

  it('accepts path and comma-separated field names without changing array input', async () => {
    const path = '/v2/accounting/od/debt_to_penny';
    const fields = ['record_date', 'tot_pub_debt_out_amt'];
    // Aliases are resolved before parsing, so the canonical schema requires a key absent here.
    const definition: Parameters<typeof runToolContract>[0] = queryDatasetTool;
    const result = await runToolContract(definition, {
      path,
      fields: 'record_date, tot_pub_debt_out_amt',
    });
    expect(result.structuredContent).toMatchObject({ endpoint: path });
    expect(contentText(result.content)).toContain(path);
    expect(getFiscalDataService().fetchPage).toHaveBeenCalledWith(
      expect.anything(),
      path,
      expect.objectContaining({ fields }),
    );
    const collision = await runToolContract(definition, { path, endpoint: path });
    expect(contentText(collision.content)).toContain('alias');
    expect(
      queryDatasetTool.input.safeParse({ endpoint: path, fields: 'record_date, ' }).success,
    ).toBe(false);
  });

  it('suggests a distinct projection for text equality misses, excluding dates', async () => {
    const page = makeEnvelope([]);
    page.meta.dataTypes.country = 'STRING';
    vi.mocked(getFiscalDataService().fetchPage).mockResolvedValue(page);
    const result = await runToolContract(queryDatasetTool, {
      endpoint: '/v1/accounting/od/rates_of_exchange',
      filters: [
        { field: 'country', operator: 'in', value: ['japan'] },
        { field: 'record_date', operator: 'eq', value: '2025-10-01' },
      ],
    });
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('fields: ["country"]'),
    });
    const text = readBlockquotes(contentText(result.content)).join(' ');
    expect(text).toContain('fields: ["country"]');
    expect(text).not.toContain('fields: ["record_date"]');
  });

  it('returns rows and metadata for valid input', async () => {
    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({
      endpoint: '/v2/accounting/od/debt_to_penny',
    });
    const result = await queryDatasetTool.handler(input, ctx);

    expect(result.endpoint).toBe('/v2/accounting/od/debt_to_penny');
    expect(result.data).toHaveLength(1);
    expect(result.total_count).toBe(1);
    expect(result.page_number).toBe(1);
    expect(result.page_size).toBe(100);
  });

  it('applies defaults for page_size and page_number', async () => {
    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({
      endpoint: '/v2/accounting/od/debt_to_penny',
    });
    const result = await queryDatasetTool.handler(input, ctx);
    expect(result.page_size).toBe(100);
    expect(result.page_number).toBe(1);
  });

  it('returns empty data with enrichment notice on zero results', async () => {
    vi.mocked(getFiscalDataService).mockReturnValue({
      fetchPage: vi.fn().mockResolvedValue(makeEnvelope([], 0)),
      buildFilterParam: vi.fn().mockReturnValue(''),
    } as unknown as ReturnType<typeof getFiscalDataService>);

    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({
      endpoint: '/v2/accounting/od/debt_to_penny',
      filters: [{ field: 'record_date', operator: 'eq', value: '2026-01-01' }],
    });
    const result = await queryDatasetTool.handler(input, ctx);

    expect(result.data).toHaveLength(0);
    expect(result.total_count).toBe(0);
  });

  it("returns the envelope's page count and field labels, and discloses the full match", async () => {
    vi.mocked(getFiscalDataService).mockReturnValue({
      fetchPage: vi
        .fn()
        .mockResolvedValue(
          makeEnvelope([{ record_date: '2026-05-01', tot_pub_debt_out_amt: '1.00' }], 250),
        ),
      buildFilterParam: vi.fn().mockReturnValue(''),
    } as unknown as ReturnType<typeof getFiscalDataService>);

    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({ endpoint: '/v2/accounting/od/debt_to_penny' });
    const result = await queryDatasetTool.handler(input, ctx);

    expect(result.total_count).toBe(250);
    expect(result.total_pages).toBe(3);
    expect(result.field_labels).toEqual({
      record_date: 'Record Date',
      tot_pub_debt_out_amt: 'Total Public Debt',
    });
    expect(getEnrichment(ctx).totalCount).toBe(250);
  });

  it('includes applied_filters in output when filters are provided', async () => {
    vi.mocked(getFiscalDataService).mockReturnValue({
      fetchPage: vi.fn().mockResolvedValue(makeEnvelope([])),
      buildFilterParam: vi.fn().mockReturnValue('record_date:eq:2026-05-01'),
    } as unknown as ReturnType<typeof getFiscalDataService>);

    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({
      endpoint: '/v2/accounting/od/debt_to_penny',
      filters: [{ field: 'record_date', operator: 'eq', value: '2026-05-01' }],
    });
    const result = await queryDatasetTool.handler(input, ctx);
    expect(result.applied_filters).toBe('record_date:eq:2026-05-01');
  });

  describe('filter value validation', () => {
    /** Parse a single-filter input, returning the Zod result. */
    function parseFilter(value: unknown) {
      return queryDatasetTool.input.safeParse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        filters: [{ field: 'record_date', operator: 'eq', value }],
      });
    }

    it('accepts a scalar value and an "in" list', () => {
      expect(parseFilter('2026-05-01').success).toBe(true);
      expect(parseFilter(['Bills', 'Notes']).success).toBe(true);
    });

    it('rejects an empty scalar value, naming the value rather than the operator', () => {
      const parsed = parseFilter('');
      expect(parsed.success).toBe(false);
      const message = parsed.error?.issues.map((issue) => issue.message).join(' ') ?? '';
      expect(message).toMatch(/value cannot be empty/i);
      expect(message).not.toMatch(/operator/i);
    });

    it('rejects an empty "in" list', () => {
      const parsed = parseFilter([]);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message).join(' ')).toMatch(/empty/i);
    });

    it('rejects an empty string inside an "in" list', () => {
      const parsed = parseFilter(['Japan', '']);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message).join(' ')).toMatch(/empty/i);
    });
  });

  /**
   * Each of these inputs has one clear reading, so the handler sends that
   * reading. Untrimmed, `sort: "record_date, -tot_pub_debt_out_amt"` failed as
   * an unknown field named `" -tot_pub_debt_out_amt"`, and the listed name a
   * caller copies back drops the "-" and flips the sort.
   */
  describe('input normalization', () => {
    const DEBT = '/v2/accounting/od/debt_to_penny';

    function useService() {
      const fetchPage = vi
        .fn()
        .mockResolvedValue(
          makeEnvelope([{ record_date: '2026-05-01', tot_pub_debt_out_amt: '1' }]),
        );
      vi.mocked(getFiscalDataService).mockReturnValue({
        fetchPage,
        buildFilterParam: vi.fn().mockReturnValue(''),
      } as unknown as ReturnType<typeof getFiscalDataService>);
      return fetchPage;
    }

    it('trims each field, filter field, and sort term, keeping each "-"', async () => {
      const fetchPage = useService();
      const registerDataframe = useBridge('df_QRYDS_00006');

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: DEBT,
        fields: [' record_date ', 'tot_pub_debt_out_amt\t'],
        filters: [{ field: ' record_date', operator: 'gte', value: '2024-01-01' }],
        sort: 'record_date, -tot_pub_debt_out_amt ',
        canvas_id: 'stage-it',
      });
      await queryDatasetTool.handler(input, ctx);

      const normalized = {
        fields: ['record_date', 'tot_pub_debt_out_amt'],
        filters: [{ field: 'record_date', operator: 'gte', value: '2024-01-01' }],
        sort: 'record_date,-tot_pub_debt_out_amt',
      };
      expect(fetchPage).toHaveBeenCalledWith(ctx, DEBT, {
        pageSize: 100,
        pageNumber: 1,
        ...normalized,
      });
      // The staged table's provenance records the query that was sent.
      expect(registerDataframe).toHaveBeenCalledWith(
        ctx,
        expect.objectContaining({
          queryParams: { endpoint: DEBT, ...normalized, page_size: 100, page_number: 1 },
        }),
      );
    });

    it.each([
      ['without its leading slash', 'v2/accounting/od/debt_to_penny'],
      ['inside whitespace', '  /v2/accounting/od/debt_to_penny\n'],
      ['inside whitespace and without its leading slash', ' v2/accounting/od/debt_to_penny '],
    ])('reads an endpoint %s as the catalogued path', async (_label, endpoint) => {
      const fetchPage = useService();

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const result = await queryDatasetTool.handler(
        queryDatasetTool.input.parse({ endpoint }),
        ctx,
      );

      expect(fetchPage).toHaveBeenCalledWith(ctx, DEBT, expect.anything());
      expect(result.endpoint).toBe(DEBT);
      // The catalog check sees the normalized path, so it raises no off-catalog notice.
      expect(getEnrichment(ctx)).not.toHaveProperty('notice');
    });

    it('names the normalized path in a rerouted error', async () => {
      rejectWith(validationError('Endpoint does not exist.', { reason: 'invalid_endpoint' }));

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({ endpoint: ' v9/not/in/catalog' });

      await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
        data: { reason: 'invalid_endpoint', endpoint: OFF_CATALOG_ENDPOINT },
      });
    });
  });

  it('throws invalid_endpoint when service throws (404)', async () => {
    rejectWith(
      validationError('Endpoint does not exist.', {
        reason: 'invalid_endpoint',
        endpoint: '/bad',
      }),
    );

    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({ endpoint: '/v1/bad/endpoint' });
    await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_endpoint' },
    });
  });

  it('throws invalid_field when service throws (bad field name)', async () => {
    rejectWith(
      validationError("Invalid field: Field 'bogus_field' does not exist.", {
        reason: 'invalid_field',
      }),
    );

    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({
      endpoint: '/v2/accounting/od/debt_to_penny',
      fields: ['bogus_field'],
    });
    await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_field' },
    });
  });

  it('throws invalid_filter when service throws (unsupported operator)', async () => {
    rejectWith(
      validationError("Invalid filter operator: Operator ':like:' is not supported.", {
        reason: 'invalid_filter',
      }),
    );

    const ctx = createMockContext({ errors: queryDatasetTool.errors });
    const input = queryDatasetTool.input.parse({
      endpoint: '/v2/accounting/od/debt_to_penny',
    });
    await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_filter' },
    });
  });

  describe('rerouted service errors', () => {
    /** The declared hint for a reason — the contract is the source of truth. */
    function declaredRecovery(reason: string): string | undefined {
      return queryDatasetTool.errors?.find((entry) => entry.reason === reason)?.recovery;
    }

    const SERVICE_ERRORS = [
      ['invalid_endpoint', 'Endpoint does not exist.'],
      ['invalid_field', "Invalid field: Field 'nope' does not exist."],
      ['invalid_filter', "Invalid filter operator: Operator ':like:' is not supported."],
      ['page_out_of_range', 'Page out of range: Page #9999 is out of range.'],
      [
        'sort_field_not_selected',
        'Sort field "tot_pub_debt_out_amt" is not among the requested fields; the API sorts only by fields it returns.',
      ],
    ] as const;

    it.each(SERVICE_ERRORS)(
      'carries the declared recovery hint for %s',
      async (reason, message) => {
        rejectWith(validationError(message, { reason }));

        const ctx = createMockContext({ errors: queryDatasetTool.errors });
        const input = queryDatasetTool.input.parse({
          endpoint: '/v2/accounting/od/debt_to_penny',
        });
        await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
          message,
          data: {
            reason,
            endpoint: '/v2/accounting/od/debt_to_penny',
            recovery: { hint: declaredRecovery(reason) },
          },
        });
      },
    );

    it.each(SERVICE_ERRORS)(
      'chains the originating service error as the cause for %s',
      async (reason, message) => {
        const original = validationError(message, { reason });
        rejectWith(original);

        const ctx = createMockContext({ errors: queryDatasetTool.errors });
        const input = queryDatasetTool.input.parse({ endpoint: '/v1/bad/endpoint' });
        const caught = await Promise.resolve(queryDatasetTool.handler(input, ctx)).catch(
          (err: unknown) => err,
        );

        expect(caught).toMatchObject({ data: { reason } });
        expect((caught as Error).cause).toBe(original);
      },
    );

    it('sends an out-of-range page back to total_pages, which this tool returns', async () => {
      rejectWith(
        validationError('Page out of range: Page #9999 is out of range.', {
          reason: 'page_out_of_range',
        }),
      );

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        page_number: 9999,
      });
      const error = (await Promise.resolve(queryDatasetTool.handler(input, ctx)).catch(
        (err: unknown) => err,
      )) as {
        data: { recovery?: { hint?: string } };
      };

      expect(String(error.data.recovery?.hint)).toContain('total_pages');
      expect(Object.keys(queryDatasetTool.output.shape)).toContain('total_pages');
    });

    it('lets an unmapped service error bubble unchanged', async () => {
      const original = serviceUnavailable('Fiscal Data API error: upstream exploded.', {
        status: 503,
      });
      rejectWith(original);

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
      });
      await expect(queryDatasetTool.handler(input, ctx)).rejects.toBe(original);
    });

    it('declares the replace-the-name hint for invalid_field', () => {
      expect(declaredRecovery('invalid_field')).toBe(
        'Replace each unknown name with one of the field names this error lists for the endpoint.',
      );
    });

    it('keeps invalid_filter off field names, which fail as invalid_field instead', () => {
      expect(declaredRecovery('invalid_filter')).not.toMatch(/field name/i);
    });

    /**
     * `operator` is an enum on this tool's input, so the operator is the one
     * token of a filter that cannot be what the API refused.
     */
    /**
     * One hint covers both routes to invalid_filter: the service's refusal of a
     * comma inside a value, then an expression the API itself refused. The
     * operator is an enum here, so it is never the cause.
     */
    it('points invalid_filter at a comma first, then at finding the refused expression', () => {
      expect(declaredRecovery('invalid_filter')).toMatch(/^Remove any comma from filter values/);
      expect(declaredRecovery('invalid_filter')).toContain('one filter at a time');
      expect(declaredRecovery('invalid_filter')).not.toMatch(/operator/i);
    });

    it('declares the add-it-to-fields hint for sort_field_not_selected', () => {
      expect(declaredRecovery('sort_field_not_selected')).toBe(
        'Add each sort field to fields, or omit fields.',
      );
    });

    /**
     * The API's earlier 400 shape names the unknown field but lists none, so the
     * contract's "names this error lists" would point at nothing; the service's
     * own hint for that route says where the field names are.
     */
    it("forwards the service's invalid_field hint over the contract's", async () => {
      const hint =
        'Call treasury_query_dataset on this endpoint with page_size 1 and nothing else.';
      rejectWith(
        validationError("Invalid field: Field 'nope' does not exist.", {
          reason: 'invalid_field',
          recovery: { hint },
        }),
      );

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        fields: ['nope'],
      });
      await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
        data: { reason: 'invalid_field', recovery: { hint } },
      });
    });

    it.each(SERVICE_ERRORS.filter(([reason]) => reason !== 'invalid_field'))(
      "keeps the contract's hint over a service hint for %s",
      async (reason, message) => {
        rejectWith(
          validationError(message, { reason, recovery: { hint: 'A weaker service hint.' } }),
        );

        const ctx = createMockContext({ errors: queryDatasetTool.errors });
        const input = queryDatasetTool.input.parse({
          endpoint: '/v2/accounting/od/debt_to_penny',
          page_number: 9999,
        });
        await expect(queryDatasetTool.handler(input, ctx)).rejects.toMatchObject({
          data: { reason, recovery: { hint: declaredRecovery(reason) } },
        });
      },
    );
  });

  describe('enrichment notices', () => {
    it('warns that an endpoint is absent from the catalog', async () => {
      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({ endpoint: OFF_CATALOG_ENDPOINT });
      await queryDatasetTool.handler(input, ctx);

      const notice = String(getEnrichment(ctx).notice);
      expect(notice).toContain(OFF_CATALOG_ENDPOINT);
      expect(notice).toContain('treasury_list_datasets');
    });

    it('says why a query matched nothing', async () => {
      vi.mocked(getFiscalDataService).mockReturnValue({
        fetchPage: vi.fn().mockResolvedValue(makeEnvelope([], 0)),
        buildFilterParam: vi.fn().mockReturnValue(''),
      } as unknown as ReturnType<typeof getFiscalDataService>);

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
      });
      await queryDatasetTool.handler(input, ctx);

      const notice = String(getEnrichment(ctx).notice);
      expect(notice).toContain('No rows matched');
      expect(notice).not.toMatch(/field name/i);
      expect(notice).toContain('YYYY-MM-DD');
    });

    it('keeps the catalog warning when the query also matched nothing', async () => {
      vi.mocked(getFiscalDataService).mockReturnValue({
        fetchPage: vi.fn().mockResolvedValue(makeEnvelope([], 0)),
        buildFilterParam: vi.fn().mockReturnValue(''),
      } as unknown as ReturnType<typeof getFiscalDataService>);

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({ endpoint: OFF_CATALOG_ENDPOINT });
      await queryDatasetTool.handler(input, ctx);

      const notice = String(getEnrichment(ctx).notice);
      expect(notice).toContain('not found in the local catalog');
      expect(notice).toContain('No rows matched');
    });

    it('stays silent when a catalogued endpoint returns rows and nothing was staged', async () => {
      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
      });
      await queryDatasetTool.handler(input, ctx);

      expect(getEnrichment(ctx)).not.toHaveProperty('notice');
    });
  });

  describe('canvas staging disclosure', () => {
    it('names the staged table and both dataframe tools', async () => {
      useBridge('df_QRYDS_00001');

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        canvas_id: 'stage-it',
      });
      const result = await queryDatasetTool.handler(input, ctx);

      expect(result.canvas_id).toBe('df_QRYDS_00001');
      const notice = String(getEnrichment(ctx).notice);
      expect(notice).toContain('df_QRYDS_00001');
      expect(notice).toContain('treasury_dataframe_describe');
      expect(notice).toContain('treasury_dataframe_query');
      // describe comes first — the schema is unreadable without it.
      expect(notice.indexOf('treasury_dataframe_describe')).toBeLessThan(
        notice.indexOf('treasury_dataframe_query'),
      );
    });

    it("records the query, filters included, in the staged table's provenance", async () => {
      const registerDataframe = useBridge('df_QRYDS_00007');

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        fields: ['record_date'],
        filters: [{ field: 'record_date', operator: 'in', value: ['2024-01-02', '2024-01-03'] }],
        sort: '-record_date',
        page_size: 50,
        page_number: 2,
        canvas_id: 'stage-it',
      });
      await queryDatasetTool.handler(input, ctx);

      expect(registerDataframe).toHaveBeenCalledWith(ctx, {
        rows: [{ record_date: '2026-05-01', tot_pub_debt_out_amt: '36000000000000.00' }],
        sourceTool: 'treasury_query_dataset',
        queryParams: {
          endpoint: '/v2/accounting/od/debt_to_penny',
          fields: ['record_date'],
          filters: [{ field: 'record_date', operator: 'in', value: ['2024-01-02', '2024-01-03'] }],
          sort: '-record_date',
          page_size: 50,
          page_number: 2,
        },
      });
    });

    it('discloses staging even when the page returned inline in full', async () => {
      useBridge('df_QRYDS_00002');

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        canvas_id: 'stage-it',
      });
      const result = await queryDatasetTool.handler(input, ctx);

      expect(result.data).toHaveLength(result.total_count);
      expect(String(getEnrichment(ctx).notice)).toContain('df_QRYDS_00002');
    });

    it('composes the catalog warning with the staging pointer', async () => {
      useBridge('df_QRYDS_00003');

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: OFF_CATALOG_ENDPOINT,
        canvas_id: 'stage-it',
      });
      await queryDatasetTool.handler(input, ctx);

      const notice = String(getEnrichment(ctx).notice);
      expect(notice).toContain('not found in the local catalog');
      expect(notice).toContain('df_QRYDS_00003');
    });

    it('explains the absent canvas_id when the canvas is unavailable', async () => {
      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        canvas_id: 'stage-it',
      });
      const result = await queryDatasetTool.handler(input, ctx);

      expect(result.canvas_id).toBeUndefined();
      const notice = String(getEnrichment(ctx).notice);
      expect(notice).toContain('CANVAS_PROVIDER_TYPE=duckdb');
      expect(notice).toContain('whole page');
    });

    it('explains a registration that returned no table', async () => {
      vi.mocked(getCanvasBridge).mockReturnValue({
        registerDataframe: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof getCanvasBridge>);

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        canvas_id: 'stage-it',
      });
      const result = await queryDatasetTool.handler(input, ctx);

      expect(result.canvas_id).toBeUndefined();
      expect(String(getEnrichment(ctx).notice)).toContain('CANVAS_PROVIDER_TYPE=duckdb');
    });

    it('stays silent about staging when none was requested', async () => {
      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
      });
      await queryDatasetTool.handler(input, ctx);

      expect(getEnrichment(ctx)).not.toHaveProperty('notice');
    });

    it('does not stage an empty page', async () => {
      const registerDataframe = useBridge('df_QRYDS_00004');
      vi.mocked(getFiscalDataService).mockReturnValue({
        fetchPage: vi.fn().mockResolvedValue(makeEnvelope([], 0)),
        buildFilterParam: vi.fn().mockReturnValue(''),
      } as unknown as ReturnType<typeof getFiscalDataService>);

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        canvas_id: 'stage-it',
      });
      const result = await queryDatasetTool.handler(input, ctx);

      expect(registerDataframe).not.toHaveBeenCalled();
      expect(result.canvas_id).toBeUndefined();
      expect(String(getEnrichment(ctx).notice)).not.toContain('df_');
    });

    it('treats an empty-string canvas_id as no request to stage', async () => {
      const registerDataframe = useBridge('df_QRYDS_00005');

      const ctx = createMockContext({ errors: queryDatasetTool.errors });
      const input = queryDatasetTool.input.parse({
        endpoint: '/v2/accounting/od/debt_to_penny',
        canvas_id: '',
      });
      const result = await queryDatasetTool.handler(input, ctx);

      expect(registerDataframe).not.toHaveBeenCalled();
      expect(result.canvas_id).toBeUndefined();
    });
  });

  it('formats output with page_size', () => {
    const result = {
      endpoint: '/v2/accounting/od/debt_to_penny',
      data: [{ record_date: '2026-05-01', tot_pub_debt_out_amt: '36000000000000.00' }],
      total_count: 1,
      total_pages: 1,
      page_number: 1,
      page_size: 100,
      field_labels: { record_date: 'Record Date', tot_pub_debt_out_amt: 'Total Public Debt' },
    };
    const blocks = queryDatasetTool.format!(result);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('page_size 100');
    expect(text).toContain('/v2/accounting/od/debt_to_penny');
    expect(text).toContain('2026-05-01');
  });

  it('formats empty data', () => {
    const result = {
      endpoint: '/v2/accounting/od/debt_to_penny',
      data: [],
      total_count: 0,
      total_pages: 0,
      page_number: 1,
      page_size: 100,
      field_labels: {},
    };
    const blocks = queryDatasetTool.format!(result);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('page_size 100');
  });

  it('describes an unknown field as an error that lists the fields, never as a 400', () => {
    expect(queryDatasetTool.description).not.toMatch(/\b400\b/);
    expect(queryDatasetTool.input.shape.fields.description).not.toMatch(/\b400\b/);
    expect(queryDatasetTool.input.shape.fields.description).toContain('listing every field');
  });

  /**
   * Live, `fields=record_calendar_year` on debt_to_penny reports a total-count
   * of 34 against 8,433 records: a selection returns its distinct combinations.
   */
  it('says a field selection returns distinct rows, and what total_count then counts', () => {
    expect(queryDatasetTool.input.shape.fields.description).toMatch(/distinct combination/);
    expect(queryDatasetTool.output.shape.total_count.description).toMatch(/distinct combination/);
  });

  it('describes the leading slash as optional and a sort field as one fields must include', () => {
    const { endpoint, sort } = queryDatasetTool.input.shape;
    expect(endpoint.description).toContain('The leading slash is optional.');
    expect(endpoint.description).not.toContain('Include the leading slash');
    expect(sort.description).toContain('the API sorts only by fields it returns');
  });

  it('says a filter value cannot contain a comma, and declares that refusal under invalid_filter', () => {
    const value = queryDatasetTool.input.shape.filters.unwrap().element.shape.value;
    expect(value.description).toContain('A value cannot contain a comma');
    const invalidFilter = queryDatasetTool.errors?.find((e) => e.reason === 'invalid_filter');
    expect(invalidFilter?.when).toMatch(/comma/);
    expect(invalidFilter?.when).toMatch(/before any request/);
  });

  /**
   * `content[]` is read through a real Markdown parse and compared with the
   * values `structuredContent` carries — a client renders the text, so the
   * rendered value is the one that has to match.
   */
  describe('content[] read-back', () => {
    type Result = Parameters<NonNullable<typeof queryDatasetTool.format>>[0];
    const base = {
      endpoint: '/v2/accounting/od/debt_to_penny',
      total_count: 2,
      total_pages: 1,
      page_number: 1,
      page_size: 100,
      field_labels: { record_date: 'Record Date', tot_pub_debt_out_amt: 'Total Public Debt' },
    } satisfies Omit<Result, 'data'>;

    function render(result: Result): string {
      return contentText(queryDatasetTool.format!(result));
    }

    it('reads every cell back as the row value, in its own column', () => {
      const data = [
        { record_date: '2026-05-01', tot_pub_debt_out_amt: '36000000000000.00' },
        { record_date: '2026-04-30', tot_pub_debt_out_amt: '35990000000000.00' },
      ];
      const [table] = readTables(render({ ...base, data }));

      expect(table?.rows).toEqual(data.map((row) => [row.record_date, row.tot_pub_debt_out_amt]));
    });

    it('reads a hostile cell and header back exactly, in their own column', () => {
      const field = 'x|y *z*';
      const data = [{ record_date: '2026-05-01', [field]: HOSTILE_VALUE }];
      const [table] = readTables(
        render({
          ...base,
          data,
          field_labels: { record_date: 'Record Date', [field]: HOSTILE_VALUE },
        }),
      );

      expect(table?.header).toEqual(['Record Date (record_date)', `${HOSTILE_VALUE} (${field})`]);
      expect(table?.rows).toEqual([['2026-05-01', HOSTILE_VALUE]]);
    });

    /**
     * Callers pass field names back in `fields`, `filters`, and `sort`, and
     * `structuredContent` keys every row by them — so the header names each
     * field, beside the label upstream gives it.
     */
    it('names each field beside its label in the header', () => {
      const data = [{ record_date: '2026-05-01', tot_pub_debt_out_amt: '36000000000000.00' }];
      const [table] = readTables(render({ ...base, data }));

      expect(table?.header).toEqual([
        'Record Date (record_date)',
        'Total Public Debt (tot_pub_debt_out_amt)',
      ]);
    });

    /** Live, the 1993-04-01 debt record carries `debt_held_public_amt: "null"`. */
    it('reads a "null" cell back as "null", the value structuredContent carries', () => {
      const data = [
        { record_date: '1993-04-01', debt_held_public_amt: 'null' },
        { record_date: '1993-04-02', debt_held_public_amt: '' },
      ];
      const [table] = readTables(
        render({
          ...base,
          data,
          field_labels: {
            record_date: 'Record Date',
            debt_held_public_amt: 'Debt Held by the Public',
          },
        }),
      );

      expect(table?.rows).toEqual(data.map((row) => [row.record_date, row.debt_held_public_amt]));
    });

    it('names a field alone when upstream gives it no label of its own', () => {
      const data = [{ record_date: '2026-05-01', src_line_nbr: '1' }];
      const [table] = readTables(
        render({ ...base, data, field_labels: { record_date: 'Record Date' } }),
      );

      expect(table?.header).toEqual(['Record Date (record_date)', 'src_line_nbr']);
    });

    it('lists the fields of an empty page, which carries field_labels and no rows', () => {
      const text = render({ ...base, data: [], total_count: 0 });
      const [table] = readTables(text);

      expect(text).toContain('No rows returned');
      expect(table).toEqual({
        header: ['Record Date (record_date)', 'Total Public Debt (tot_pub_debt_out_amt)'],
        rows: [],
      });
    });

    it('reads a backtick-bearing endpoint and filter back as whole code spans', () => {
      const endpoint = '/v1/x`y';
      const filter = 'country:eq:Cote D`Ivoire';
      const [first] = readParagraphs(
        render({ ...base, endpoint, applied_filters: filter, data: [] }),
      );

      expect(first).toContain(`Endpoint:⟦strong_close⟧ ⟦code_inline:${endpoint}⟧`);
      expect(first).toContain(`Filter:⟦strong_close⟧ ⟦code_inline:${filter}⟧`);
    });

    it('reads the notice back as structuredContent carries it, caller text included', async () => {
      vi.mocked(getFiscalDataService).mockReturnValue({
        fetchPage: vi.fn().mockResolvedValue(makeEnvelope([], 0)),
        buildFilterParam: vi.fn().mockReturnValue(''),
      } as unknown as ReturnType<typeof getFiscalDataService>);
      // Raw fragments are refused before catalog lookup.
      const endpoint = `/v9/${HOSTILE_VALUE.replaceAll('#', '%23')}`;

      const result = await runToolContract(queryDatasetTool, { endpoint });
      const notice = (result.structuredContent as { notice: string }).notice;

      expect(notice).toContain(endpoint);
      expect(readBlockquotes(contentText(result.content))).toEqual([notice]);
    });
  });
});

/**
 * The service module is mocked above for the handler-level tests; this block
 * puts the real service back behind the accessor and stubs only `fetch`, so the
 * 404 classification, its probe, and the fetch deadline run as in production.
 */
describe('rejected and stalled queries through the real service, on both surfaces', () => {
  const DEBT = '/v2/accounting/od/debt_to_penny';
  const PROBE_URL = probeUrl(DEBT);
  const DEBT_FIELDS = [
    'record_date',
    'debt_held_public_amt',
    'intragov_hold_amt',
    'tot_pub_debt_out_amt',
  ];
  const INVALID_FIELD_HINT =
    'Replace each unknown name with one of the field names this error lists for the endpoint.';

  type ErrorEnvelope = {
    error: {
      code: number;
      message: string;
      data: { reason?: string; retryable?: boolean; recovery?: { hint?: string } };
    };
  };

  /** Every query 404s, as the API answers a rejected one; the probe gets `probe()`. */
  function stubUpstream(probe: () => Response) {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: Parameters<typeof fetch>[0]) =>
        Promise.resolve(String(input) === PROBE_URL ? probe() : notFoundText()),
      ),
    );
  }

  beforeEach(async () => {
    const { FiscalDataService } = await vi.importActual<
      typeof import('@/services/fiscal-data/fiscal-data-service.js')
    >('@/services/fiscal-data/fiscal-data-service.js');
    vi.mocked(getFiscalDataService).mockReturnValue(new FiscalDataService());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ['auctions_query', 'treasury_securities_auctions_v2'],
    ['upcoming_auctions', 'upcoming_auctions_v2'],
    ['frn_daily_indexes', 'frn_daily_indexes_v2'],
    ['tips_cpi_data_summary', 'tips_cpi_data_summary_v2'],
    ['tips_cpi_data_detail', 'tips_cpi_data_detail_v2'],
  ])('preserves the requested %s path and names its successor', async (legacy, replacement) => {
    const endpoint = `/v1/accounting/od/${legacy}`;
    const successor = `/v1/accounting/od/${replacement}`;
    const fetchMock = vi.fn((_input: Parameters<typeof fetch>[0]) =>
      Promise.resolve(jsonOk(envelopeBody([], 0, ['cusip']))),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await runToolContract(queryDatasetTool, { endpoint: endpoint.slice(1) });
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).pathname).toBe(
      `/services/api/fiscal_service${endpoint}`,
    );
    expect(result.structuredContent).toMatchObject({
      endpoint,
      notice: expect.stringContaining('No rows matched'),
    });
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain(successor);
    expect(readBlockquotes(contentText(result.content)).join(' ')).toContain(successor);
    if (legacy === 'tips_cpi_data_detail') expect(notice).toContain('2026-12-01');

    const current = await runToolContract(queryDatasetTool, { endpoint: successor });
    expect(contentText(current.content)).not.toContain('superseded');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => notFoundText()),
    );
    const missing = await runToolContract(queryDatasetTool, { endpoint });
    const { error } = missing.structuredContent as ErrorEnvelope;
    expect(error.data.reason).toBe('invalid_endpoint');
    expect(error.data.recovery?.hint).toContain(successor);
    expect(contentText(missing.content)).toContain(successor);
  });

  it('lists every field of a 114-field endpoint with the replace-the-name hint', async () => {
    const fields = Array.from({ length: 114 }, (_, i) => `field_${String(i + 1).padStart(3, '0')}`);
    stubUpstream(() => labelsOk(fields));

    const result = await runToolContract(queryDatasetTool, {
      endpoint: DEBT,
      fields: ['nope'],
      page_size: 1,
    });

    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as ErrorEnvelope;
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_field', recovery: { hint: INVALID_FIELD_HINT } },
    });
    expect(error.message).toContain('"nope"');
    expect(error.message).toContain(`114 fields: ${fields.join(', ')}.`);
    const text = contentText(result.content);
    expect(text).toContain(`114 fields: ${fields.join(', ')}.`);
    expect(text).toContain(`Recovery: ${INVALID_FIELD_HINT}`);
    expect(text).toContain('reason invalid_field');
  });

  it.each<[string, JsonRpcErrorCode, z.input<typeof queryDatasetTool.input>, () => Response]>([
    [
      'invalid_endpoint',
      JsonRpcErrorCode.NotFound,
      { endpoint: DEBT, fields: ['record_date'] },
      notFoundText,
    ],
    [
      'page_out_of_range',
      JsonRpcErrorCode.ValidationError,
      { endpoint: DEBT, fields: ['record_date'], page_number: 2 },
      () => labelsOk(DEBT_FIELDS),
    ],
    [
      'page_out_of_range',
      JsonRpcErrorCode.ValidationError,
      { endpoint: DEBT, page_number: 2 },
      () => labelsOk(DEBT_FIELDS),
    ],
    [
      'invalid_filter',
      JsonRpcErrorCode.ValidationError,
      { endpoint: DEBT, filters: [{ field: 'record_date', operator: 'gte', value: '2024-01-01' }] },
      () => labelsOk(DEBT_FIELDS),
    ],
    [
      'sort_field_not_selected',
      JsonRpcErrorCode.ValidationError,
      { endpoint: DEBT, fields: ['record_date'], sort: '-tot_pub_debt_out_amt' },
      () => labelsOk(DEBT_FIELDS),
    ],
  ])('reroutes the probe verdict %s with its declared hint', async (reason, code, input, probe) => {
    stubUpstream(probe);

    const result = await runToolContract(queryDatasetTool, input);

    const hint = queryDatasetTool.errors?.find((entry) => entry.reason === reason)?.recovery;
    const { error } = result.structuredContent as ErrorEnvelope;
    expect(error).toMatchObject({ code, data: { reason, recovery: { hint } } });
    // The framework renders a `Recovery:` line only when the message lacks the hint.
    const text = contentText(result.content);
    expect(text).toContain(String(hint));
    expect(text).toContain(`reason ${reason}`);
  });

  it('passes a probe that cannot answer through as a retryable ServiceUnavailable, never a missing endpoint', async () => {
    vi.useFakeTimers();
    stubUpstream(
      () =>
        new Response('<!DOCTYPE html><html></html>', {
          status: 503,
          headers: { 'content-type': 'text/html' },
        }),
    );

    const pending = runToolContract(queryDatasetTool, {
      endpoint: DEBT,
      fields: ['record_date'],
      page_size: 1,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await pending;

    const { error } = result.structuredContent as ErrorEnvelope;
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: true },
    });
    expect(error.data.reason).toBeUndefined();
    expect(error.message).toContain(`rejected the query on endpoint "${DEBT}"`);
    const text = contentText(result.content);
    expect(text).toContain(`rejected the query on endpoint "${DEBT}"`);
    expect(text).toContain('retryable');
  });

  it('retries a 404 on a fields-only page-1 query whose every name exists, blaming no filter', async () => {
    vi.useFakeTimers();
    stubUpstream(() => labelsOk(DEBT_FIELDS));

    const pending = runToolContract(queryDatasetTool, {
      endpoint: DEBT,
      fields: ['record_date'],
      page_size: 1,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await pending;

    const { error } = result.structuredContent as ErrorEnvelope;
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: true },
    });
    expect(error.data.reason).toBeUndefined();
    expect(error.message).toContain(`endpoint "${DEBT}" whose every field name exists`);
    expect(error.message).toContain('failed after 4 attempts');
    const text = contentText(result.content);
    expect(text).toContain(`endpoint "${DEBT}" whose every field name exists`);
    expect(text).not.toContain('filter or sort');
    expect(text).toContain('retryable');
  });

  it('sends the trimmed selection to the normalized path and echoes that path on both surfaces', async () => {
    const fetchMock = vi.fn((_input: Parameters<typeof fetch>[0]) =>
      Promise.resolve(
        jsonOk(envelopeBody([{ record_date: '2024-01-02', tot_pub_debt_out_amt: '1.00' }])),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await runToolContract(queryDatasetTool, {
      endpoint: ' v2/accounting/od/debt_to_penny ',
      fields: [' record_date', 'tot_pub_debt_out_amt '],
      filters: [{ field: 'record_date ', operator: 'gte', value: '2024-01-01' }],
      sort: 'record_date, -tot_pub_debt_out_amt',
    });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.pathname).toBe(`/services/api/fiscal_service${DEBT}`);
    expect(url.searchParams.get('fields')).toBe('record_date,tot_pub_debt_out_amt');
    expect(url.searchParams.get('filter')).toBe('record_date:gte:2024-01-01');
    expect(url.searchParams.get('sort')).toBe('record_date,-tot_pub_debt_out_amt');
    const payload = result.structuredContent as { endpoint: string; applied_filters?: string };
    expect(payload).toMatchObject({
      endpoint: DEBT,
      applied_filters: 'record_date:gte:2024-01-01',
    });
    // A catalogued path once normalized: no off-catalog notice on either surface.
    expect(payload).not.toHaveProperty('notice');
    const text = contentText(result.content);
    expect(readParagraphs(text)[0]).toContain(`⟦code_inline:${DEBT}⟧`);
    expect(text).not.toContain('not found in the local catalog');
  });

  it.each<[string, z.input<typeof queryDatasetTool.input>['filters'], string, string]>([
    [
      'a single value',
      [{ field: 'tot_pub_debt_out_amt', operator: 'gt', value: '1,000' }],
      'tot_pub_debt_out_amt',
      '1,000',
    ],
    [
      'an "in" member, under its trimmed field name',
      [{ field: ' country ', operator: 'in', value: ['Japan', 'Korea, South'] }],
      'country',
      'Korea, South',
    ],
  ])(
    'sends no request for %s holding a comma, and says why on both surfaces',
    async (_label, filters, field, value) => {
      const fetchMock = vi.fn((_input: Parameters<typeof fetch>[0]) =>
        Promise.resolve(jsonOk(envelopeBody([]))),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(queryDatasetTool, { endpoint: DEBT, filters });

      expect(fetchMock).not.toHaveBeenCalled();
      const message = `Filter value "${value}" for field "${field}" contains a comma; the API reads a comma inside a value as the start of another condition, so no value can contain one.`;
      // The contract's one invalid_filter hint, comma first.
      const hint = String(
        queryDatasetTool.errors?.find((entry) => entry.reason === 'invalid_filter')?.recovery,
      );
      const { error } = result.structuredContent as ErrorEnvelope;
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message,
        data: { reason: 'invalid_filter', recovery: { hint } },
      });
      const paragraphs = readParagraphs(contentText(result.content));
      expect(paragraphs).toContain(`Error: ${message}`);
      expect(paragraphs).toContain(`Recovery: ${hint}`);
      expect(contentText(result.content)).toContain('reason invalid_filter');
    },
  );

  /**
   * The legacy 400 route names the unknown field but lists none, so the hint
   * has to say where the field names are rather than point at a list.
   */
  it('gives the 400 route a hint that says where the field names are', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'Invalid Query Param',
              message: "Invalid query parameter: Field 'nope' does not exist.",
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
        ),
      ),
    );

    const result = await runToolContract(queryDatasetTool, { endpoint: DEBT, fields: ['nope'] });

    const { error } = result.structuredContent as ErrorEnvelope;
    const hint = String(error.data.recovery?.hint);
    expect(error.data.reason).toBe('invalid_field');
    expect(hint).not.toBe(INVALID_FIELD_HINT);
    expect(hint).toContain('page_size 1');
    expect(contentText(result.content)).toContain(`Recovery: ${hint}`);
  });

  it('settles a request that never answers at the 50 s fetch budget', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        hang(init),
      ),
    );

    let settled = false;
    const pending = runToolContract(queryDatasetTool, { endpoint: DEBT, page_size: 1 }).finally(
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(49_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);

    const result = await pending;
    const { error } = result.structuredContent as ErrorEnvelope;
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded' },
    });
    expect(contentText(result.content)).toContain(error.message);
  });

  describe('503 numeric filter type-mismatch classification (#34)', () => {
    const DEBT_DATA_TYPES: Record<string, string> = {
      record_date: 'DATE',
      debt_held_public_amt: 'CURRENCY',
      intragov_hold_amt: 'CURRENCY',
      tot_pub_debt_out_amt: 'CURRENCY',
      src_line_nbr: 'INTEGER',
      record_fiscal_year: 'YEAR',
      record_fiscal_quarter: 'QUARTER',
      record_calendar_year: 'YEAR',
      record_calendar_quarter: 'QUARTER',
      record_calendar_month: 'MONTH',
      record_calendar_day: 'DAY',
    };

    function stub503NumericProbe(
      endpoint: string,
      dataTypes: Record<string, string>,
      probeResponse?: () => Response,
    ) {
      const targetProbe = probeUrl(endpoint);
      const fetchMock = vi.fn((input: Parameters<typeof fetch>[0]) => {
        if (String(input) === targetProbe) {
          if (probeResponse) return Promise.resolve(probeResponse());
          const fields = Object.keys(dataTypes);
          return Promise.resolve(
            jsonOk(
              JSON.stringify({
                data: [Object.fromEntries(fields.map((f) => [f, 'null']))],
                meta: {
                  count: 1,
                  labels: Object.fromEntries(fields.map((f) => [f, f])),
                  dataTypes,
                  dataFormats: {},
                  'total-count': 8459,
                  'total-pages': 8459,
                },
                links: { self: '', first: null, prev: null, next: null, last: null },
              }),
            ),
          );
        }
        return Promise.resolve(htmlPage(503));
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('surfaces CURRENCY mismatch with its type-specific hint on both surfaces in 2 requests', async () => {
      const fetchMock = stub503NumericProbe(DEBT, DEBT_DATA_TYPES);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: DEBT,
        filters: [{ field: 'tot_pub_debt_out_amt', operator: 'gt', value: 'abc' }],
        page_size: 1,
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as ErrorEnvelope;
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_filter',
          endpoint: DEBT,
          field: 'tot_pub_debt_out_amt',
          value: 'abc',
          expectedType: 'CURRENCY',
        },
      });
      const hint = String(error.data.recovery?.hint);
      expect(hint).toContain('tot_pub_debt_out_amt');
      expect(hint).toContain('CURRENCY');
      expect(hint).not.toContain('one filter at a time');
      const text = contentText(result.content);
      expect(text).toContain(error.message);
      expect(text).toContain(`Recovery: ${hint}`);
      expect(text).toContain('reason invalid_filter');
    });

    it('surfaces INTEGER mismatch and bad "in" members with integer-specific hints in 2 requests', async () => {
      const fetchMock = stub503NumericProbe(DEBT, DEBT_DATA_TYPES);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: DEBT,
        filters: [{ field: 'src_line_nbr', operator: 'in', value: ['1', '1.5'] }],
        page_size: 1,
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const { error } = result.structuredContent as ErrorEnvelope;
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_filter',
          field: 'src_line_nbr',
          value: '1.5',
          expectedType: 'INTEGER',
        },
      });
      const hint = String(error.data.recovery?.hint);
      expect(hint).toMatch(/integer/i);
      expect(contentText(result.content)).toContain(`Recovery: ${hint}`);
    });

    it('keeps a genuine 503 outage retryable as ServiceUnavailable rather than invalid_filter', async () => {
      vi.useFakeTimers();
      stub503NumericProbe(DEBT, DEBT_DATA_TYPES, () => htmlPage(503));

      const pending = runToolContract(queryDatasetTool, {
        endpoint: DEBT,
        filters: [{ field: 'tot_pub_debt_out_amt', operator: 'gt', value: 'abc' }],
        page_size: 1,
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const result = await pending;

      const { error } = result.structuredContent as ErrorEnvelope;
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { retryable: true },
      });
      expect(error.data.reason).toBeUndefined();
      expect(contentText(result.content)).toContain('retryable');
    });
  });

  describe('normalized queries and staged windows', () => {
    beforeEach(() => vi.mocked(getCanvasBridge).mockReturnValue(undefined));
    const endpoint = OFF_CATALOG_ENDPOINT;
    const definition: Parameters<typeof runToolContract>[0] = queryDatasetTool;
    function pages(total: number) {
      const request = vi.fn(async (url: string) => {
        const n = Number(new URL(url).searchParams.get('page[number]'));
        return jsonOk(envelopeBody([{ n: String(n) }], total, ['n']));
      });
      vi.stubGlobal('fetch', request);
      return request;
    }
    it('returns a complete ordinary page if staging is disabled', async () => {
      pages(3);
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        page_size: 1,
        canvas_id: 'yes',
      });
      expect(r.structuredContent).toMatchObject({ data: [{ n: '1' }], total_count: 3 });
      expect(contentText(r.content)).toContain('no table was created');
    });
    it.each(['?', '#x', '?x=1', '#'])(
      'refuses endpoint suffix %s before a request',
      async (suffix) => {
        const request = pages(1);
        const r = await runToolContract(definition, { path: DEBT + suffix });
        expect(r.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_endpoint' } },
        });
        expect(contentText(r.content)).toContain('filters');
        expect(request).not.toHaveBeenCalled();
      },
    );
    it('combines a full URL alias, CSV fields, eq lists and singleton null', async () => {
      const request = pages(1);
      const r = await runToolContract(definition, {
        path: `https://api.fiscaldata.treasury.gov/services/api/fiscal_service${DEBT}/`,
        fields: 'record_date,src_line_nbr',
        filters: [
          { field: 'src_line_nbr', operator: 'eq', value: ['1', '2'] },
          { field: 'record_date', operator: 'eq', value: ['null'] },
        ],
      });
      expect(r.structuredContent).toMatchObject({
        endpoint: DEBT,
        applied_filters: 'src_line_nbr:in:(1,2),record_date:eq:null',
      });
      expect(contentText(r.content)).toContain('src_line_nbr:in:(1,2)');
      expect(request).toHaveBeenCalledTimes(1);
    });
    it.each(['gt', 'gte', 'lt', 'lte'] as const)('rejects ambiguous %s lists', async (operator) => {
      const request = pages(1);
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        filters: [{ field: 'amount', operator, value: ['1', '2'] }],
      });
      expect(r.structuredContent).toMatchObject({ error: { data: { reason: 'invalid_filter' } } });
      expect(contentText(r.content)).toContain(operator);
      expect(request).not.toHaveBeenCalled();
    });
    it.each([404, 503])('repairs projected DATE filters before classifying %i', async (status) => {
      const request = vi
        .fn()
        .mockResolvedValueOnce(status === 404 ? notFoundText() : htmlPage(503))
        .mockResolvedValueOnce(jsonOk(JSON.stringify(makeEnvelope([]))))
        .mockResolvedValueOnce(
          jsonOk(envelopeBody([{ tot_pub_debt_out_amt: '5' }], 2, ['tot_pub_debt_out_amt'])),
        );
      vi.stubGlobal('fetch', request);
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        fields: ['tot_pub_debt_out_amt'],
        page_number: 2,
        page_size: 1,
        filters: [{ field: 'record_date', operator: 'gte', value: '2025-7-31' }],
      });
      expect(r.structuredContent).toMatchObject({ applied_filters: 'record_date:gte:2025-07-31' });
      expect(contentText(r.content)).toContain('2025-07-31');
      expect(new URL(request.mock.calls[2]?.[0]).searchParams.get('filter')).toBe(
        'record_date:gte:2025-07-31',
      );
      expect(request).toHaveBeenCalledTimes(3);
    });
    it.each(['DATE', 'CURRENCY9', 'CURRENCY1', 'CURRENCY3', 'PERCENTAGE_PRECISE'])(
      'identifies the bad second %s member on 503',
      async (type) => {
        const probe = makeEnvelope([]);
        probe.meta.dataTypes = { record_date: type };
        const request = vi
          .fn()
          .mockResolvedValueOnce(htmlPage(503))
          .mockResolvedValueOnce(jsonOk(JSON.stringify(probe)))
          .mockResolvedValue(jsonOk(envelopeBody([])));
        vi.stubGlobal('fetch', request);
        const r = await runToolContract(queryDatasetTool, {
          endpoint,
          filters: [
            {
              field: 'record_date',
              operator: 'eq',
              value: [type === 'DATE' ? '2025-01-01' : '1', 'abc'],
            },
          ],
        });
        expect(r.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_filter', field: 'record_date', value: 'abc' } },
        });
        expect(contentText(r.content)).toContain('abc');
        if (type === 'DATE')
          expect((r.structuredContent as ErrorEnvelope).error.data.recovery?.hint).toContain(
            'YYYY-MM-DD',
          );
        expect(request).toHaveBeenCalledTimes(2);
      },
    );
    it.each([
      [6, 9, 5],
      [5, 3, 2],
    ])('stages %i pages up to the last and previews none', async (page_count, total, count) => {
      const register = useBridge('df_QRYDS_00005');
      const request = pages(total);
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        page_size: 1,
        page_number: 2,
        page_count,
        preview: 0,
        canvas_id: 'yes',
      });
      expect(r.structuredContent).toMatchObject({
        data: [],
        shown: 0,
        cap: 0,
        truncated: true,
        total_count: total,
        canvas_id: 'df_QRYDS_00005',
      });
      expect(contentText(r.content)).not.toContain('No rows returned');
      expect(contentText(r.content)).toContain('df_QRYDS_00005');
      if (page_count === 6) expect(contentText(r.content)).toContain('page_number: 7');
      expect(request).toHaveBeenCalledTimes(count);
      expect(register).toHaveBeenCalledTimes(1);
      expect(register).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          rows: Array.from({ length: count }, (_, i) => ({ n: String(i + 2) })),
          queryParams: expect.objectContaining({ page_number: 2, page_count: count }),
        }),
      );
    });
    it('uses equality for a parenthesized singleton and refuses a lossy list', async () => {
      const request = pages(1);
      const country = 'Cambodia (Khmer)';
      const rates = '/v1/accounting/od/rates_of_exchange';
      const r = await runToolContract(queryDatasetTool, {
        endpoint: rates,
        filters: [{ field: 'country', operator: 'in', value: [country] }],
      });
      expect(r.structuredContent).toMatchObject({ applied_filters: 'country:eq:Cambodia (Khmer)' });
      for (const operator of ['eq', 'in'] as const) {
        const rejected = await runToolContract(queryDatasetTool, {
          endpoint: rates,
          filters: [{ field: 'country', operator, value: ['Japan', country] }],
        });
        expect(rejected.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_filter' } },
        });
        expect(contentText(rejected.content)).toContain('separate');
      }
      expect(request).toHaveBeenCalledTimes(1);
    });
    it('warns that a selection can add amounts together', () => {
      const description = queryDatasetTool.input.shape.fields.description;
      expect(description).toContain('adds up the amounts');
      expect(description).toContain('classification_id');
    });
    // Treasury strips one leading "(" and trailing ")" from each member. Interior parentheses survive.
    it.each([
      ['Maritime Guaranteed Loan (Title XI) Fund'],
      ['Interest on Treasury Debt Securities (Gross):'],
      ['Change in Balance of Uncollected Funds (closing balance $0'],
    ])('keeps %s in a list Treasury matches whole', async (label) => {
      const request = pages(1);
      const r = await runToolContract(queryDatasetTool, {
        endpoint: '/v1/accounting/mts/mts_table_6c',
        filters: [
          { field: 'classification_desc', operator: 'in', value: [label, 'Federal Funds'] },
        ],
      });
      expect(r.structuredContent).toMatchObject({
        applied_filters: `classification_desc:in:(${label},Federal Funds)`,
      });
      expect(contentText(r.content)).toContain(`classification_desc:in:(${label},Federal Funds)`);
      expect(request).toHaveBeenCalledTimes(1);
    });
    it.each(['(08)020X4444', '(Off-Budget)', 'Public Issues (Accrual Basis)'])(
      'refuses a list holding %s, whose edge parenthesis Treasury strips',
      async (label) => {
        const request = pages(1);
        const r = await runToolContract(queryDatasetTool, {
          endpoint,
          filters: [{ field: 'n', operator: 'in', value: ['Federal Funds', label] }],
        });
        expect(r.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_filter', field: 'n', value: label } },
        });
        expect(contentText(r.content)).toContain('separate eq');
        expect(request).not.toHaveBeenCalled();
      },
    );
    it.each([
      ['//v2/accounting/od/debt_to_penny', DEBT],
      ['/v2//accounting/od/debt_to_penny//', DEBT],
      [
        'https://api.fiscaldata.treasury.gov/services/api/fiscal_service//v2/accounting/od/debt_to_penny',
        DEBT,
      ],
    ])('reads the repeated slashes in %s as one', async (raw, path) => {
      const request = pages(1);
      const r = await runToolContract(queryDatasetTool, { endpoint: raw });
      expect(r.structuredContent).toMatchObject({ endpoint: path });
      expect(contentText(r.content)).toContain(`\`${path}\``);
      expect(new URL(String(request.mock.calls[0]?.[0])).pathname).toBe(
        `/services/api/fiscal_service${path}`,
      );
    });
    it.each([
      '',
      '/',
      '..',
      '../../dtg/metadata',
      '/v2/../../../dtg/metadata',
      '/%2E%2e/%2e%2e/dtg/metadata',
      'https://example.com/v2/accounting/od/debt_to_penny',
      'https://api.fiscaldata.treasury.gov/services/api/fiscal_service_x/v2/accounting/od/debt_to_penny',
    ])('says what an endpoint must be when given "%s"', async (raw) => {
      const request = pages(1);
      const r = await runToolContract(queryDatasetTool, { endpoint: raw });
      expect(r.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_endpoint' } },
      });
      const text = contentText(r.content);
      expect(text).toContain('/v2/accounting/od/debt_to_penny');
      expect(text).toContain('treasury_list_datasets');
      expect(text).not.toContain('page_size');
      expect(request).not.toHaveBeenCalled();
    });
    it('refuses previews when no table can be delivered', async () => {
      const request = pages(1);
      for (const args of [{ preview: 0 }, { page_count: 2, canvas_id: 'yes' }]) {
        const r = await runToolContract(queryDatasetTool, { endpoint, ...args });
        expect(r.structuredContent).toMatchObject({
          error: { data: { reason: 'staging_required' } },
        });
        expect(contentText(r.content)).toContain('canvas_id');
      }
      expect(request).not.toHaveBeenCalled();
      const register = useBridge('df_QRYDS_00006').mockResolvedValueOnce(undefined);
      const r = await runToolContract(queryDatasetTool, { endpoint, preview: 0, canvas_id: 'yes' });
      expect(register).toHaveBeenCalledOnce();
      expect(r.structuredContent).toMatchObject({ error: { data: { reason: 'staging_failed' } } });
      expect(contentText(r.content)).toContain('Retry');
    });
    it('does not stage an empty window or call it a preview', async () => {
      const register = useBridge('df_QRYDS_00005');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonOk(envelopeBody([], 0, ['n']))),
      );
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        page_count: 2,
        preview: 0,
        canvas_id: 'yes',
      });
      expect(r.structuredContent).toMatchObject({ data: [], total_count: 0 });
      expect(r.structuredContent).not.toHaveProperty('truncated');
      expect(contentText(r.content)).toContain('No rows matched');
      expect(register).not.toHaveBeenCalled();
    });
    it('shares a deadline across later pages and does not stage on timeout', async () => {
      vi.useFakeTimers();
      const register = useBridge('df_QRYDS_00005');
      const request = pages(4).mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 50_001);
        return jsonOk(envelopeBody([{ n: '1' }], 4, ['n']));
      });
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        page_size: 1,
        page_count: 4,
        canvas_id: 'yes',
      });
      expect(r.structuredContent).toMatchObject({
        error: { data: { reason: 'retry_deadline_exceeded' } },
      });
      expect(request).toHaveBeenCalledOnce();
      expect(register).not.toHaveBeenCalled();
    });
    it('never registers a partial window', async () => {
      const register = useBridge('df_QRYDS_00005');
      const request = pages(4)
        .mockResolvedValueOnce(jsonOk(envelopeBody([{ n: '1' }], 4, ['n'])))
        .mockResolvedValueOnce(notFoundText())
        .mockResolvedValueOnce(labelsOk(['n']));
      const r = await runToolContract(queryDatasetTool, {
        endpoint,
        page_size: 1,
        page_count: 4,
        canvas_id: 'yes',
      });
      expect(request).toHaveBeenCalledTimes(3);
      expect(r.isError).toBe(true);
      expect(register).not.toHaveBeenCalled();
    });
  });

  describe('DATE filter normalization and validation (#35)', () => {
    function jsonEnvelopeWithTypes(
      rows: Record<string, string>[],
      dataTypes: Record<string, string>,
      totalCount = rows.length,
    ): Response {
      const fields = Object.keys(dataTypes);
      return jsonOk(
        JSON.stringify({
          data: rows,
          meta: {
            count: rows.length,
            labels: Object.fromEntries(fields.map((f) => [f, f])),
            dataTypes,
            dataFormats: {},
            'total-count': totalCount,
            'total-pages': totalCount === 0 ? 0 : Math.max(1, Math.ceil(totalCount / 100)),
          },
          links: { self: '', first: null, prev: null, next: null, last: null },
        }),
      );
    }

    it.each<[string, string, z.input<typeof queryDatasetTool.input>['filters'], string, string]>([
      [
        'relative prose date',
        DEBT,
        [{ field: 'record_date', operator: 'gte', value: 'yesterday' }],
        'record_date',
        'yesterday',
      ],
      [
        'impossible calendar date',
        DEBT,
        [{ field: 'record_date', operator: 'eq', value: '2026-02-30' }],
        'record_date',
        '2026-02-30',
      ],
      [
        'non-leap Feb 29',
        DEBT,
        [{ field: 'record_date', operator: 'eq', value: '2025-02-29' }],
        'record_date',
        '2025-02-29',
      ],
      [
        'partial year',
        DEBT,
        [{ field: 'record_date', operator: 'gte', value: '2025' }],
        'record_date',
        '2025',
      ],
      [
        'partial year-month',
        DEBT,
        [{ field: 'record_date', operator: 'lte', value: '2025-07' }],
        'record_date',
        '2025-07',
      ],
      [
        'slash format',
        DEBT,
        [{ field: 'record_date', operator: 'eq', value: '2026/05/28' }],
        'record_date',
        '2026/05/28',
      ],
      [
        'ISO timestamp',
        DEBT,
        [{ field: 'record_date', operator: 'gte', value: '2026-05-28T00:00:00Z' }],
        'record_date',
        '2026-05-28T00:00:00Z',
      ],
      [
        'invalid member in "in" list',
        DEBT,
        [{ field: 'record_date', operator: 'in', value: ['2025-07-03', 'yesterday'] }],
        'record_date',
        'yesterday',
      ],
      [
        'non-record_date catalog DATE field',
        '/v1/accounting/od/rates_of_exchange',
        [{ field: 'effective_date', operator: 'eq', value: '05/28/2026' }],
        'effective_date',
        '05/28/2026',
      ],
    ])(
      'rejects catalog DATE filter %s pre-flight in 0 requests on both surfaces',
      async (_label, endpoint, filters, field, badValue) => {
        const fetchMock = vi.fn(() => Promise.resolve(jsonOk(envelopeBody([]))));
        vi.stubGlobal('fetch', fetchMock);

        const result = await runToolContract(queryDatasetTool, {
          endpoint,
          fields: ['tot_pub_debt_out_amt'],
          filters,
        });

        expect(fetchMock).not.toHaveBeenCalled();
        expect(result.isError).toBe(true);
        const { error } = result.structuredContent as ErrorEnvelope;
        expect(error).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'invalid_filter', endpoint, field, value: badValue },
        });
        expect(error.message).toContain(badValue);
        expect(error.message).toContain(field);
        expect(error.message).toContain('YYYY-MM-DD');
        const hint = String(error.data.recovery?.hint);
        expect(hint).toContain(field);
        expect(hint).toContain('YYYY-MM-DD');
        const text = contentText(result.content);
        expect(text).toContain(error.message);
        expect(text).toContain(`Recovery: ${hint}`);
        expect(text).toContain('reason invalid_filter');
      },
    );

    it('normalizes unpadded and trimmed catalog DATE filters (including leap day and "in") in 1 request and records normalized provenance', async () => {
      const registerDataframe = useBridge('df_QRYDS_00099');
      const fetchMock = vi.fn((_input: Parameters<typeof fetch>[0]) =>
        Promise.resolve(
          jsonEnvelopeWithTypes(
            [{ record_date: '2024-02-29', tot_pub_debt_out_amt: '34470000000000.00' }],
            { record_date: 'DATE', tot_pub_debt_out_amt: 'CURRENCY' },
          ),
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: DEBT,
        filters: [
          { field: 'record_date', operator: 'lte', value: ' 2026-5-28 ' },
          { field: 'record_date', operator: 'in', value: ['2024-2-29', '2025-7-3'] },
        ],
        canvas_id: 'stage-it',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
      const expectedFilter = 'record_date:lte:2026-05-28,record_date:in:(2024-02-29,2025-07-03)';
      expect(url.searchParams.get('filter')).toBe(expectedFilter);
      const payload = result.structuredContent as { applied_filters?: string };
      expect(payload.applied_filters).toBe(expectedFilter);
      expect(contentText(result.content)).toContain(expectedFilter);
      expect(registerDataframe).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          queryParams: expect.objectContaining({
            filters: [
              { field: 'record_date', operator: 'lte', value: '2026-05-28' },
              { field: 'record_date', operator: 'in', value: ['2024-02-29', '2025-07-03'] },
            ],
          }),
        }),
      );
    });

    it('preserves eq:null on catalog DATE fields and keeps comma refusal before date refusal', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve(
          jsonEnvelopeWithTypes([], { record_date: 'DATE', tot_pub_debt_out_amt: 'CURRENCY' }, 0),
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      // eq:null is allowed on DATE columns
      const nullResult = await runToolContract(queryDatasetTool, {
        endpoint: DEBT,
        filters: [{ field: 'record_date', operator: 'eq', value: 'null' }],
      });
      expect(nullResult.isError).toBeFalsy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((nullResult.structuredContent as { applied_filters?: string }).applied_filters).toBe(
        'record_date:eq:null',
      );

      // Comma inside a DATE value still triggers the exact pre-flight comma refusal (0 requests).
      fetchMock.mockClear();
      const commaResult = await runToolContract(queryDatasetTool, {
        endpoint: DEBT,
        filters: [{ field: 'record_date', operator: 'eq', value: '2026-05-28,src_line_nbr:eq:1' }],
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(commaResult.isError).toBe(true);
      const { error } = commaResult.structuredContent as ErrorEnvelope;
      expect(error.message).toContain('contains a comma');
      expect(error.data.reason).toBe('invalid_filter');
    });

    it('rejects an off-catalog DATE filter via meta.dataTypes after 1 request instead of returning silent empty rows', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve(jsonEnvelopeWithTypes([], { record_date: 'DATE', amount: 'CURRENCY' }, 0)),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: OFF_CATALOG_ENDPOINT,
        filters: [{ field: 'record_date', operator: 'gte', value: 'yesterday' }],
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as ErrorEnvelope;
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_filter',
          endpoint: OFF_CATALOG_ENDPOINT,
          field: 'record_date',
          value: 'yesterday',
        },
      });
      expect(error.message).toContain('YYYY-MM-DD');
      expect(contentText(result.content)).toContain(String(error.data.recovery?.hint));
    });

    it('re-fetches an off-catalog unpadded DATE filter once (2 requests) and updates applied_filters and staging provenance', async () => {
      const registerDataframe = useBridge('df_QRYDS_00100');
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonEnvelopeWithTypes([], { record_date: 'DATE', amount: 'CURRENCY' }, 0),
        )
        .mockResolvedValueOnce(
          jsonEnvelopeWithTypes(
            [{ record_date: '2026-05-28', amount: '123.45' }],
            { record_date: 'DATE', amount: 'CURRENCY' },
            1,
          ),
        );
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: OFF_CATALOG_ENDPOINT,
        filters: [{ field: 'record_date', operator: 'eq', value: '2026-5-28' }],
        canvas_id: 'stage-it',
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('filter')).toBe(
        'record_date:eq:2026-5-28',
      );
      expect(new URL(String(fetchMock.mock.calls[1]?.[0])).searchParams.get('filter')).toBe(
        'record_date:eq:2026-05-28',
      );
      const payload = result.structuredContent as {
        data: Record<string, string>[];
        applied_filters?: string;
      };
      expect(payload.data).toEqual([{ record_date: '2026-05-28', amount: '123.45' }]);
      expect(payload.applied_filters).toBe('record_date:eq:2026-05-28');
      expect(contentText(result.content)).toContain('record_date:eq:2026-05-28');
      expect(registerDataframe).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          queryParams: expect.objectContaining({
            filters: [{ field: 'record_date', operator: 'eq', value: '2026-05-28' }],
          }),
        }),
      );
    });

    it('sends only 1 request for an already-normalized off-catalog DATE filter', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve(
          jsonEnvelopeWithTypes(
            [{ record_date: '2026-05-28', amount: '123.45' }],
            { record_date: 'DATE', amount: 'CURRENCY' },
            1,
          ),
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: OFF_CATALOG_ENDPOINT,
        filters: [{ field: 'record_date', operator: 'eq', value: '2026-05-28' }],
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.isError).toBeFalsy();
    });

    it('handles an unlisted DATE field on a curated-subset catalog endpoint via meta.dataTypes', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonEnvelopeWithTypes([], { dated_date: 'DATE' }, 0))
        .mockResolvedValueOnce(
          jsonEnvelopeWithTypes([{ dated_date: '2026-05-28' }], { dated_date: 'DATE' }, 1),
        );
      vi.stubGlobal('fetch', fetchMock);

      const result = await runToolContract(queryDatasetTool, {
        endpoint: '/v1/accounting/od/auctions_query',
        filters: [{ field: 'dated_date', operator: 'eq', value: '2026-5-28' }],
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect((result.structuredContent as { applied_filters?: string }).applied_filters).toBe(
        'dated_date:eq:2026-05-28',
      );
    });

    it('probes meta.dataTypes when fields omits an off-catalog filtered DATE column, normalizing unpadded dates and rejecting invalid ones', async () => {
      // Unpadded off-catalog DATE omitted from fields: initial (0 rows, dataTypes only has selected col) -> bare probe -> normalized re-fetch.
      const unpaddedMock = vi
        .fn((_input: Parameters<typeof fetch>[0]) =>
          Promise.resolve(jsonEnvelopeWithTypes([], { debt_outstanding_amt: 'CURRENCY' }, 0)),
        )
        .mockResolvedValueOnce(jsonEnvelopeWithTypes([], { debt_outstanding_amt: 'CURRENCY' }, 0))
        .mockResolvedValueOnce(
          jsonEnvelopeWithTypes(
            [{ record_date: '2024-09-30', debt_outstanding_amt: '35464673929171.69' }],
            { record_date: 'DATE', debt_outstanding_amt: 'CURRENCY' },
            1,
          ),
        )
        .mockResolvedValueOnce(
          jsonEnvelopeWithTypes(
            [{ debt_outstanding_amt: '35464673929171.69' }],
            { debt_outstanding_amt: 'CURRENCY' },
            1,
          ),
        );
      vi.stubGlobal('fetch', unpaddedMock);

      const okResult = await runToolContract(queryDatasetTool, {
        endpoint: OFF_CATALOG_ENDPOINT,
        fields: ['debt_outstanding_amt'],
        filters: [{ field: 'record_date', operator: 'eq', value: '2024-9-30' }],
      });

      expect(unpaddedMock).toHaveBeenCalledTimes(3);
      expect(okResult.isError).toBeFalsy();
      expect(
        (okResult.structuredContent as { data: Record<string, string>[]; applied_filters?: string })
          .applied_filters,
      ).toBe('record_date:eq:2024-09-30');
      expect((okResult.structuredContent as { data: Record<string, string>[] }).data).toEqual([
        { debt_outstanding_amt: '35464673929171.69' },
      ]);

      // Invalid off-catalog DATE omitted from fields: initial -> bare probe reveals DATE -> invalid_filter (2 requests).
      const invalidMock = vi
        .fn()
        .mockResolvedValueOnce(jsonEnvelopeWithTypes([], { debt_outstanding_amt: 'CURRENCY' }, 0))
        .mockResolvedValueOnce(
          jsonEnvelopeWithTypes(
            [{ record_date: '2024-09-30', debt_outstanding_amt: '35464673929171.69' }],
            { record_date: 'DATE', debt_outstanding_amt: 'CURRENCY' },
            1,
          ),
        );
      vi.stubGlobal('fetch', invalidMock);

      const errResult = await runToolContract(queryDatasetTool, {
        endpoint: OFF_CATALOG_ENDPOINT,
        fields: ['debt_outstanding_amt'],
        filters: [{ field: 'record_date', operator: 'eq', value: '2026-02-30' }],
      });

      expect(invalidMock).toHaveBeenCalledTimes(2);
      expect(errResult.isError).toBe(true);
      expect((errResult.structuredContent as ErrorEnvelope).error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_filter', field: 'record_date', value: '2026-02-30' },
      });

      // Already-padded valid YYYY-MM-DD off-catalog DATE omitted from fields: 1 request only (no extra probe).
      const paddedMock = vi.fn(() =>
        Promise.resolve(
          jsonEnvelopeWithTypes(
            [{ debt_outstanding_amt: '35464673929171.69' }],
            { debt_outstanding_amt: 'CURRENCY' },
            1,
          ),
        ),
      );
      vi.stubGlobal('fetch', paddedMock);

      const paddedResult = await runToolContract(queryDatasetTool, {
        endpoint: OFF_CATALOG_ENDPOINT,
        fields: ['debt_outstanding_amt'],
        filters: [{ field: 'record_date', operator: 'eq', value: '2024-09-30' }],
      });
      expect(paddedMock).toHaveBeenCalledTimes(1);
      expect(paddedResult.isError).toBeFalsy();
    });
  });
});

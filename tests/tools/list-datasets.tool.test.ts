/**
 * @fileoverview Tests for treasury_list_datasets tool.
 * @module tests/tools/list-datasets.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { listDatasetsTool } from '@/mcp-server/tools/definitions/list-datasets.tool.js';
import { DATASETS } from '@/services/fiscal-data/datasets.js';

describe('listDatasetsTool', () => {
  it('publishes current auction paths, history guidance, cadence and units', () => {
    const entry = (name: string) => DATASETS.find((d) => d.endpoint.endsWith(`/${name}`));
    expect(entry('treasury_securities_auctions_v2')?.fields.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'grand_total_par_awarded',
        'comp_auction_close_date',
        'floating_rate',
        'inflation_protected',
      ]),
    );
    expect(entry('upcoming_auctions_v2')?.description).toContain('comp_auction_close_date');
    expect(entry('tips_cpi_data_detail')?.description).toContain('2026-12-01');
    expect(entry('mts_receipts_outlays_deficit_surplus')?.description).toContain('millions');
  });

  it('documents statement and debt conventions', () => {
    const entry = (name: string) => DATASETS.find((d) => d.endpoint.endsWith(`/${name}`));
    expect(entry('treasury_offset_program')?.update_cadence).toBe('Monthly');
    expect(entry('debt_to_penny')?.description).toContain('2005-03-30');
    expect(entry('operating_cash_balance')?.description).toContain(
      'Treasury General Account (TGA) Closing Balance',
    );
    expect(entry('mts_table_1')?.description).toContain('positive');
    expect(entry('mts_table_5')?.description).toContain('"null"');
    expect(entry('operating_cash_balance')?.description).toContain(
      'deposits_withdrawals_operating_cash',
    );
    expect(entry('upcoming_auctions_v2')?.description).toContain('treasury_securities_auctions_v2');
    for (const name of ['mts_table_1', 'mts_table_4', 'mts_table_5']) {
      expect(entry(name)?.description).toContain('dollars');
      expect(entry(name)?.description).toContain('2015-03-31');
      expect(entry(name)?.description).toContain('hierarchy');
    }
  });

  it('matches single letters as whole words', async () => {
    const r = await runToolContract(listDatasetsTool, { search: 'I bond rate' });
    expect(r.structuredContent).toMatchObject({ total: 1 });
    expect(JSON.stringify(r.content)).toContain('/i_bonds_interest_rates');
  });
  it('pages an unfiltered directory and counts all matches', async () => {
    const ctx = createMockContext();
    const input = listDatasetsTool.input.parse({});
    const result = await listDatasetsTool.handler(input, ctx);

    expect(result.datasets).toHaveLength(25);
    expect(result.total).toBe(DATASETS.length);
    const first = result.datasets[0];
    expect(first).toHaveProperty('endpoint');
    expect(first).toHaveProperty('name');
    expect(first).toHaveProperty('description');
    expect(first).toHaveProperty('category');
    expect(first).not.toHaveProperty('fields');
    expect(first).toHaveProperty('field_count');
    expect(first).toHaveProperty('update_cadence');
  });

  it('filters by category', async () => {
    const ctx = createMockContext();
    const input = listDatasetsTool.input.parse({ category: 'debt' });
    const result = await listDatasetsTool.handler(input, ctx);

    expect(result.datasets.length).toBeGreaterThan(0);
    for (const ds of result.datasets) {
      expect(ds.category).toBe('debt');
    }
  });

  it('filters by search keyword (case-insensitive)', async () => {
    const ctx = createMockContext();
    const input = listDatasetsTool.input.parse({ search: 'debt' });
    const result = await listDatasetsTool.handler(input, ctx);

    expect(result.datasets.map((d) => d.endpoint)).toContain('/v2/accounting/od/debt_to_penny');
    expect(result.total).toBeGreaterThanOrEqual(result.datasets.length);
  });

  it('returns empty array for search with no matches', async () => {
    const ctx = createMockContext();
    const input = listDatasetsTool.input.parse({ search: 'xyzzy_no_match_12345' });
    const result = await listDatasetsTool.handler(input, ctx);

    expect(result.datasets).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it.each([
    ['gifts', 'gift_contributions'],
    ['debt limit', 'debt_subject_to_limit'],
    ['debt subject to limit', 'mspd_table_2'],
    ['buybacks', 'buybacks_operations'],
    ['gold', 'gold_reserve'],
    ['unclaimed money', 'tma_unclaimed_money'],
    ['bid to cover', 'treasury_securities_auctions_v2'],
    ['bid_to_cover_ratio', 'treasury_securities_auctions_v2'],
    ['DUTIES, customs', 'mts_table_4'],
    ['tariff', 'mts_table_4'],
    ['results auction', 'treasury_securities_auctions_v2'],
    ['tax', 'mts_table_4'],
    ['corporate income taxes', 'mts_table_4'],
    ['federal revenue', 'mts_table_4'],
    ['federal spending', 'mts_table_5'],
    ['publicly held debt', 'debt_to_penny'],
    ['Daily Treasury Statement', 'deposits_withdrawals_operating_cash'],
    ['daily treasury statement debt limit', 'debt_subject_to_limit'],
    ['monthly treasury statement table 9', 'mts_table_9'],
    ['Monthly Statement of the Public Debt', 'mspd_table_1'],
    ['treasuries', 'treasury_securities_auctions_v2'],
    ['customs duty', 'mts_table_4'],
    ['Treasury’s cash balance', 'operating_cash_balance'],
    ['securiti', 'treasury_securities_auctions_v2'],
    ['serie', 'savings_bonds_report'],
  ])('finds %s through both surfaces', async (search, path) => {
    const r = await runToolContract(listDatasetsTool, { search, limit: DATASETS.length });
    expect(JSON.stringify(r.structuredContent)).toContain(`/${path}"`);
    expect(JSON.stringify(r.content)).toContain(`/${path}`);
  });

  it.each(['долг', '国債', '???'])(
    'matches nothing for %s, which holds no word',
    async (search) => {
      const r = await runToolContract(listDatasetsTool, { search });
      expect(r.structuredContent).toMatchObject({
        datasets: [],
        total: 0,
        notice: expect.stringContaining('broader words'),
      });
      expect(JSON.stringify(r.content)).toContain('No matching datasets');
    },
  );

  it('reads a blank search as no search', async () => {
    const r = await runToolContract(listDatasetsTool, { search: '  ' });
    expect(r.structuredContent).toMatchObject({ total: DATASETS.length });
  });

  it.each([
    ['taxes', 'tax'],
    ['securities', 'security'],
    ['agencies', 'agency'],
    ['currencies', 'currency'],
    ['duties', 'duty'],
    ['indexes', 'index'],
    ['classes', 'class'],
    ['balances', 'balance'],
    ['series', 'series'],
  ])('finds the same datasets for %s and %s', async (plural, singular) => {
    const find = async (search: string) => {
      const r = await runToolContract(listDatasetsTool, { search, limit: DATASETS.length });
      return listDatasetsTool.output.parse(r.structuredContent).datasets.map((d) => d.endpoint);
    };
    const found = await find(plural);
    expect(found.length).toBeGreaterThan(0);
    expect(found).toEqual(await find(singular));
  });

  it('preserves order across page boundaries and includes fields by actual page size', async () => {
    const page = async (limit: number, offset: number) => {
      const r = await runToolContract(listDatasetsTool, { limit, offset });
      const payload = listDatasetsTool.output.parse(r.structuredContent);
      const text = JSON.stringify(r.content);
      if (offset + limit < payload.total) {
        expect(r.structuredContent).toHaveProperty('next_offset', offset + limit);
        expect(text).toContain('next_offset');
      } else expect(r.structuredContent).not.toHaveProperty('next_offset');
      for (const d of payload.datasets) {
        expect(text).toContain(d.endpoint);
        expect(text).toContain(`Field count:** ${d.field_count}`);
        if (payload.datasets.length <= 10) {
          expect(d.fields).toHaveLength(d.field_count);
          for (const field of d.fields ?? []) expect(text).toContain(`\`${field.name}\``);
        } else {
          expect(d.fields).toBeUndefined();
          expect(text).toContain('Fields omitted');
          expect(r.structuredContent).toHaveProperty('notice', expect.stringContaining('limit'));
        }
      }
      return payload.datasets.map((d) => d.endpoint);
    };
    const first = await page(10, 0);
    expect(first).toEqual((await page(11, 0)).slice(0, 10));
    const paths = [];
    for (let i = 0; i < DATASETS.length; i += 25) paths.push(...(await page(25, i)));
    expect(new Set(paths).size).toBe(DATASETS.length);
    expect(await page(11, DATASETS.length - 8)).toEqual(paths.slice(-8));
    const empty = await runToolContract(listDatasetsTool, { offset: DATASETS.length });
    expect(empty.structuredContent).toMatchObject({
      datasets: [],
      total: DATASETS.length,
      notice: expect.stringContaining('Offset'),
    });
    expect(JSON.stringify(empty.content)).toContain('Empty page');
  });

  it('combines category with search, distinguishing no matches from an invalid page', async () => {
    const r = await runToolContract(listDatasetsTool, { category: 'debt', search: 'gold' });
    expect(r.structuredContent).toMatchObject({
      total: 0,
      notice: expect.stringContaining('securities'),
    });
    expect(JSON.stringify(r.content)).toContain('broader');
    for (const input of [{ limit: 0 }, { offset: -1 }, { limit: 2.5 }]) {
      expect((await runToolContract(listDatasetsTool, input)).isError).toBe(true);
    }
  });

  it('formats output completely', () => {
    const result = {
      total: 1,
      datasets: [
        {
          endpoint: '/v2/accounting/od/debt_to_penny',
          name: 'Debt to the Penny',
          description: 'Daily national debt data.',
          category: 'debt',
          update_cadence: 'Daily',
          field_count: 2,
          fields: [
            { name: 'record_date', label: 'Record Date', type: 'DATE' },
            { name: 'tot_pub_debt_out_amt', label: 'Total Public Debt', type: 'CURRENCY' },
          ],
        },
      ],
    };
    const blocks = listDatasetsTool.format!(result);
    expect(blocks[0]?.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Debt to the Penny');
    expect(text).toContain('/v2/accounting/od/debt_to_penny');
    expect(text).toContain('record_date');
    expect(text).toContain('Daily');
  });

  /**
   * The API answers an unknown name with a 404, never a 400, and the server
   * turns that into an error listing every field the endpoint has — the route
   * to field names for an endpoint this catalog does not carry.
   */
  it('describes what a mistyped field returns, not an HTTP status the API no longer sends', () => {
    expect(listDatasetsTool.description).not.toMatch(/\b400\b/);
    expect(listDatasetsTool.description).toContain('lists every field');
  });

  it('formats empty result', () => {
    const result = { total: 0, datasets: [] };
    const blocks = listDatasetsTool.format!(result);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('No matching datasets');
  });

  /**
   * The catalog is what a caller copies an endpoint path and a field name out
   * of before calling treasury_query_dataset, so its own shape is a contract
   * independent of whether the values resolve upstream. Whether they resolve is
   * `bun run verify:catalog` — that one needs the network.
   */
  describe('catalog contract', () => {
    it('publishes one entry per endpoint, with no path repeated', () => {
      const paths = DATASETS.map((d) => d.endpoint);
      expect(new Set(paths).size).toBe(paths.length);
    });

    it('publishes endpoint paths in the versioned, leading-slash form query_dataset takes', () => {
      for (const dataset of DATASETS) {
        expect(dataset.endpoint).toMatch(/^\/v[12](?:\/[a-z0-9_]+){2,}$/);
      }
    });

    it('publishes field names in the form the fields= and filter= params accept', () => {
      for (const dataset of DATASETS) {
        expect(dataset.fields.length).toBeGreaterThan(0);
        for (const field of dataset.fields) {
          expect(field.name).toMatch(/^[a-z][a-z0-9_]*$/);
          expect(field.label.trim()).not.toBe('');
          expect(field.type.trim()).not.toBe('');
        }
      }
    });

    it('never repeats a field name within an entry', () => {
      for (const dataset of DATASETS) {
        const names = dataset.fields.map((f) => f.name);
        expect(new Set(names).size).toBe(names.length);
      }
    });

    it('uses the actual date columns even on endpoints without record_date', () => {
      const detail = DATASETS.find((d) => d.endpoint.endsWith('/tips_cpi_data_detail_v2'));
      expect(detail?.fields.map((f) => f.name)).toContain('index_date');
      expect(detail?.fields.map((f) => f.name)).not.toContain('record_date');
      expect(
        DATASETS.find((d) => d.endpoint.endsWith('/debt_to_penny'))?.fields.map((f) => f.name),
      ).toContain('record_date');
    });

    it('assigns every entry a category the input enum accepts', async () => {
      const ctx = createMockContext();
      const categories = [...new Set(DATASETS.map((d) => d.category))];

      for (const category of categories) {
        const result = await listDatasetsTool.handler(
          listDatasetsTool.input.parse({ category }),
          ctx,
        );
        expect(result.total).toBeGreaterThan(0);
      }
      expect(
        categories.reduce((n, c) => n + DATASETS.filter((d) => d.category === c).length, 0),
      ).toBe(DATASETS.length);
    });

    it('renders every entry with its endpoint and every field name it publishes', () => {
      for (const dataset of DATASETS) {
        const result = { total: 1, datasets: [{ ...dataset, field_count: dataset.fields.length }] };
        const text = (listDatasetsTool.format!(result)[0] as { text: string }).text;
        expect(text).toContain(dataset.endpoint);
        expect([...text.matchAll(/`([a-z][a-z0-9_]*)`/g)].map((match) => match[1])).toEqual(
          dataset.fields.map((field) => field.name),
        );
      }
    });
  });
});

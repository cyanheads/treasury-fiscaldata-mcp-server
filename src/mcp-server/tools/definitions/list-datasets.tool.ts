/**
 * @fileoverview Browse the bundled directory of Treasury Fiscal Data endpoints
 * with field names, descriptions, and update cadence. No upstream network
 * calls — serves from a static catalog bundled with the server.
 * @module mcp-server/tools/definitions/list-datasets
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { markdownValue, quotedNotice } from '@/mcp-server/tools/markdown-encoding.js';
import { DATASETS, isCurated } from '@/services/fiscal-data/datasets.js';

const categories = [
  'debt',
  'interest_rates',
  'exchange_rates',
  'revenue_spending',
  'savings_bonds',
  'securities',
  'other',
] as const;

/** Fold a plural to its singular. Queries and catalog text fold alike, so a stem need not be a word. */
function singular(word: string) {
  if (word.length <= 3 || !word.endsWith('s') || word.endsWith('ss')) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  return word.slice(0, /(?:x|ss|ch|sh)es$/.test(word) ? -2 : -1);
}

function words(value: string) {
  const text = value.toLowerCase().replace(/['’]s\b/g, '');
  return text.match(/[a-z0-9]+/g) ?? [];
}

/** Keep each published word beside its singular, since "securiti" starts "securities" but not "security". */
function indexed(value: string) {
  return words(value).flatMap((word) => [word, singular(word)]);
}

/** Publications a path abbreviates and its table name leaves out. */
const publications = new Map([
  ['dts', 'Daily Treasury Statement'],
  ['mts', 'Monthly Treasury Statement'],
  ['mspd', 'Monthly Statement of the Public Debt'],
  ['tb', 'Treasury Bulletin'],
]);

// Index only bundled text. Caller-supplied words are never cached.
const index = DATASETS.map((dataset) => {
  const publication = publications.get(dataset.endpoint.split('/')[3] ?? '') ?? '';
  const title = indexed(`${dataset.name} ${dataset.endpoint} ${publication}`);
  const terms = [
    ...new Set([
      ...title,
      ...indexed(dataset.description),
      ...dataset.fields.flatMap((f) => indexed(`${f.name} ${f.label}`)),
    ]),
  ];
  return { dataset, title, terms };
});

function matches(needles: string[], terms: string[]) {
  return needles.every((needle) =>
    terms.some((term) => (needle.length === 1 ? term === needle : term.startsWith(needle))),
  );
}

export const listDatasetsTool = tool('treasury_list_datasets', {
  title: 'List Treasury Fiscal Data Datasets',
  description:
    'Browse the bundled US Treasury Fiscal Data directory by category or search. Each entry is an endpoint with a description, update cadence and field count. Use limit 10 or less to see every field on the page. Pass a path directly to treasury_query_dataset even when absent from the directory. An unknown field fails with an error that lists every field the endpoint has.',
  annotations: { readOnlyHint: true, idempotentHint: true },

  enrichment: {
    next_offset: z
      .number()
      .optional()
      .describe('Offset for the next page, present only when more endpoints match.'),
    notice: z
      .string()
      .optional()
      .describe('How to retrieve field details, page through matches or refine an empty search.'),
  },
  enrichmentTrailer: { notice: { render: quotedNotice } },

  input: z.object({
    limit: z
      .number()
      .int()
      .positive()
      .default(25)
      .describe('Endpoints per page. Pages with at most 10 endpoints include full field lists.'),
    offset: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe('Number of matching endpoints to skip, starting at zero.'),
    category: z
      .enum(categories)
      .optional()
      .describe('Restrict matches to this category. Omit to search all categories.'),
    search: z
      .string()
      .optional()
      .describe(
        'Match every word in any order across names, descriptions, endpoint paths and field names and labels. Matches prefixes without regard to case or punctuation. Single letters match whole words.',
      ),
  }),

  output: z.object({
    datasets: z
      .array(
        z
          .object({
            endpoint: z
              .string()
              .describe(
                'Endpoint path to pass to treasury_query_dataset (e.g., "/v2/accounting/od/debt_to_penny"). Include the leading slash.',
              ),
            name: z.string().describe('Human-readable dataset name.'),
            description: z.string().describe('What this dataset contains and when it is updated.'),
            category: z
              .string()
              .describe(
                'Broad category: debt, interest_rates, exchange_rates, revenue_spending, savings_bonds, securities, other.',
              ),
            field_count: z.number().describe('Number of fields available on this endpoint.'),
            fields: z
              .array(
                z
                  .object({
                    name: z
                      .string()
                      .describe('Field name as used in fields= and filter= parameters.'),
                    label: z.string().describe('Human-readable label.'),
                    type: z
                      .string()
                      .describe(
                        'Data type (DATE, CURRENCY, PERCENTAGE, STRING, INTEGER, NUMBER, etc.).',
                      ),
                  })
                  .describe('One field available on this endpoint.'),
              )
              .optional()
              .describe(
                'All fields on this endpoint, present when the page contains at most 10 entries.',
              ),
            update_cadence: z
              .string()
              .describe('How often the data is updated (e.g., "Daily", "Monthly", "Quarterly").'),
          })
          .describe('One dataset entry.'),
      )
      .describe('Matching datasets.'),
    total: z.number().describe('Total matching endpoints before pagination.'),
  }),

  handler(input, ctx) {
    const needles = [...new Set(words(input.search ?? '').map(singular))];
    // Text in another script yields no word to look for. It matches nothing, not everything.
    const unsearchable = Boolean(input.search?.trim()) && !needles.length;
    const curated = [];
    const primary = [];
    const other = [];
    for (const { dataset, title, terms } of index) {
      if (input.category && input.category !== dataset.category) continue;
      if (unsearchable || !matches(needles, terms)) continue;
      if (isCurated(dataset.endpoint)) curated.push(dataset);
      else if (matches(needles, title)) primary.push(dataset);
      else other.push(dataset);
    }
    const results = [...curated, ...primary, ...other];
    const page = results.slice(input.offset, input.offset + input.limit);
    const details = page.length <= 10;
    const next = input.offset + page.length;
    const notices = [];
    if (!results.length)
      notices.push(`Try fewer or broader words. Categories: ${categories.join(', ')}.`);
    else if (!page.length)
      notices.push('Offset is past the last match. Lower offset or start at zero.');
    if (!details)
      notices.push(
        'Fields omitted. Set limit to 10 or less or narrow your search for field lists.',
      );
    if (next < results.length) ctx.enrich({ next_offset: next });
    if (notices.length) ctx.enrich.notice(notices.join(' '));
    return {
      datasets: page.map(({ fields, ...entry }) => ({
        ...entry,
        field_count: fields.length,
        ...(details && { fields }),
      })),
      total: results.length,
    };
  },

  format: (result) => {
    if (result.datasets.length === 0) {
      return [
        {
          type: 'text',
          text: result.total
            ? `Empty page. ${result.total} matching datasets.`
            : 'No matching datasets.',
        },
      ];
    }
    const lines: string[] = [`**${result.total} dataset(s):**\n`];
    for (const ds of result.datasets) {
      lines.push(`### ${markdownValue(ds.name)}`);
      lines.push(`**Endpoint:** \`${ds.endpoint}\``);
      lines.push(
        `**Category:** ${markdownValue(ds.category)} | **Updated:** ${markdownValue(ds.update_cadence)} | **Field count:** ${ds.field_count}`,
      );
      lines.push(markdownValue(ds.description));
      if (ds.fields) {
        const fieldList = ds.fields
          .map((f) => `\`${f.name}\` (${markdownValue(f.type)}) — ${markdownValue(f.label)}`)
          .join(', ');
        lines.push(`**Fields:** ${fieldList}`);
      }
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n').trimEnd() }];
  },
});

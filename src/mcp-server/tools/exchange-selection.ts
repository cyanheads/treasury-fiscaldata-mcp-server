/**
 * @fileoverview Fetch eligible exchange rows and diagnose missing countries before collapsing or staging.
 * @module mcp-server/tools/exchange-selection
 */
import type { TypedFail } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import type { FilterCondition } from '@/services/fiscal-data/types.js';
import type { EndpointFetcher } from './endpoint-fetcher.js';
import { publishedName } from './published-name.js';

/**
 * Rows per request. This is the API's ceiling, not a preference — `page[size]`
 * above 10,000 is rejected outright (the 404 every rejected query gets), not
 * clamped, so a larger matched set has to be walked with `page[number]`.
 */
const MAX_PAGE_SIZE = 10_000;

/**
 * Rows a series fetch will walk to across all pages. The published history is
 * ~19,000 rows growing ~700 a year, so a full-range pull already needs a second
 * page; this leaves decades of headroom while bounding the worst case at five
 * sequential upstream calls. When a matched set exceeds it, the response reports
 * what was retrieved rather than the count it did not reach.
 */
export const SERIES_MAX_ROWS = 50_000;

/** Where a caller finds the published spellings. The tool's country_not_found recovery and partial misses share it. */
export const COUNTRY_NAMES_HINT =
  'List the published country names with treasury_query_dataset on /v1/accounting/od/rates_of_exchange with fields ["country"] and no filters.';

function countryFilters(countries: string[]): FilterCondition[] {
  const [first] = countries;
  if (first === undefined) return [];
  return countries.length === 1
    ? [{ field: 'country', operator: 'eq', value: first }]
    : [{ field: 'country', operator: 'in', value: countries }];
}

/** Every series page shares the handler's fetch budget. Projections count distinct combinations. */
async function readRows(
  fetchRates: EndpointFetcher,
  filters: FilterCondition[],
  walk: boolean,
  fields?: string[],
) {
  const fetched: Record<string, string>[] = [];
  let totalCount = 0;
  for (let pageNumber = 1; fetched.length < SERIES_MAX_ROWS; pageNumber++) {
    const page = await fetchRates({
      ...(filters.length && { filters }),
      ...(fields && { fields }),
      sort: '-record_date',
      pageSize: MAX_PAGE_SIZE,
      ...(walk && { pageNumber }),
    });
    totalCount = page.meta['total-count'];
    fetched.push(...page.data);
    if (!walk || page.data.length < MAX_PAGE_SIZE || fetched.length >= totalCount) break;
  }
  return { fetched, totalCount };
}

/**
 * Treasury omits parenthesized names from an in list. Only probe names the
 * historical vocabulary confirms and the completed list lookup missed.
 */
async function recoverParenthesized(
  fetchRates: EndpointFetcher,
  result: Awaited<ReturnType<typeof readRows>>,
  names: string[],
  bounds: FilterCondition[],
  walk: boolean,
  fields?: string[],
) {
  if (result.fetched.length !== result.totalCount) return;
  const present = new Set(result.fetched.map((row) => row.country));
  const missing = names.filter((name) => name.includes('(') && !present.has(name));
  if (!missing.length) return;
  const extras: Awaited<ReturnType<typeof readRows>>[] = [];
  for (const name of missing) {
    extras.push(await readRows(fetchRates, [...countryFilters([name]), ...bounds], walk, fields));
  }
  for (const extra of extras) {
    result.fetched.push(...extra.fetched);
    result.totalCount += extra.totalCount;
  }
  result.fetched.sort((a, b) => (b.record_date ?? '').localeCompare(a.record_date ?? ''));
  if (walk && result.fetched.length > SERIES_MAX_ROWS) result.fetched.length = SERIES_MAX_ROWS;
}

interface SelectionContext {
  fail: TypedFail<'country_not_found' | 'no_data_for_date'>;
  signal: AbortSignal;
}

/**
 * Run a lookup that only explains rows already served. Undefined when the upstream failed it, so
 * that failure cannot discard the answer. Cancellation and a moved schema still end the call.
 */
async function optional<T>(ctx: SelectionContext, lookup: () => Promise<T>) {
  try {
    return await lookup();
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    if (error instanceof McpError && error.data?.reason === 'upstream_schema_changed') throw error;
    return;
  }
}

function unread(names: string[]) {
  return `Treasury did not answer the lookup for ${names.join(', ')}, so nothing is known about ${names.length > 1 ? 'them' : 'it'} from this call. Repeat the call to check.`;
}

/**
 * A spelling match can land on a label Treasury retired. Date it against the newest eligible
 * quarter and offer that quarter's own names, since the caller asked for the latest rate.
 */
async function retiredLabels(
  fetchRates: EndpointFetcher,
  rows: Record<string, string>[],
  resolved: Iterable<string>,
  bounds: FilterCondition[],
  publishedNames: number,
) {
  const listing = await fetchRates({
    fields: ['record_date', 'country'],
    sort: '-record_date',
    pageSize: publishedNames,
    ...(bounds.length && { filters: [...bounds] }),
  });
  const newest = listing.data[0]?.record_date;
  if (!newest) return [];
  const current = new Set(
    listing.data.flatMap((row) => (row.record_date === newest && row.country ? [row.country] : [])),
  );
  return [...resolved].flatMap((name) => {
    const last = rows.find((row) => row.country === name)?.record_date;
    if (!last || last >= newest) return [];
    // More than two share only a common word such as Republic, which points nowhere.
    const { suggestions } = publishedName(name, current);
    const listed =
      suggestions.length && suggestions.length < 3
        ? ` That quarter lists ${suggestions.join(', ')}.`
        : '';
    const quarter = bounds.length ? 'newest eligible quarter' : 'newest quarter';
    return `${name} was last published for ${last}, and the ${quarter} is ${newest}.${listed}`;
  });
}

interface Selection {
  countries: string[];
  date: string | undefined;
  endDate: string | undefined;
  notices: string[];
  series: boolean;
  startDate: string | undefined;
}

/** Distinguish an unknown name from a date miss without one probe per country. */
export async function exchangeSelection(
  fetchRates: EndpointFetcher,
  ctx: SelectionContext,
  query: Selection,
) {
  const { series, date, startDate, endDate, notices } = query;
  let countries = [...new Set(query.countries.filter((name) => name.trim()))];
  const bounds: FilterCondition[] = [];
  if (startDate) bounds.push({ field: 'record_date', operator: 'gte', value: startDate });
  if (endDate) bounds.push({ field: 'record_date', operator: 'lte', value: endDate });
  if (date) bounds.push({ field: 'effective_date', operator: 'lte', value: date });
  // Pick the whole eligible quarter. Filtering only this probe would reintroduce later amendments.
  if (!series && !countries.length) {
    const probe = await fetchRates({
      sort: '-record_date',
      pageSize: 1,
      ...(bounds.length && { filters: [...bounds] }),
    });
    const latest = probe.data[0]?.record_date;
    if (latest) bounds.push({ field: 'record_date', operator: 'eq', value: latest });
  }

  const read = () => readRows(fetchRates, [...countryFilters(countries), ...bounds], series);
  let result = await read();
  if (date && !result.totalCount) {
    const first = await fetchRates({
      fields: ['effective_date'],
      sort: 'effective_date',
      pageSize: 1,
    });
    const lower = first.data[0]?.effective_date;
    if (lower && date < lower)
      throw ctx.fail(
        'no_data_for_date',
        `No exchange rates on ${date}. Treasury's first effective date is ${lower}.`,
        { date, recovery: { hint: `Use date on or after ${lower}.` } },
      );
  }

  function missingNames() {
    const present = new Set(result.fetched.map((row) => row.country));
    return countries.filter((name) => !present.has(name));
  }
  const missing = missingNames();
  if (missing.length && result.fetched.length === result.totalCount) {
    /** With no row in hand these reads are the answer, so their failure is the call's. */
    const lookup = <T>(read: () => Promise<T>) =>
      result.fetched.length ? optional(ctx, read) : read();
    const listing = await lookup(() =>
      fetchRates({ fields: ['country'], pageSize: MAX_PAGE_SIZE }),
    );
    if (!listing) {
      notices.push(unread(missing));
      return { ...result, countries };
    }
    if (listing.data.length < listing.meta['total-count']) {
      notices.push('The published name list was incomplete. Missing names could not be checked.');
      return { ...result, countries };
    }
    const names = new Set(listing.data.flatMap((row) => (row.country ? [row.country] : [])));
    const resolved = new Map<string, string>();
    const unknown: string[] = [];
    for (const name of missing) {
      const { match, suggestions } = publishedName(name, names);
      if (!match)
        unknown.push(suggestions.length ? `${name} (try ${suggestions.join(', ')})` : name);
      else if (match !== name) {
        resolved.set(name, match);
        notices.push(`Resolved country "${name}" to "${match}".`);
      }
    }
    if (unknown.length) {
      const message = `The following countries were not found: ${unknown.join('; ')}.`;
      if (unknown.length === countries.length)
        throw ctx.fail('country_not_found', message, { countries });
      notices.push(message, COUNTRY_NAMES_HINT);
    }
    if (resolved.size) {
      countries = [...new Set(countries.map((name) => resolved.get(name) ?? name))];
      const reread = await lookup(read);
      if (!reread) {
        notices.push(unread(missingNames().filter((name) => names.has(name))));
        return { ...result, countries };
      }
      result = reread;
    }
    if (countries.length > 1) {
      const published = countries.filter((name) => names.has(name));
      const recovered = await lookup(async () => {
        await recoverParenthesized(fetchRates, result, published, bounds, series);
        return true;
      });
      if (!recovered) {
        notices.push(unread(missingNames().filter((name) => names.has(name))));
        return { ...result, countries };
      }
    }
    if (resolved.size && !series) {
      const retired = await optional(ctx, () =>
        retiredLabels(fetchRates, result.fetched, new Set(resolved.values()), bounds, names.size),
      );
      if (retired) notices.push(...retired);
    }
    const absent = missingNames().filter((name) => names.has(name));
    if (absent.length && result.fetched.length === result.totalCount) {
      const fields = ['country', 'record_date', ...(date ? ['effective_date'] : [])];
      const history = await optional(ctx, async () => {
        const walked = await readRows(fetchRates, countryFilters(absent), true, fields);
        if (absent.length > 1)
          await recoverParenthesized(fetchRates, walked, absent, [], true, fields);
        return walked;
      });
      const spans = new Map<string, { first: string; last: string }>();
      for (const row of history?.fetched ?? []) {
        const value = date ? row.effective_date : row.record_date;
        if (!value || !row.country) continue;
        const span = spans.get(row.country);
        if (!span) spans.set(row.country, { first: value, last: value });
        else {
          if (value < span.first) span.first = value;
          if (value > span.last) span.last = value;
        }
      }
      for (const name of absent) {
        const span = spans.get(name);
        const reason = date
          ? `no eligible effective_date on or before ${date}`
          : 'no quarter-end record_date in the requested range';
        notices.push(
          span && history?.fetched.length === history?.totalCount
            ? `${name}: ${reason}. Published dates span ${span.first} to ${span.last}.`
            : `${name}: no rows returned. The date span could not be confirmed.`,
        );
      }
    }
  }
  if (result.fetched.length < result.totalCount) {
    const absent = missingNames();
    if (absent.length)
      notices.push(
        `The following countries are absent from the rows retrieved: ${absent.join(', ')}. Their status is unknown.`,
      );
    notices.push(
      series
        ? `Retrieved ${result.fetched.length} of ${result.totalCount} matching records — paging stops at ${SERIES_MAX_ROWS} rows. Narrow start_date/end_date or countries to reach the remainder.`
        : `Retrieved ${result.fetched.length} of ${result.totalCount} matching records — one page holds at most ${MAX_PAGE_SIZE}. Request fewer countries per call so every one of them is reached.`,
    );
  }
  if (series && !countries.length && !result.totalCount) {
    const [first, last] = await Promise.all(
      ['record_date', '-record_date'].map((sort) =>
        optional(ctx, () => fetchRates({ sort, fields: ['record_date'], pageSize: 1 })),
      ),
    );
    const oldest = first?.data[0]?.record_date;
    const newest = last?.data[0]?.record_date;
    notices.push('No quarter-end record_date matched start_date/end_date.');
    if (oldest && newest) notices.push(`Published dates span ${oldest} to ${newest}.`);
  }
  return { ...result, countries };
}

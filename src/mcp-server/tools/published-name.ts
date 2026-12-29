/**
 * @fileoverview Compare Treasury labels after an exact upstream lookup misses.
 * @module mcp-server/tools/published-name
 */

function words(name: string) {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '')
    .replaceAll('&', ' and ')
    .split(/[\p{P}\s]+/u)
    .filter(Boolean);
}

/** Resolve only a unique full label or a parenthetical abbreviation. Partial overlaps are suggestions. */
export function publishedName(input: string, names: ReadonlySet<string>, abbreviations = false) {
  if (names.has(input)) return { match: input, suggestions: [] };
  const partsOfInput = words(input);
  const tokens = new Set(partsOfInput);
  const key = partsOfInput.join('');
  const matches: string[] = [];
  const suggestions: string[] = [];
  for (const name of names) {
    const parts = words(name);
    const opening = name.lastIndexOf('(');
    const abbreviation =
      abbreviations && opening >= 0 && name.endsWith(')')
        ? words(name.slice(opening + 1, -1)).join('')
        : undefined;
    if (key && (parts.join('') === key || abbreviation === key)) matches.push(name);
    else if (parts.some((word) => tokens.has(word))) suggestions.push(name);
  }
  return matches.length === 1
    ? { match: matches[0], suggestions: [] }
    : { match: undefined, suggestions: matches.length ? matches : suggestions };
}

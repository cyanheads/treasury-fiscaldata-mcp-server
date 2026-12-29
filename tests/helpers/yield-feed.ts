/**
 * @fileoverview Atom feed fixtures with Treasury's observation and maturity fields.
 * @module tests/helpers/yield-feed
 */

/** Encode one observation, retaining decimal strings and explicit OData nulls. */
export function observation(date: string, fields: Record<string, string | null>): string {
  const values = Object.entries(fields).map(([key, value]) =>
    value === null
      ? `<d:${key} m:null="true"/>`
      : `<d:${key} m:type="Edm.Double">${value}</d:${key}>`,
  );
  return `<entry><updated>2026-11-24T08:56:12Z</updated><content type="application/xml"><m:properties><d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE>${values.join('')}</m:properties></content></entry>`;
}

/** One monthly or annual Treasury response. */
export function feed(...entries: string[]): Response {
  return new Response(
    `<feed xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns="http://www.w3.org/2005/Atom">${entries.join('')}</feed>`,
  );
}

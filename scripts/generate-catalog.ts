/**
 * @fileoverview Generate the offline Treasury directory. Keep volatile release dates out of the bundle.
 * @module scripts/generate-catalog
 */
import { writeFile } from 'node:fs/promises';
import { z } from 'zod';

const text = z.string().trim().min(1);
const directory = z
  .array(
    z.object({
      dataset_id: text,
      short_description: text.nullable(),
      update_frequency: text,
      apis: z.array(
        z.object({
          endpoint_txt: z.string().nullable(),
          table_name: text,
          table_description: text.nullable(),
          update_frequency: text,
          last_updated: z.iso.date().nullable(),
          fields: z.array(
            z.object({
              column_name: z.string().regex(/^[a-z][a-z0-9_]*$/),
              pretty_name: text,
              data_type: text,
            }),
          ),
        }),
      ),
    }),
  )
  .min(1);

/** Normalize Treasury's service-relative paths, preserving first occurrence and directory order. */
export function parseDirectory(input: unknown) {
  const seen = new Set<string>();
  return directory.parse(input).flatMap((dataset) =>
    dataset.apis.flatMap((table) => {
      if (!table.endpoint_txt) return [];
      const endpoint = z
        .string()
        .regex(/^\/services\/api\/fiscal_service\/v\d+(?:\/[a-z0-9_]+){2,}$/)
        .parse(table.endpoint_txt)
        .slice('/services/api/fiscal_service'.length);
      if (seen.has(endpoint)) return [];
      seen.add(endpoint);
      const fields = table.fields.map((f) => ({
        name: f.column_name,
        label: f.pretty_name,
        type: f.data_type,
      }));
      if (!fields.length || new Set(fields.map((f) => f.name)).size !== fields.length) {
        throw new Error(`Missing or repeated fields for ${endpoint}`);
      }
      return [
        {
          dataset_id: dataset.dataset_id,
          endpoint,
          name: table.table_name,
          description: text.parse(table.table_description ?? dataset.short_description),
          update_cadence: dataset.update_frequency.includes('Discontinued')
            ? dataset.update_frequency
            : table.update_frequency,
          fields,
          lastUpdated: table.last_updated,
        },
      ];
    }),
  );
}

/** Fetch the live publication dates alongside the schema used for generation. */
export async function readDirectory() {
  const response = await fetch('https://api.fiscaldata.treasury.gov/services/dtg/metadata/', {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Treasury directory returned HTTP ${response.status}`);
  const entries = parseDirectory(await response.json());
  if (!entries.length) throw new Error('Treasury directory contained no endpoint paths.');
  return entries;
}

if (import.meta.main) {
  const entries = await readDirectory();
  const snapshot = entries.map(({ lastUpdated: _, ...entry }) => entry);
  await writeFile(
    new URL('../src/services/fiscal-data/catalog.json', import.meta.url),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
  console.log(
    `Generated ${entries.length} endpoints from ${new Set(entries.map((d) => d.dataset_id)).size} datasets.`,
  );
}

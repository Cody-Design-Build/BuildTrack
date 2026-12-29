// Builds the kit in the browser and saves it. Loaded only when someone presses Download in
// Settings → Document templates, so the kit, fflate and the engine's source stay out of the app's
// first load. Inter's files are the ones the app already serves for its own text.
import cyrillicExt from '@fontsource-variable/inter/files/inter-cyrillic-ext-wght-normal.woff2?url';
import cyrillic from '@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2?url';
import greekExt from '@fontsource-variable/inter/files/inter-greek-ext-wght-normal.woff2?url';
import greek from '@fontsource-variable/inter/files/inter-greek-wght-normal.woff2?url';
import latinExt from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url';
import latin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import vietnamese from '@fontsource-variable/inter/files/inter-vietnamese-wght-normal.woff2?url';
import type { DocumentKind } from '../../core/documents/kinds';
import type { DataSource } from '../../core/documents/data';
import { seed } from '../../seed';
import { STANDARD } from '../standard';
import { STANDARD_PAGES } from '../standard/pages';
import { standardLayouts } from '../../core/documents/package';
import { kitZip } from '.';
import { allSamples } from './samples';

const FONTS: Record<string, string> = {
  'inter-cyrillic-ext-wght-normal.woff2': cyrillicExt,
  'inter-cyrillic-wght-normal.woff2': cyrillic,
  'inter-greek-ext-wght-normal.woff2': greekExt,
  'inter-greek-wght-normal.woff2': greek,
  'inter-latin-ext-wght-normal.woff2': latinExt,
  'inter-latin-wght-normal.woff2': latin,
  'inter-vietnamese-wght-normal.woff2': vietnamese,
};

async function fonts(): Promise<Record<string, Uint8Array>> {
  const entries = await Promise.all(Object.entries(FONTS).map(async ([name, url]) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn't load ${name} (${res.status})`);
    return [name, new Uint8Array(await res.arrayBuffer())] as const;
  }));
  return Object.fromEntries(entries);
}

/**
 * Builds the kit of Standard for these kinds and data sources (the ones that are on) and saves it.
 * `every` is every kind there is: the made-up samples start from kinds that may be off.
 */
export async function downloadKit(company: string, kinds: DocumentKind[], every: DocumentKind[], sources: DataSource[]): Promise<{ name: string; bytes: number; ms: number }> {
  const font = await fonts();
  const started = performance.now();
  const { name, bytes } = kitZip({ company, kinds, sources, samples: allSamples(seed(), every), bundle: { ...STANDARD, pages: STANDARD_PAGES, layouts: standardLayouts() }, fonts: font });
  const ms = performance.now() - started;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return { name, bytes: bytes.length, ms };
}

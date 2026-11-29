// The kit a company downloads from Settings → Document templates: its document templates as files
// to change by hand or with an agent, a guide written from the view's schema, every sample as the
// templates see it, and a preview page that draws them from disk. See layout.ts for where each
// file goes.
import { strFromU8 } from 'fflate';
import type { DocumentKind } from '../../core/documents/kinds';
import type { Bundle } from '../render';
import { documentView } from '../view';
import { guide } from './guide';
import { bundleFiles, fontFiles, KIT, samplePath } from './layout';
import { previewHtml } from './preview';
import type { SampleDocument } from './samples';
import { packZip, type KitFiles } from './zip';

export interface KitInput {
  company: string;
  /** The kinds of document that are on; samples of other kinds are left out. */
  kinds: Pick<DocumentKind, 'id' | 'label' | 'plural'>[];
  samples: SampleDocument[];
  bundle: Bundle;
  /** The bytes of each font the bundle's stylesheet names, by file name. */
  fonts: Record<string, Uint8Array>;
}

/** The kit's folder and zip name: the company's name in lowercase words joined by hyphens. */
export const kitName = (company: string) => `${company.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company'}-documents`;

const FONT_TYPES: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
const dataUrl = (name: string, bytes: Uint8Array) => `data:${FONT_TYPES[name.split('.').pop()!] ?? 'application/octet-stream'};base64,${btoa(strFromU8(bytes, true))}`;

/** Every file of the kit, by its path inside the kit's folder. */
export function kitFiles({ company, kinds, samples: all, bundle, fonts }: KitInput): KitFiles {
  const on = new Set(kinds.map((k) => k.id));
  const samples = all.filter((s) => on.has(s.kind));
  const text = bundleFiles(bundle);
  const assets: Record<string, Uint8Array> = {};
  for (const name of fontFiles(bundle)) {
    if (!fonts[name]) throw new Error(`The kit needs the font ${name}, which the stylesheet names`);
    assets[`${KIT.assets}${name}`] = fonts[name];
  }
  const sampleFiles = Object.fromEntries(samples.map((s) => [samplePath(s), `${JSON.stringify(documentView(s.model), null, 2)}\n`]));
  const preview = previewHtml({ company, kinds, samples, text, assets: Object.fromEntries(Object.entries(assets).map(([path, bytes]) => [path, dataUrl(path, bytes)])) });
  const files: KitFiles = { ...text, ...assets, ...sampleFiles, [KIT.preview]: preview };
  return { [KIT.guide]: guide({ company, kinds, samples, files: [KIT.guide, ...Object.keys(files)] }), ...files };
}

/** The kit as a zip whose one folder is named after the company, and the zip's file name. */
export function kitZip(input: KitInput): { name: string; bytes: Uint8Array } {
  const folder = kitName(input.company);
  const files = kitFiles(input);
  return { name: `${folder}.zip`, bytes: packZip(Object.fromEntries(Object.entries(files).map(([path, content]) => [`${folder}/${path}`, content]))) };
}

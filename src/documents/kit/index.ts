// The kit a company downloads from Settings → Document templates: its document templates as files
// to change by hand or with an agent, a guide written from the view's schema, every sample as the
// templates see it, and a preview page that draws them from disk. See layout.ts for where each
// file goes.
import type { DocumentKind } from '../../core/documents/kinds';
import type { DataSource } from '../../core/documents/data';
import type { Bundle } from '../render';
import { dataUrl } from '../inline';
import { assetType } from '../../core/documents/bundle-check';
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
  /** The data sources the features that are on offer; data pages and blocks for others are left out. */
  sources: Pick<DataSource, 'id' | 'label' | 'about' | 'fields'>[];
  samples: SampleDocument[];
  bundle: Bundle;
  /** The bytes of each font the bundle's stylesheet names, by file name. */
  fonts: Record<string, Uint8Array>;
}

/** The kit's folder and zip name: the company's name in lowercase words joined by hyphens. */
export const kitName = (company: string) => `${company.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company'}-documents`;



/** Every file of the kit, by its path inside the kit's folder. */
export function kitFiles({ company, kinds, sources, samples, bundle, fonts }: KitInput): KitFiles {
  const offered = new Set(sources.map((s) => s.id));
  const pages = bundle.pages && { ...bundle.pages, data: only(bundle.pages.data, offered), blocks: only(bundle.pages.blocks, offered) };
  const assets: Record<string, Uint8Array> = {};
  for (const name of fontFiles(bundle)) {
    if (!fonts[name]) throw new Error(`The kit needs the font ${name}, which the stylesheet names`);
    assets[`${KIT.assets}${name}`] = fonts[name];
  }
  return kitOf({ company, kinds, sources, samples, text: bundleFiles({ ...bundle, pages }), assets });
}

/** A kit of files as they are (a version's own, src/documents/server/bundle.ts): its text files and its images and fonts by path, with the guide, samples and preview written for them. */
export function kitOf({ company, kinds, sources, samples: all, text, assets }: Omit<KitInput, 'bundle' | 'fonts'> & { text: Record<string, string>; assets: Record<string, Uint8Array> }): KitFiles {
  const on = new Set(kinds.map((k) => k.id));
  const samples = all.filter((s) => on.has(s.kind));
  const sampleFiles = Object.fromEntries(samples.map((s) => [samplePath(s), `${JSON.stringify(documentView(s.model), null, 2)}\n`]));
  const preview = previewHtml({ company, kinds, samples, text, assets: Object.fromEntries(Object.entries(assets).map(([path, bytes]) => [path, dataUrl(assetType(path), bytes)])) });
  const files: KitFiles = { ...text, ...assets, ...sampleFiles, [KIT.preview]: preview };
  return { [KIT.guide]: guide({ company, kinds, sources, samples, files: [KIT.guide, ...Object.keys(files)] }), ...files };
}

/** The entries of `list` whose key is in `keep`. */
const only = (list: Record<string, string> | undefined, keep: Set<string>) => list && Object.fromEntries(Object.entries(list).filter(([k]) => keep.has(k)));

/** The kit as a zip whose one folder is named after the company, and the zip's file name. */
export const kitZip = (input: KitInput) => zipKit(input.company, kitFiles(input));

/** A kit's files as a zip whose one folder is named after the company, and the zip's file name. */
export function zipKit(company: string, files: KitFiles): { name: string; bytes: Uint8Array } {
  const folder = kitName(company);
  return { name: `${folder}.zip`, bytes: packZip(Object.fromEntries(Object.entries(files).map(([path, content]) => [`${folder}/${path}`, content]))) };
}

// Where everything is in a kit, relative to its folder. The kit is a bundle laid out as files a
// person or an agent edits: a bundle's document template is documents/document.mustache, each
// partial is documents/<name>.mustache, its stylesheet is theme/style.css, and the files the
// stylesheet uses (Standard's fonts) are in theme/assets/. Uploading a kit reads the same paths.
import type { Bundle } from '../render';

export const KIT = {
  guide: 'GUIDE.md',
  css: 'theme/style.css',
  /** Files the stylesheet uses, named relative to it: url(assets/inter-latin-wght-normal.woff2). */
  assets: 'theme/assets/',
  templates: 'documents/',
  /** The layout every kind uses unless documents/<kind>.mustache exists. */
  layout: 'document',
  samples: 'samples/',
  preview: 'preview.html',
} as const;

export const templatePath = (name: string) => `${KIT.templates}${name}.mustache`;

/** Where a sample's view goes: its kind's folder, named by its id without the kind in front. */
export const samplePath = (s: { id: string; kind: string }) => `${KIT.samples}${s.kind}/${s.id.startsWith(`${s.kind}-`) ? s.id.slice(s.kind.length + 1) : s.id}.json`;

/** Standard's stylesheet names its fonts fonts/<file>, beside it; a kit keeps them in theme/assets/. */
const BUNDLE_FONTS = /url\(fonts\/([^)]+)\)/g;

/** The font files a bundle's stylesheet uses, by file name. */
export const fontFiles = (bundle: Bundle) => [...new Set([...bundle.css.matchAll(BUNDLE_FONTS)].map((m) => m[1]))];

/** A bundle as the text files of a kit: its templates, then its stylesheet. A file keeps the last newline a bundle drops. */
export function bundleFiles(bundle: Bundle): Record<string, string> {
  return {
    [templatePath(KIT.layout)]: `${bundle.document}\n`,
    ...Object.fromEntries(Object.entries(bundle.partials).map(([name, text]) => [templatePath(name), `${text}\n`])),
    [KIT.css]: bundle.css.replace(BUNDLE_FONTS, 'url(assets/$1)'),
  };
}

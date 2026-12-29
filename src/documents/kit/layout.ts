// Where everything is in a kit, relative to its folder. The kit is a bundle laid out as files a
// person or an agent edits: a bundle's document template is documents/document.mustache, each
// partial is documents/<name>.mustache, its stylesheet is theme/style.css, and the files the
// stylesheet uses (Standard's fonts) are in theme/assets/. Pages (src/documents/pages.ts) are
// pages/<name>.md, written in Markdown, drawn in the frame pages/page.mustache with the stylesheet
// theme/pages.css; each data source has a data page, data-pages/<source>.mustache, and a block,
// blocks/<source>.mustache. Package layouts, a document sent with pages around it as one PDF, are
// layouts/<name>.json (src/core/documents/package.ts). Uploading a kit reads the same paths.
import type { Bundle, PageFiles } from '../render';
import { layoutJson } from '../../core/documents/package';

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
  /** Written pages, pages/<name>.md, and the frame every page is drawn in. */
  pages: 'pages/',
  frame: 'pages/page.mustache',
  /** The stylesheet pages and data pages add to theme/style.css. */
  pageCss: 'theme/pages.css',
  /** One layout per data source, data-pages/<source>.mustache, drawn as a page of its own. */
  dataPages: 'data-pages/',
  /** One partial per data source, blocks/<source>.mustache, which a page places with {{block <source>}}. */
  blocks: 'blocks/',
  /** Package layouts, layouts/<name>.json: which kinds of document each is for and its parts in order. */
  packageLayouts: 'layouts/',
} as const;

export const templatePath = (name: string) => `${KIT.templates}${name}.mustache`;
export const pagePath = (name: string) => `${KIT.pages}${name}.md`;
export const dataPagePath = (source: string) => `${KIT.dataPages}${source}.mustache`;
export const blockPath = (source: string) => `${KIT.blocks}${source}.mustache`;
export const layoutPath = (name: string) => `${KIT.packageLayouts}${name}.json`;

/** Where a sample's view goes: its kind's folder, named by its id without the kind in front. */
export const samplePath = (s: { id: string; kind: string }) => `${KIT.samples}${s.kind}/${s.id.startsWith(`${s.kind}-`) ? s.id.slice(s.kind.length + 1) : s.id}.json`;

/** Standard's stylesheet names its fonts fonts/<file>, beside it; a kit keeps them in theme/assets/. */
const BUNDLE_FONTS = /url\(fonts\/([^)]+)\)/g;

/** The font files a bundle's stylesheet uses, by file name. */
export const fontFiles = (bundle: Bundle) => [...new Set([...bundle.css.matchAll(BUNDLE_FONTS)].map((m) => m[1]))];

/** A bundle as the text files of a kit: its templates, then its stylesheet, then its pages and its package layouts when it has them. A template keeps the last newline a bundle drops. */
export function bundleFiles(bundle: Bundle): Record<string, string> {
  return {
    [templatePath(KIT.layout)]: `${bundle.document}\n`,
    ...Object.fromEntries(Object.entries(bundle.partials).map(([name, text]) => [templatePath(name), `${text}\n`])),
    [KIT.css]: bundle.css.replace(BUNDLE_FONTS, 'url(assets/$1)'),
    ...(bundle.pages ? pageFilesOf(bundle.pages) : {}),
    ...Object.fromEntries(Object.values(bundle.layouts ?? {}).map((l) => [layoutPath(l.name), layoutJson(l)])),
  };
}

/** Pages as the text files of a kit. */
function pageFilesOf(p: Partial<PageFiles>): Record<string, string> {
  return {
    ...(p.css !== undefined ? { [KIT.pageCss]: p.css.replace(BUNDLE_FONTS, 'url(assets/$1)') } : {}),
    ...(p.frame !== undefined ? { [KIT.frame]: `${p.frame}\n` } : {}),
    ...Object.fromEntries(Object.entries(p.written ?? {}).map(([name, text]) => [pagePath(name), text])),
    ...Object.fromEntries(Object.entries(p.data ?? {}).map(([id, text]) => [dataPagePath(id), `${text}\n`])),
    ...Object.fromEntries(Object.entries(p.blocks ?? {}).map(([id, text]) => [blockPath(id), `${text}\n`])),
  };
}

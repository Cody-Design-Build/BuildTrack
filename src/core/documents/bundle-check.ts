// The checks a company's document templates pass before BuildTrack keeps or draws them
// (analyseBundle; checkBundle in ./check.ts adds pages' names and links), and where each names a
// file, so the templates can be drawn with those files written in (bundle.ts). A company's bundle is untrusted: it is drawn only in a sandboxed frame with
// scripts off and nothing loading from any address, or by the server with JavaScript off and every
// request refused. These checks don't replace that; they say what's wrong, by file and line, before
// anyone is surprised by a blank field or a missing logo.
//
// Mustache has no strict mode, and a name missing on a list's item quietly prints the outer value
// of the same name, so every name is resolved against the view's schema (VIEW_SCHEMA) at the
// section where it appears: inside a list, only that list's item's fields, and the groups opened
// inside it.
//
// Pages (src/documents/pages.ts) are checked the same way: the frame, data pages and blocks are
// templates like any other, and a written page's Markdown is read as Mustache, its blocks made
// partial calls as the drawing makes them. Their names resolve against the merge fields and the
// data sources, which only the screen knows (the plugins that are on), so they're checked when it
// passes them (`PageCheck`, see ./check.ts); drawing checks everything else.
import Mustache from 'mustache';
import { KIT } from '../../documents/kit/layout';
import { VIEW_SCHEMA } from '../../documents/view';
import { LAYOUT_NAME } from './package';
import { parseLayout } from './layout-check';

import type { BundleProblem } from './problem';

export type { BundleProblem } from './problem';

/** A bundle's files by their path in the kit: text, or a binary file's size. */
export type BundleInput = Record<string, string | { size: number }>;

/** What checking pages' names needs: the schema (merge fields and every source by id), which sources a plugin that's on offers, and Standard's blocks, which a bundle without its own uses. */
export interface PageCheck {
  schema: Schema;
  offered: string[];
  /** Every source any plugin has, on or off. */
  known: string[];
  blocks: Record<string, string>;
}

export const MAX_BUNDLE_FILE = 2 * 1024 * 1024;
export const MAX_BUNDLE = 10 * 1024 * 1024;

/** The images and fonts a bundle may hold, by extension, with their media types. */
export const ASSET_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
};

/** A file's media type, from its path. */
export const assetType = (path: string) => ASSET_TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

/** The kinds of document BuildTrack has: a template named after one is that kind's layout. */
export const BUILT_IN_KINDS = ['proposal', 'change-order', 'invoice', 'bill', 'bid-package'];

const THEME = KIT.css.slice(0, KIT.css.lastIndexOf('/') + 1); // theme/
const LAYOUT = `${KIT.templates}${KIT.layout}.mustache`;

/** Files of a kit that an upload leaves out: the guide, the samples and the preview page are BuildTrack's own, written fresh for every kit. Hidden files and a Mac's __MACOSX folder too. */
export const leftOut = (path: string) =>
  path === KIT.guide || path === KIT.preview || path.startsWith(KIT.samples) || path.split('/').some((p) => p.startsWith('.') || p === '__MACOSX');

/** A file `<folder><name><ext>` directly in the folder, its name lowercase words: the name, else undefined. */
const nameIn = (path: string, folder: string, ext: string, words: RegExp) => {
  if (!path.startsWith(folder) || !path.endsWith(ext)) return undefined;
  const name = path.slice(folder.length, -ext.length);
  return words.test(name) ? name : undefined;
};
const PAGE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const SOURCE_ID = /^[a-z0-9][a-z0-9_]*$/;

/** What a page file is: the frame, a written page, a data page or a block, and its name (a page's file name, a source's id). */
export function pageFileOf(path: string): { kind: 'frame' | 'written' | 'data' | 'block'; name: string } | undefined {
  if (path === KIT.frame) return { kind: 'frame', name: 'page' };
  const written = nameIn(path, KIT.pages, '.md', PAGE_NAME);
  if (written) return { kind: 'written', name: written };
  const data = nameIn(path, KIT.dataPages, '.mustache', SOURCE_ID);
  if (data) return { kind: 'data', name: data };
  const block = nameIn(path, KIT.blocks, '.mustache', SOURCE_ID);
  if (block) return { kind: 'block', name: block };
  return undefined;
}

/** A package layout's name, layouts/<name>.json → <name>, else undefined. */
export const layoutNameOf = (path: string) => nameIn(path, KIT.packageLayouts, '.json', LAYOUT_NAME);

/** What a path in a kit is to BuildTrack: a document template, a stylesheet, an image or font, a written page, a page's template (the frame, a data page or a block), a package layout, or nothing. */
export function partOf(path: string): 'template' | 'css' | 'asset' | 'page' | 'page-template' | 'layout' | 'unused' {
  if (path === KIT.css || path === KIT.pageCss) return 'css';
  if (layoutNameOf(path)) return 'layout';
  if (path.startsWith(KIT.templates) && path.endsWith('.mustache') && !path.slice(KIT.templates.length).includes('/')) return 'template';
  const page = pageFileOf(path);
  if (page) return page.kind === 'written' ? 'page' : 'page-template';
  if (path.startsWith(THEME) && ASSET_TYPES[extension(path)]) return 'asset';
  return 'unused';
}

const extension = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase();
/** A template's name: documents/invoice.mustache → invoice. */
export const templateName = (path: string) => path.slice(KIT.templates.length, -'.mustache'.length);
const size = (v: string | { size: number }) => (typeof v === 'string' ? new TextEncoder().encode(v).length : v.size);
/** A size in MB: two decimals, so a file just over a limit never reads as the limit; a limit as a whole number. */
export const mb = (n: number) => `${Number.isInteger(n / 1024 / 1024) ? n / 1024 / 1024 : (n / 1024 / 1024).toFixed(2)} MB`;
const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

/** Where a file a bundle names is: `ref` read from the folder `base` is in. Undefined when it leaves the kit or points outside it. */
export function resolveRef(base: string, ref: string): string | undefined {
  const path = ref.trim().replace(/[?#].*$/, '');
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('/') || path.startsWith('\\')) return undefined;
  const out: string[] = [];
  for (const p of (base + path).split('/')) {
    if (p === '..') {
      if (!out.length) return undefined;
      out.pop();
    } else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

/** One file a template or stylesheet names, and where its address is in that file's text. */
export interface Address {
  start: number;
  end: number;
  path: string; // the file in the kit
}

/** What checking one file found. */
interface Scan {
  problems: BundleProblem[];
  addresses: Address[];
}

// ---------- Stylesheets ----------

const CSS_URL = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;

/**
 * Checks CSS (the stylesheet, a template's <style> or style="…") that starts at `offset` in `text`
 * (the file `path`, whose folder `base` its addresses are read from).
 */
function scanCss(path: string, text: string, css: string, offset: number, base: string, files: BundleInput, out: Scan) {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length));
  const problem = (at: number, what: string) => out.problems.push({ path, line: lineAt(text, offset + at), what, stops: true });
  for (const m of plain.matchAll(/@import\b/gi)) problem(m.index!, "uses @import, which BuildTrack won't load. Put every rule in theme/style.css.");
  for (const m of plain.matchAll(/\bimage-set\(/gi)) problem(m.index!, "uses image-set(), which BuildTrack doesn't accept. Use url() with a file from theme/assets/.");
  for (const m of plain.matchAll(CSS_URL)) {
    const ref = m[2].trim();
    if (!ref || ref.startsWith('data:') || ref.startsWith('#')) continue;
    const at = m.index! + m[0].indexOf(m[2]);
    const file = resolveRef(base, ref);
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(ref)) problem(at, `loads ${ref}: documents can't load anything from outside. Put the file in ${KIT.assets} and name it from there.`);
    else if (!file || !(file in files) || partOf(file) !== 'asset') problem(at, `uses ${ref}, which isn't ${file && file in files ? 'an image or font' : 'a file in the bundle'}${file && !(file in files) ? ` (looked for ${file})` : ''}.`);
    else out.addresses.push({ start: offset + at, end: offset + at + m[2].length, path: file });
  }
}

// ---------- Templates as HTML ----------

/** Elements a document can't have: they run scripts, load or frame other pages, send data, or change how the page loads. */
const REFUSED_TAGS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal', 'form', 'meta', 'base', 'link']);
/** Attributes whose value is an address. */
const ADDRESS_ATTRIBUTES = new Set(['src', 'href', 'xlink:href', 'poster', 'action', 'formaction', 'data', 'background', 'cite', 'longdesc', 'ping', 'manifest', 'codebase', 'archive', 'usemap', 'lowsrc', 'dynsrc', 'profile', 'classid']);
const FIELD = '\u0001'; // a {{field}}
const SECTION = '\u0002'; // {{#…}}, {{^…}}, {{/…}} or {{!…}}
const PARTIAL = '\u0003'; // {{> …}}
const SPACE = /[\s]/;

type Token = [string, string, number, number, Token[]?, number?];

/** The template with every Mustache tag blanked out in place, so its HTML can be read with the offsets of the file. */
function skeleton(text: string, tokens: Token[]): string {
  const chars = [...text.split('')];
  const fill = (from: number, to: number, c: string) => { for (let i = from; i < to; i++) chars[i] = c; };
  const walk = (list: Token[]) => {
    for (const t of list) {
      if (t[0] === 'text') continue;
      fill(t[2], t[3], t[0] === 'name' || t[0] === '&' ? FIELD : t[0] === '>' ? PARTIAL : SECTION);
      if (t[0] === '#' || t[0] === '^') {
        walk(t[4] ?? []);
        const close = t[5]!;
        fill(close, text.indexOf('}}', close) + 2, SECTION);
      }
    }
  };
  walk(tokens);
  return chars.join('');
}

/** Checks a template's HTML: no elements or attributes that run, load or send anything, and every address a file in the bundle. */
function scanHtml(path: string, text: string, skel: string, files: BundleInput, out: Scan) {
  const problem = (at: number, what: string) => out.problems.push({ path, line: lineAt(text, at), what, stops: true });
  const base = path.slice(0, path.lastIndexOf('/') + 1);
  const n = skel.length;
  let i = 0;
  while (i < n) {
    const lt = skel.indexOf('<', i);
    if (lt < 0) break;
    if (skel.startsWith('<!--', lt)) {
      const end = skel.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const next = skel[lt + 1] ?? '';
    if (next === '!' || next === '?') {
      i = skel.indexOf('>', lt) < 0 ? n : skel.indexOf('>', lt) + 1;
      continue;
    }
    const closing = next === '/';
    let j = lt + (closing ? 2 : 1);
    if (!/[A-Za-z\u0001\u0002\u0003]/.test(skel[j] ?? '')) {
      i = lt + 1; // a < in the text
      continue;
    }
    const nameStart = j;
    while (j < n && !SPACE.test(skel[j]) && skel[j] !== '>' && skel[j] !== '/') j++;
    const rawName = skel.slice(nameStart, j);
    const name = rawName.replace(/\u0002+$/, '').toLowerCase();
    if (/[\u0001\u0002\u0003]/.test(name) || !name) problem(nameStart, "has a tag whose name comes from a field, a section or a block. A tag's name must be written out.");
    else if (!closing && REFUSED_TAGS.has(name)) problem(lt, `has a <${name}>, which documents can't have: ${name === 'script' ? 'they are drawn with scripts off' : name === 'form' ? 'nothing can be sent from a document' : name === 'meta' || name === 'base' || name === 'link' ? 'BuildTrack writes the page around your templates itself' : 'a document can\'t show another page'}.`);
    // attributes, up to the end of the tag
    let ended = false;
    while (j < n) {
      while (j < n && SPACE.test(skel[j])) j++;
      if (skel[j] === '>') { j++; ended = true; break; }
      if (skel[j] === '/') { j++; continue; }
      const attrStart = j;
      while (j < n && !SPACE.test(skel[j]) && skel[j] !== '>' && skel[j] !== '=' && skel[j] !== '/') j++;
      const attr = skel.slice(attrStart, j).toLowerCase();
      let value: { start: number; end: number } | undefined;
      let k = j;
      while (k < n && SPACE.test(skel[k])) k++;
      if (skel[k] === '=') {
        k++;
        while (k < n && SPACE.test(skel[k])) k++;
        const q = skel[k];
        if (q === '"' || q === "'") {
          const end = skel.indexOf(q, k + 1);
          value = { start: k + 1, end: end < 0 ? n : end };
          j = end < 0 ? n : end + 1;
        } else {
          const start = k;
          while (k < n && !SPACE.test(skel[k]) && skel[k] !== '>') k++;
          value = { start, end: k };
          j = k;
        }
      }
      if (/^\u0002+$/.test(attr)) continue; // a section between attributes
      if (attr.includes(PARTIAL) || (value && skel.slice(value.start, value.end).includes(PARTIAL))) { problem(attrStart, 'uses a block inside a tag. Use blocks between tags only.'); continue; }
      if (/[\u0001\u0002]/.test(attr)) { problem(attrStart, "has an attribute whose name comes from a field or a section. An attribute's name must be written out."); continue; }
      if (attr.startsWith('on')) { problem(attrStart, `has an ${attr} attribute, which documents can't have: they are drawn with scripts off.`); continue; }
      if (!value) continue;
      const v = skel.slice(value.start, value.end);
      if (attr === 'srcset' || attr === 'srcdoc' || attr === 'http-equiv') problem(attrStart, `has a ${attr} attribute, which documents can't have.${attr === 'srcset' ? ' Use src with one file from theme/assets/.' : ''}`);
      else if (attr === 'style') {
        if (v.includes(FIELD)) problem(value.start, 'puts a field inside a style attribute. Styles must be written out; use a class that a section turns on.');
        else scanCss(path, text, text.slice(value.start, value.end), value.start, base, files, out);
      } else if (ADDRESS_ATTRIBUTES.has(attr)) {
        const ref = v.trim();
        if (/[\u0001\u0002]/.test(v)) problem(value.start, `takes the address in ${attr} from a field or a section. An address must be a file in the bundle, written out.`);
        else if (!ref || ref.startsWith('#') || ((attr === 'src' || attr === 'poster') && ref.startsWith('data:'))) continue;
        else {
          const file = resolveRef(base, ref);
          if (file && file in files && partOf(file) === 'asset' && (attr === 'src' || attr === 'poster' || attr === 'href' || attr === 'xlink:href')) {
            const at = value.start + v.indexOf(ref);
            out.addresses.push({ start: at, end: at + ref.length, path: file });
          } else problem(value.start, `${attr === 'href' ? 'links to' : 'uses'} ${ref}, which isn't ${file && file in files ? 'an image or font in the bundle' : 'a file in the bundle'}. Documents can't load or link to anything else${file && !(file in files) ? ` (looked for ${file})` : ''}.`);
        }
      }
    }
    if (!ended) {
      problem(lt, 'ends inside a tag. Every tag a template opens must be closed with > in the same file.');
      break;
    }
    i = j;
    if (!closing && name === 'style') {
      const close = skel.toLowerCase().indexOf('</style', j);
      const end = close < 0 ? n : close;
      const css = skel.slice(j, end);
      if (css.includes(FIELD) || css.includes(PARTIAL)) problem(j, 'puts a field or block inside <style>. Styles must be written out.');
      else scanCss(path, text, text.slice(j, end), j, base, files, out);
      i = end;
    } else if (!closing && (name === 'script' || name === 'textarea' || name === 'title')) {
      const close = skel.toLowerCase().indexOf(`</${name}`, j);
      i = close < 0 ? n : close;
    }
  }
}

// ---------- Templates as Mustache: every name resolved where it appears ----------

export type Schema = true | Schema[] | { [key: string]: Schema };
interface Frame { node: Schema; row?: string } // row: the list whose item this is

const keysOf = (node: Schema) => (node !== true && !Array.isArray(node) ? Object.keys(node) : []);

/** Checks every name and block a template uses, inside `frames`, following blocks into the partials they name. */
interface Names {
  templates: Record<string, { path: string; text: string; tokens: Token[] }>;
  out: Scan;
  visiting: string[];
  /** What a name that's nowhere isn't, and where a block's file would be: documents' words unless set. */
  unknown?: string;
  blockPath?: (name: string) => string;
}
function scanNames(path: string, text: string, tokens: Token[], frames: Frame[], ctx: Names) {
  const problem = (at: number, what: string) => ctx.out.problems.push({ path, line: lineAt(text, at), what, stops: true });
  /** The schema node a name stands for here, or why it stands for nothing. */
  const resolve = (name: string, stack: Frame[]): Schema | string => {
    const top = stack[stack.length - 1];
    if (name === '.') return top.row && top.node === true ? true : '`{{.}}` prints the item of a list of words (like {{#closing}}{{.}}{{/closing}}), and this isn\'t one.';
    const [first, ...rest] = name.split('.');
    if (!first || rest.some((s) => !s)) return `{{${name}}} isn't a name BuildTrack understands.`;
    let node: Schema | undefined;
    for (let f = stack.length - 1; f >= 0; f--) {
      const frame = stack[f];
      if (frame.node !== true && !Array.isArray(frame.node) && first in frame.node) { node = frame.node[first]; break; }
      if (frame.row) {
        const outer = stack.slice(0, f).some((o) => o.node !== true && !Array.isArray(o.node) && first in o.node);
        const own = keysOf(frame.node);
        return `{{${name}}} isn't a field of each item of {{#${frame.row}}}${outer ? `; Mustache would quietly print the outer ${first} there instead` : ''}. ${own.length ? `Inside {{#${frame.row}}} the fields are ${own.join(', ')}.` : `Inside {{#${frame.row}}} each item is words: print it with {{.}}.`}`;
      }
    }
    if (node === undefined) return `{{${name}}} isn't ${ctx.unknown ?? 'a field BuildTrack gives documents'}${stack.length > 1 ? ' here' : ''}. GUIDE.md lists every ${ctx.unknown ? 'one' : 'field'}.`;
    for (const [i, seg] of rest.entries()) {
      if (Array.isArray(node) && seg === 'length' && i === rest.length - 1) return true;
      if (node === true || Array.isArray(node) || !(seg in node)) return `{{${name}}}: ${[first, ...rest.slice(0, i)].join('.')} has no field ${seg}${keysOf(node).length ? `; its fields are ${keysOf(node).join(', ')}` : ''}.`;
      node = node[seg];
    }
    return node;
  };
  for (const t of tokens) {
    const [type, name, start] = t;
    if (type === 'name' || type === '&') {
      const node = resolve(name, frames);
      if (typeof node === 'string') problem(start, node);
      else if (node !== true) problem(start, `{{${name}}} is a ${Array.isArray(node) ? 'list' : 'group'}, which can't be printed. Open it as a section, {{#${name}}}…{{/${name}}}, and print its fields inside.`);
    } else if (type === '#' || type === '^') {
      const node = resolve(name, frames);
      if (typeof node === 'string') { problem(start, node); continue; }
      const inner = type === '^' ? frames : [...frames, Array.isArray(node) ? { node: node[0], row: name } : { node }];
      scanNames(path, text, t[4] ?? [], inner, ctx);
    } else if (type === '>') {
      const partial = ctx.templates[name];
      if (!partial) problem(start, `uses the block {{> ${name}}}, but there's no ${ctx.blockPath ? ctx.blockPath(name) : `${KIT.templates}${name}.mustache`}.`);
      else if (ctx.visiting.includes(name)) problem(start, `uses the block {{> ${name}}} inside itself, which would never end.`);
      else {
        ctx.visiting.push(name);
        scanNames(partial.path, partial.text, partial.tokens, frames, ctx);
        ctx.visiting.pop();
      }
    }
  }
}

/** The partials a template's tokens name. */
const partialsIn = (tokens: Token[]): string[] => tokens.flatMap((t) => (t[0] === '>' ? [t[1]] : t[0] === '#' || t[0] === '^' ? partialsIn(t[4] ?? []) : []));

// ---------- The whole bundle ----------

const tagsIn = (list: Token[]): Token[] => list.flatMap((t) => [t, ...(t[0] === '#' || t[0] === '^' ? tagsIn(t[4] ?? []) : [])]);

/** A written page's Markdown with each block line made the partial call drawing makes of it, at the same offsets' lines, so names and lines read as in the file. */
const withBlocks = (text: string) => text.split('\n').map((line) => line.replace(BLOCK_SOURCE_LINE, (_, id: string) => `{{#${id}}}{{> ${id}}}{{/${id}}}`)).join('\n');
const BLOCK_SOURCE_LINE = /^ {0,3}\{\{block ([a-z0-9_]+)\}\}[ \t]*$/;

/** Checks a bundle and finds the files its templates and stylesheets name. Pages' names are checked when `pages` is given (./check.ts). */
export function analyseBundle(files: BundleInput, schema: Schema = VIEW_SCHEMA as Schema, kinds: string[] = BUILT_IN_KINDS, pages?: PageCheck): { problems: BundleProblem[]; addresses: Record<string, Address[]> } {
  const problems: BundleProblem[] = [];
  const addresses: Record<string, Address[]> = {};
  const stop = (path: string, what: string, line?: number) => problems.push({ path, line, what, stops: true });
  let total = 0;
  for (const [path, content] of Object.entries(files)) {
    const part = partOf(path);
    if (part === 'unused') {
      problems.push({ path, what: `BuildTrack doesn't use this file, so it isn't kept. Templates go in ${KIT.templates} as .mustache files, the stylesheets are ${KIT.css} and ${KIT.pageCss}, images and fonts go in ${KIT.assets}, pages in ${KIT.pages} as .md files (their frame is ${KIT.frame}), each data source's page and block in ${KIT.dataPages} and ${KIT.blocks} as <source>.mustache, and package layouts in ${KIT.packageLayouts} as <name>.json. File names are lowercase words.`, stops: false });
      continue;
    }
    const bytes = size(content);
    total += bytes;
    if (bytes > MAX_BUNDLE_FILE) stop(path, `is ${mb(bytes)}; a file can be at most ${mb(MAX_BUNDLE_FILE)}.`);
    if (part !== 'asset' && typeof content !== 'string') stop(path, 'should be text.');
  }
  if (total > MAX_BUNDLE) stop('', `The bundle is ${mb(total)}; it can be at most ${mb(MAX_BUNDLE)}.`);
  if (!(LAYOUT in files)) stop(LAYOUT, `is missing: every kind of document without its own layout uses it.`);
  if (!(KIT.css in files)) stop(KIT.css, 'is missing.');
  if (problems.some((p) => p.stops)) return { problems, addresses };

  /** Reads a template or page as Mustache, refusing the kinds of tag in `refuse` (unescaped output, new delimiters, a partial); undefined when it can't be read. */
  const parse = (path: string, text: string, refuse: string[]): Token[] | undefined => {
    let tokens: Token[];
    try {
      tokens = Mustache.parse(text) as Token[];
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const at = Number(/ at (\d+)/.exec(message)?.[1]);
      stop(path, `isn't a template Mustache can read: ${message.replace(/ at \d+$/, '')}.`, Number.isFinite(at) ? lineAt(text, at) : undefined);
      return undefined;
    }
    const bad = tagsIn(tokens).filter((t) => refuse.includes(t[0]));
    for (const t of bad) {
      stop(path, t[0] === '&' ? `prints {{${t[1]}}} unescaped ({{{…}}} or {{&…}}), which BuildTrack won't accept: print it with {{${t[1]}}}.`
        : t[0] === '=' ? "changes Mustache's delimiters ({{=…=}}), which BuildTrack doesn't accept."
        : `uses {{> ${t[1]}}}, which a page can't: place a source's block on a line of its own as {{block ${t[1]}}}.`, lineAt(text, t[2]));
    }
    return bad.some((t) => t[0] === '=') ? undefined : tokens;
  };

  const templates: Record<string, { path: string; text: string; tokens: Token[] }> = {};
  const pageTemplates: Record<string, { path: string; text: string; tokens: Token[] }> = {};
  const written: Record<string, { path: string; text: string; tokens: Token[] }> = {};
  for (const [path, text] of Object.entries(files)) {
    const part = partOf(path);
    if (typeof text !== 'string' || (part !== 'template' && part !== 'page-template' && part !== 'page')) continue;
    if (part === 'page') {
      // Markdown: no HTML of its own (it is escaped), so only its tags are checked here; links in ./check.ts.
      text.split('\n').forEach((line, i) => {
        if (line.includes('{{block') && !BLOCK_SOURCE_LINE.test(line)) stop(path, 'has a {{block …}} that isn\'t alone on its line. Put each block on a line of its own, with nothing before it, as {{block contract_summary}}.', i + 1);
      });
      if (parse(path, text, ['&', '=', '>'])) written[path] = { path, text: withBlocks(text), tokens: Mustache.parse(withBlocks(text)) as Token[] };
      continue;
    }
    const tokens = parse(path, text, ['&', '=']);
    if (!tokens) continue;
    const out: Scan = { problems, addresses: (addresses[path] = []) };
    scanHtml(path, text, skeleton(text, tokens), files, out);
    if (part === 'template') templates[templateName(path)] = { path, text, tokens };
    else pageTemplates[path] = { path, text, tokens };
  }
  if (typeof files[KIT.frame] === 'string' && !/\{\{>\s*content\s*\}\}/.test(files[KIT.frame] as string)) stop(KIT.frame, 'never places the page with {{> content}}, so no page would show its words.');
  // Package layouts' shape and kinds; the pages and data pages they name are checked in ./check.ts, where Standard's are known.
  for (const [path, text] of Object.entries(files)) {
    const name = layoutNameOf(path);
    if (!name || typeof text !== 'string') continue;
    const { layout, problems: wrong } = parseLayout(name, text);
    for (const what of wrong) stop(path, what);
    for (const kind of layout?.for ?? []) if (!kinds.includes(kind)) stop(path, `is for "${kind}", which isn't a kind of document BuildTrack has. The kinds are ${kinds.join(', ')}.`);
  }

  // Names: from each layout, following its blocks. A template no layout uses isn't drawn, so its names aren't checked.
  const layouts = Object.keys(templates).filter((name) => name === KIT.layout || kinds.includes(name));
  const used = new Set<string>(layouts);
  for (const name of layouts) {
    const t = templates[name];
    const out: Scan = { problems: [], addresses: [] };
    scanNames(t.path, t.text, t.tokens, [{ node: schema }], { templates, out, visiting: [name] });
    problems.push(...out.problems);
    const walk = (n: string) => { for (const p of partialsIn(templates[n]?.tokens ?? [])) if (!used.has(p)) { used.add(p); walk(p); } };
    walk(name);
  }
  for (const name of Object.keys(templates).filter((n) => !used.has(n))) {
    problems.push({ path: templates[name].path, what: `No layout uses this template, so nothing draws it. A kind's own layout is named after the kind (${kinds.map((k) => `${k}.mustache`).join(', ')}); any other template is a block a layout uses with {{> ${name}}}.`, stops: false });
  }
  if (pages) problems.push(...pageNames(pageTemplates, written, pages));
  for (const css of [KIT.css, KIT.pageCss]) {
    if (typeof files[css] !== 'string') continue;
    const out: Scan = { problems, addresses: (addresses[css] = []) };
    scanCss(css, files[css] as string, files[css] as string, 0, THEME, files, out);
  }
  // one problem once, even when a block is used in several places
  const seen = new Set<string>();
  return { problems: problems.filter((p) => { const k = `${p.path}\u0000${p.line}\u0000${p.what}`; return seen.has(k) ? false : (seen.add(k), true); }), addresses };
}

/**
 * Pages' names: every merge field and source a page, data page, block or the frame names must be
 * one there is, resolved where it appears (inside a list, that list's item's fields). A source no
 * plugin has stops; one whose plugin is off is noted, since it shows nothing until that's on.
 */
function pageNames(templates: Record<string, { path: string; text: string; tokens: Token[] }>, written: Record<string, { path: string; text: string; tokens: Token[] }>, check: PageCheck): BundleProblem[] {
  const out: Scan = { problems: [], addresses: [] };
  const top = check.schema as Record<string, Schema>;
  const blocks: Names['templates'] = {};
  for (const [id, text] of Object.entries(check.blocks)) blocks[id] = { path: `${KIT.blocks}${id}.mustache`, text, tokens: Mustache.parse(text) as Token[] };
  for (const t of Object.values(templates)) {
    const file = pageFileOf(t.path)!;
    if (file.kind === 'block') blocks[file.name] = t;
  }
  blocks.content = { path: KIT.frame, text: '', tokens: [] };
  const ctx = (name: string): Names => ({ templates: blocks, out, visiting: [name], unknown: 'a merge field or a data source', blockPath: (n) => `${KIT.blocks}${n}.mustache` });
  const off = new Map<string, Set<string>>(); // path → sources it names whose plugin is off
  const named = (path: string, tokens: Token[]) => {
    for (const t of tagsIn(tokens).filter((x) => x[0] === 'name' || x[0] === '#' || x[0] === '^' || x[0] === '>')) {
      const id = t[0] === '>' ? t[1] : t[1].split('.')[0];
      if (check.known.includes(id) && !check.offered.includes(id)) off.set(path, (off.get(path) ?? new Set()).add(id));
    }
  };
  for (const t of Object.values(templates)) {
    const file = pageFileOf(t.path)!;
    if ((file.kind === 'data' || file.kind === 'block') && !(file.name in top)) {
      out.problems.push({ path: t.path, what: `is for the data source ${file.name}, which BuildTrack doesn't have. GUIDE.md lists every source; the file is named after the one it lays out.`, stops: true });
      continue;
    }
    named(t.path, t.tokens);
    if (check.known.includes(file.name) && !check.offered.includes(file.name)) off.set(t.path, (off.get(t.path) ?? new Set()).add(file.name));
    // a block is drawn inside its source's section, as {{block …}} draws it
    const frames: Frame[] = file.kind === 'block' ? [{ node: check.schema }, { node: top[file.name] }] : [{ node: check.schema }];
    scanNames(t.path, t.text, t.tokens, frames, ctx(file.kind === 'block' ? file.name : `${file.kind}:${file.name}`));
  }
  for (const t of Object.values(written)) {
    named(t.path, t.tokens);
    scanNames(t.path, t.text, t.tokens, [{ node: check.schema }], ctx(`page:${t.path}`));
  }
  for (const [path, ids] of off) {
    for (const id of ids) out.problems.push({ path, what: `uses the data source ${id}, which no feature that's on offers, so it shows nothing until that's turned on.`, stops: false });
  }
  return out.problems;
}

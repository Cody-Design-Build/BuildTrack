// A company's own document templates: versions of a bundle uploaded from Settings → Document
// templates (a kit, src/documents/kit/), checked (./bundle-check.ts), previewed, and one of them
// active. Documents on screen, in print and as PDFs draw with activeBundle(db): Standard when none
// is active, or when the active one has a problem that stops it.
//
// The data: a version (`documentBundles`) maps each path of its kit to a file id, the SHA-256 of the
// file's content, and each file (`bundleFiles`) is one record holding text (a template, the
// stylesheet) or a StoredFile (an image or font, its bytes in the `files` bucket, src/files.ts). Two
// versions that share a file share its record. Standard's own Inter files, recognised by their
// hash, have no record: the app and the server have them already. Which version is active is the
// value `documentBundle`, which only owners and admins may change (src/records.ts, enforced by the
// database): templates are what customers are sent. Plain code: the app and the server both use it.
import type { Db, StoredFile } from '../../data';
import type { Bundle, PageFiles } from '../../documents/render';
import { STANDARD } from '../../documents/standard';
import { KIT } from '../../documents/kit/layout';
import { describedAs } from '../history/described';
import { STANDARD_FONT_FILES } from './fonts';
import { problemText } from './problem';
import { sha256 } from './sha256';
import { bundleVersionId, storedFileId } from './ids';
import { analyseBundle, layoutNameOf, pageFileOf, partOf, templateName, type BundleInput, type BundleProblem } from './bundle-check';
import type { Layout } from './package';
import { parseLayout } from './layout-check';

export { assetType, type BundleProblem } from './bundle-check';
export { problemText } from './problem';

/** One file of a bundle: its id is the SHA-256 of its content. Text for a template or the stylesheet; a stored file for an image or font. */
export interface BundleFile {
  id: string;
  text?: string;
  file?: StoredFile;
}

/** One uploaded version of a company's document templates. */
export interface BundleVersion {
  id: string; // bundleVersionId(files): the version is its content, so activating it pins exactly these files
  number: number; // 1, 2, 3… in the order they were made
  note: string; // what changed, in the uploader's words
  files: Record<string, string>; // path in the kit → file id
  problems: BundleProblem[]; // what the check said when it was made; one that stops makes it a draft that can't be used (an agent's, kept so it can be fixed)
  created: string; // ISO datetime
  createdBy: string; // team member id
  from?: string; // the version it was made from, when made by editing one
}

/** The data bundles live in. */
export type BundleDb = Pick<Db, 'documentBundles' | 'bundleFiles' | 'documentBundle'>;

export { STANDARD_FONT_FILES } from './fonts';

export { bundleVersionId, storedFileId } from './ids';


/** A bundle as BuildTrack draws it, or why it can't be. */
export interface BundleState {
  bundle: Bundle; // Standard when the version can't be drawn
  version?: BundleVersion; // the version asked for, if there is one
  problems: BundleProblem[]; // the problems that stop it, when it fell back to Standard
}

const STANDARD_STATE: BundleState = { bundle: STANDARD, problems: [] };
const drawn = new WeakMap<BundleVersion, { files: BundleFile[]; state: BundleState }>();

/** A version as BuildTrack draws it: its templates, with each file they name as fonts/<file> (Standard's Inter) or stored/<id> (Bundle.stored). */
export function bundleOf(db: BundleDb, version: BundleVersion): BundleState {
  const files = db.bundleFiles ?? [];
  const known = drawn.get(version);
  if (known?.files === files) return known.state;
  const state = compile(files, version);
  drawn.set(version, { files, state });
  return state;
}

const CHANGED = 'has changed since this version was made: it isn\'t the file the version names, so it can\'t be drawn. Upload the templates again as a new version.';

function compile(records: BundleFile[], version: BundleVersion): BundleState {
  const kept = (version.problems ?? []).filter((p) => p.stops);
  if (kept.length) return { bundle: STANDARD, version, problems: kept };
  if (version.id !== bundleVersionId(version.files)) {
    return { bundle: STANDARD, version, problems: [{ path: '', what: `Version ${version.number}'s list of files has changed since it was made, so it can't be drawn. Upload the templates again as a new version.`, stops: true }] };
  }
  const byId = new Map(records.map((f) => [f.id, f]));
  const input: BundleInput = {};
  const missing: BundleProblem[] = [];
  for (const [path, id] of Object.entries(version.files)) {
    const font = STANDARD_FONT_FILES[id];
    const record = byId.get(id);
    if (font) input[path] = { size: font.size };
    else if (record?.text !== undefined) {
      if (sha256(record.text) !== id) missing.push({ path, what: CHANGED, stops: true });
      else input[path] = record.text;
    } else if (record?.file) {
      if (record.file.fileId !== storedFileId(id)) missing.push({ path, what: CHANGED, stops: true });
      else input[path] = { size: record.file.size };
    } else missing.push({ path, what: "isn't in the data yet (it may still be on its way from another device).", stops: true });
  }
  const { problems, addresses } = analyseBundle(input);
  const stops = [...missing, ...problems.filter((p) => p.stops)];
  if (stops.length) return { bundle: STANDARD, version, problems: stops };

  const stored: Record<string, StoredFile> = {};
  /** The text with each address it holds replaced by where the drawer finds that file. */
  const named = (path: string, text: string) => {
    let out = '';
    let at = 0;
    for (const a of [...(addresses[path] ?? [])].sort((x, y) => x.start - y.start)) {
      const id = version.files[a.path];
      const font = STANDARD_FONT_FILES[id];
      const key = font ? `fonts/${font.name}` : `stored/${id}`;
      if (!font) stored[key] = byId.get(id)!.file!;
      out += text.slice(at, a.start) + key;
      at = a.end;
    }
    return out + text.slice(at);
  };
  const template = (path: string) => named(path, input[path] as string).replace(/\n$/, ''); // as Standard's: a last newline would print between cells
  const partials: Record<string, string> = {};
  for (const path of Object.keys(input)) if (partOf(path) === 'template' && path !== `${KIT.templates}${KIT.layout}.mustache`) partials[templateName(path)] = template(path);
  // Its pages, the ones it has: whoever draws a page uses Standard's for the rest (src/documents/pages.ts).
  const pages: Partial<PageFiles> = {};
  for (const path of Object.keys(input)) {
    const file = pageFileOf(path);
    if (!file) continue;
    if (file.kind === 'frame') pages.frame = template(path);
    else if (file.kind === 'written') (pages.written ??= {})[file.name] = input[path] as string;
    else (pages[file.kind === 'data' ? 'data' : 'blocks'] ??= {})[file.name] = template(path);
  }
  if (typeof input[KIT.pageCss] === 'string') pages.css = named(KIT.pageCss, input[KIT.pageCss] as string);
  // Its package layouts, when it has any: without, Standard's are used (bundleLayouts in ./package.ts).
  const layouts: Record<string, Layout> = {};
  for (const path of Object.keys(input)) {
    const name = layoutNameOf(path);
    const layout = name && parseLayout(name, input[path] as string).layout;
    if (layout) layouts[layout.name] = layout;
  }
  return {
    bundle: { document: template(`${KIT.templates}${KIT.layout}.mustache`), partials, css: named(KIT.css, input[KIT.css] as string), version: { id: version.id, number: version.number }, stored, ...(Object.keys(pages).length ? { pages } : {}), ...(Object.keys(layouts).length ? { layouts } : {}) },
    version,
    problems: [],
  };
}

/** The bundle documents draw with, and why it's Standard when a version is active but can't be drawn. */
export function activeBundleState(db: BundleDb): BundleState {
  if (!db.documentBundle) return STANDARD_STATE;
  const version = (db.documentBundles ?? []).find((v) => v.id === db.documentBundle);
  if (!version) return { bundle: STANDARD, problems: [{ path: '', what: "The active version of the document templates isn't in the data.", stops: true }] };
  return bundleOf(db, version);
}

/** The bundle documents draw with: Standard when none is active or the active one has a problem that stops it. */
export const activeBundle = (db: BundleDb): Bundle => activeBundleState(db).bundle;

/** A bundle's files, ready to keep: text, or a stored file whose bytes are already in the bucket (or Standard's Inter, by hash). */
export type NewBundleFiles = Record<string, { id: string; text?: string; file?: StoredFile }>;

/**
 * Adds a version made of `files` (path → file, each already named by its hash), keeping only the
 * file records the company doesn't have yet. `problems` are the check's. One that stops keeps the
 * version as a draft that can't be activated or drawn (bundleOf reports it), so an agent editing
 * it (src/plugins/documents/bundle-tools.ts) can fix it; an upload in Settings refuses such a kit
 * before getting here. The change is described for history as "Uploaded document templates
 * version N". The same files uploaded again are the same version (its id is its content): the
 * data is returned as it was, with that version and `existing` set.
 */
export function addBundleVersion<D extends BundleDb>(db: D, files: NewBundleFiles, meta: { note: string; createdBy: string; created: string; problems: BundleProblem[]; from?: string }): { db: D; version: BundleVersion; existing?: true } {
  const versions = db.documentBundles ?? [];
  const map = Object.fromEntries(Object.entries(files).map(([path, f]) => [path, f.id]));
  const id = bundleVersionId(map);
  const same = versions.find((v) => v.id === id);
  if (same) return { db, version: same, existing: true };
  const have = new Set((db.bundleFiles ?? []).map((f) => f.id));
  const added: BundleFile[] = [];
  for (const f of Object.values(files)) {
    if (STANDARD_FONT_FILES[f.id] || have.has(f.id)) continue;
    have.add(f.id);
    added.push(f.text !== undefined ? { id: f.id, text: f.text } : { id: f.id, file: f.file });
  }
  const number = Math.max(0, ...versions.map((v) => v.number)) + 1;
  const version: BundleVersion = { id, number, note: meta.note, files: map, problems: meta.problems, created: meta.created, createdBy: meta.createdBy, ...(meta.from ? { from: meta.from } : {}) };
  const next = { ...db, documentBundles: [...versions, version], bundleFiles: added.length ? [...(db.bundleFiles ?? []), ...added] : db.bundleFiles ?? [] };
  return { db: describedAs(next, `Uploaded document templates version ${number}`), version };
}

/** Why a version can't be made active, or '' when it can. */
export function whyNotActivate(db: BundleDb, id: string): string {
  const version = (db.documentBundles ?? []).find((v) => v.id === id);
  if (!version) return "That version isn't in the data.";
  const { problems } = bundleOf(db, version);
  return problems.length ? `Version ${version.number} can't be used: ${problemText(problems[0])}` : '';
}

/** Makes a version the one documents draw with (owners and admins only, enforced by the database). */
export function activateBundle<D extends BundleDb>(db: D, id: string): D {
  const why = whyNotActivate(db, id);
  if (why) throw new Error(why);
  const version = db.documentBundles.find((v) => v.id === id)!;
  return describedAs({ ...db, documentBundle: id }, `Activated document templates version ${version.number}`);
}

/** Documents go back to Standard. */
export function resetBundle<D extends BundleDb>(db: D): D {
  const next = { ...db };
  delete next.documentBundle;
  return describedAs(next, 'Went back to the Standard document templates');
}

/** The version a Roll back goes to: the newest before the active one that can be drawn. */
export function rollBackTarget(db: BundleDb): BundleVersion | undefined {
  const active = (db.documentBundles ?? []).find((v) => v.id === db.documentBundle);
  if (!active) return undefined;
  return (db.documentBundles ?? []).filter((v) => v.number < active.number && !bundleOf(db, v).problems.length).sort((a, b) => b.number - a.number)[0];
}

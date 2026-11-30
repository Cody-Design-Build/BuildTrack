// Checks a package layout's file (layouts/<name>.json) and the parts a request names: their shape
// and what each part may be. Which pages, data pages and kinds a layout names are checked where
// those are known (checkBundle in ./check.ts, and the kinds in ./bundle-check.ts). Its own module,
// so the app's first load, which only lists layouts (./package.ts), doesn't carry it.
import type { Db, StoredFile } from '../../data';
import { LAYOUT_NAME, MAX_PARTS, nameAsWords, standardLayouts, type Layout, type PartSpec } from './package';

const SOURCE_ID = /^[a-z0-9][a-z0-9_]*$/;
/** A file the app stored (src/files.ts names them by uid), or a Dropbox file by its id ('dropbox:id:…'): never a path. */
const FILE_ID = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*|dropbox:id:[\w-]+)$/;
const KEYS = ['label', 'for', 'numbering', 'parts'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const quoted = (v: unknown) => JSON.stringify(v)?.slice(0, 80) ?? String(v);

/**
 * What's wrong with one part, or '' when nothing is. A layout (`inLayout`) holds parts any document
 * of its kinds can have: the document itself, data pages and written pages. A package made for one
 * job (explicit parts, later a draft package) may also name another of the job's documents, one-off
 * words and files.
 */
export function partProblem(part: unknown, inLayout: boolean): string {
  if (!isObject(part)) return `${quoted(part)} isn't a part: write {"page": "cover-letter"}, {"document": "this"} or {"data": "contract_summary"}.`;
  const keys = Object.keys(part);
  const what = keys.find((k) => ['document', 'data', 'page', 'text', 'file'].includes(k));
  const extra = keys.filter((k) => k !== what && !(what === 'text' && k === 'title'));
  if (!what) return `${quoted(part)} isn't a part: a part is {"page": …}, {"document": "this"} or {"data": …}.`;
  if (extra.length) return `${quoted(part)} has ${extra.map((k) => `"${k}"`).join(', ')}, which a part doesn't. A part names one thing.`;
  const v = part[what];
  switch (what) {
    case 'document':
      if (v === 'this') return '';
      if (inLayout) return `${quoted(part)}: a layout can only use the document it's sent with, as {"document": "this"}.`;
      return isObject(v) && typeof v.kind === 'string' && typeof v.id === 'string' && Object.keys(v).length === 2 ? '' : `${quoted(part)}: name a document as "this" or {"kind": "invoice", "id": "<its id or number>"}.`;
    case 'data':
      return typeof v === 'string' && SOURCE_ID.test(v) ? '' : `${quoted(part)}: a data page names its source in lowercase words joined by underscores, e.g. {"data": "contract_summary"}.`;
    case 'page':
      return typeof v === 'string' && LAYOUT_NAME.test(v) ? '' : `${quoted(part)}: a page is named by its file in pages/, without .md, e.g. {"page": "cover-letter"}.`;
    case 'text':
      if (inLayout) return `${quoted(part)}: a layout can't hold words of its own. Write them as a page in pages/ and name it, {"page": "<name>"}.`;
      return typeof v === 'string' && v.length <= 20000 && typeof part.title === 'string' && part.title.trim() && part.title.length <= 200 ? '' : `${quoted(part)}: one-off words are {"text": "<Markdown, at most 20,000 characters>", "title": "<what it is>"}.`;
    default: {
      if (inLayout) return `${quoted(part)}: a layout can't hold a file, since it's for every job. Add files to a package instead.`;
      const f = v as Partial<StoredFile> | undefined;
      return isObject(f) && typeof f.fileId === 'string' && FILE_ID.test(f.fileId) && typeof f.name === 'string' && typeof f.type === 'string' && typeof f.size === 'number' && typeof f.uploaded === 'string'
        ? '' : `${quoted(part)}: a file is the file as a record keeps it, {"file": {"fileId", "name", "type", "size", "uploaded"}}.`;
    }
  }
}

/**
 * Reads layouts/<name>.json: the layout, or what's wrong with its shape (each problem stops it).
 * Which pages, data pages and kinds it names are checked where those are known (checkBundle in
 * ./check.ts, and the kinds in ./bundle-check.ts).
 */
export function parseLayout(name: string, text: string): { layout?: Layout; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { problems: [`isn't JSON BuildTrack can read (${e instanceof Error ? e.message : String(e)}).`] };
  }
  if (!isObject(raw)) return { problems: ['should be one JSON object: {"label": …, "for": […], "numbering": true, "parts": […]}.'] };
  const problems: string[] = [];
  const unknown = Object.keys(raw).filter((k) => !KEYS.includes(k));
  if (unknown.length) problems.push(`has ${unknown.map((k) => `"${k}"`).join(', ')}, which a layout doesn't. A layout has ${KEYS.map((k) => `"${k}"`).join(', ')}.`);
  if (raw.label !== undefined && (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > 60)) problems.push('"label" is how Download PDF names the layout: words, at most 60 characters.');
  if (!Array.isArray(raw.for) || !raw.for.length || raw.for.some((k) => typeof k !== 'string')) problems.push('"for" lists the kinds of document it is for, e.g. ["proposal"].');
  if (raw.numbering !== undefined && typeof raw.numbering !== 'boolean') problems.push('"numbering" is true (stamp "Page N of M" on every page) or false.');
  if (!Array.isArray(raw.parts) || !raw.parts.length) problems.push('"parts" lists its parts in order, e.g. [{"page": "cover-letter"}, {"document": "this"}].');
  else if (raw.parts.length > MAX_PARTS) problems.push(`has ${raw.parts.length} parts; a package can have at most ${MAX_PARTS}.`);
  else for (const p of raw.parts) { const why = partProblem(p, true); if (why) problems.push(`"parts": ${why}`); }
  if (problems.length) return { problems };
  return { layout: { name, label: (raw.label as string | undefined)?.trim() || nameAsWords(name), for: raw.for as string[], numbering: raw.numbering !== false, parts: raw.parts as PartSpec[] }, problems };
}

const LAYOUT_PATH = /^layouts\/([a-z0-9][a-z0-9-]*)\.json$/;

/**
 * The package layouts the active document templates offer, or Standard's when none is active, the
 * active one has a problem that stops it, or it defines no layouts of its own. Reads only the
 * layout JSON files, without loading Standard's templates or stylesheet.
 */
export function activeLayouts(db: Pick<Db, 'documentBundles' | 'bundleFiles' | 'documentBundle'>): Record<string, Layout> {
  if (!db.documentBundle) return standardLayouts();
  const version = (db.documentBundles ?? []).find((v) => v.id === db.documentBundle);
  if (!version || (version.problems ?? []).some((p) => p.stops)) return standardLayouts();
  const byId = new Map((db.bundleFiles ?? []).map((f) => [f.id, f]));
  const layouts: Record<string, Layout> = {};
  for (const [path, id] of Object.entries(version.files)) {
    const m = LAYOUT_PATH.exec(path);
    const text = m ? byId.get(id)?.text : undefined;
    const parsed = m && text !== undefined ? parseLayout(m[1], text).layout : undefined;
    if (parsed) layouts[parsed.name] = parsed;
  }
  return Object.keys(layouts).length ? layouts : standardLayouts();
}


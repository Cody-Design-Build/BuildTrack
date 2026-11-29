// Work on a company's document templates for agents (src/plugins/documents/bundle-tools.ts), done
// in the PDF function because it needs what the agent server must stay without: the kit, the
// checks (micromark for pages), fflate for zips, and Chromium for previews (./preview.ts).
//
//   POST /api/pdf  { templates: { op, … } }   as the signed-in person
//     list      { bundle }                → the version (or Standard), its files, every version
//     read      { bundle, path }          → one file's text (GUIDE.md: the kit's guide for it)
//     write     { from, path, text | base64 | remove, note }   → a new version to keep
//     download  { bundle }                → a link to its kit, stored as <company>/kit-<sha256>.zip
//     upload    { file | base64, note }   → a new version to keep, checked as Settings checks one
//
// `bundle` and `from` name a version: its number or id, "active", or "standard". Nothing here
// saves a record: write and upload answer with the version and the file records it adds, and the
// tool saves them (ctx.save), so history has the tool, the agent's reason and the person. Images
// and fonts they bring are stored in the company's folder of the `files` bucket first, as the
// person, as Settings → Document templates stores them.
import type { Db } from '../../data';
import { json, loadCompany } from '../../agent/signin';
import { seed } from '../../seed';
import { PLUGIN_BASES } from '../../plugins/bases';
import { allBases } from '../../plugins/installed';
import { STANDARD } from '../standard';
import { STANDARD_PAGES } from '../standard/pages';
import { bundleFiles, fontFiles, KIT } from '../kit/layout';
import { guide } from '../kit/guide';
import { allSamples } from '../kit/samples';
import { kitOf, zipKit } from '../kit';
import { bundleFilesOf, readKitZip } from '../kit/upload';
import { checkBundle } from '../../core/documents/check';
import { leftOut, MAX_BUNDLE_FILE, mb, partOf } from '../../core/documents/bundle-check';
import { addBundleVersion, assetType, problemText, STANDARD_FONT_FILES, storedFileId, whyNotActivate, type BundleFile, type BundleProblem, type BundleVersion, type NewBundleFiles } from '../../core/documents/bundle';
import { dataSources } from '../../core/documents/data';
import { sha256 } from '../../core/documents/sha256';
import { findVersion } from '../../core/documents/versions';
import { STANDARD_FONTS } from './fonts';
import { preview, Refused, type Signed } from './preview';

const BUCKET = 'files';
const LINK_SECONDS = 10 * 60;
/** The most a zip sent in the call (base64) may be; a bigger one goes through the company's files. */
export const MAX_UPLOAD_BASE64 = 2 * 1024 * 1024;

type Loaded = Awaited<ReturnType<typeof loadCompany>>;
/** One file of a version as it's worked on: its record's content, and its size for the check. */
type Entry = NewBundleFiles[string] & { size: number };

/**
 * Serves `{ templates }` and `{ preview }` requests; undefined for any other body (a document's
 * PDF), which handlePdfRequest serves itself.
 */
export async function bundleWork(signed: Signed, body: unknown): Promise<Response | undefined> {
  const b = (body ?? {}) as { templates?: Record<string, unknown>; preview?: Record<string, unknown>; as?: unknown };
  if (!b.templates && !b.preview) return undefined;
  try {
    const loaded = await loadCompany(signed.sb, signed.company.id);
    if (b.preview) {
      if (b.as !== 'png') throw new Refused('A preview is drawn as page images: send "as": "png".');
      return json(200, await preview(signed, loaded, b.preview));
    }
    const t = b.templates!;
    const op = Object.prototype.hasOwnProperty.call(OPS, String(t.op)) ? OPS[String(t.op)] : undefined;
    if (!op) throw new Refused(`Send {"templates": {"op": …}} with op one of ${Object.keys(OPS).join(', ')}.`);
    return json(200, await op(signed, loaded, t));
  } catch (e) {
    if (e instanceof Refused) return json(e.status, { error: e.status === 404 ? 'not_found' : 'invalid_request', error_description: e.message });
    return json(500, { error: 'server_error', error_description: e instanceof Error ? e.message : String(e) });
  }
}

const OPS: Record<string, (s: Signed, l: Loaded, t: Record<string, unknown>) => Promise<unknown>> = { list, read, write, download, upload };

/** A version named in a request, or Standard. */
function named(db: Db, name: unknown): BundleVersion | 'standard' {
  try {
    return findVersion(db, typeof name === 'number' || typeof name === 'string' ? name : undefined);
  } catch (e) {
    throw new Refused((e as Error).message, 404);
  }
}

const sourcesOf = (l: Loaded) => ({ offered: dataSources(l.plugins), known: dataSources(allBases(PLUGIN_BASES, l.db)) });
const fontId = (name: string) => Object.keys(STANDARD_FONT_FILES).find((id) => STANDARD_FONT_FILES[id].name === name)!;

/** Standard as a kit's files, as Download kit gives it: its pages for the sources that are on. */
function standardEntries(l: Loaded): Record<string, Entry> {
  const offered = new Set(dataSources(l.plugins).map((s) => s.id));
  const only = (list: Record<string, string>) => Object.fromEntries(Object.entries(list).filter(([id]) => offered.has(id)));
  const text = bundleFiles({ ...STANDARD, pages: { ...STANDARD_PAGES, data: only(STANDARD_PAGES.data), blocks: only(STANDARD_PAGES.blocks) } });
  const out: Record<string, Entry> = Object.fromEntries(Object.entries(text).map(([path, t]) => [path, { id: sha256(t), text: t, size: new TextEncoder().encode(t).length }]));
  for (const name of fontFiles(STANDARD)) out[`${KIT.assets}${name}`] = { id: fontId(name), size: STANDARD_FONT_FILES[fontId(name)].size };
  return out;
}

/** A version's files with their records' content. */
function versionEntries(db: Db, v: BundleVersion): Record<string, Entry> {
  const byId = new Map((db.bundleFiles ?? []).map((f) => [f.id, f]));
  const out: Record<string, Entry> = {};
  for (const [path, id] of Object.entries(v.files)) {
    const font = STANDARD_FONT_FILES[id];
    const r = byId.get(id);
    if (font) out[path] = { id, size: font.size };
    else if (r?.text !== undefined) out[path] = { id, text: r.text, size: new TextEncoder().encode(r.text).length };
    else if (r?.file) out[path] = { id, file: r.file, size: r.file.size };
    else throw new Refused(`Version ${v.number}'s ${path} isn't in the data, so its files can't be read. Use another version.`, 404);
  }
  return out;
}

const entriesOf = (l: Loaded, v: BundleVersion | 'standard') => (v === 'standard' ? standardEntries(l) : versionEntries(l.db, v));

/** A version as agents see it: who made it (`byYou`: the person asking) and when, where from, whether documents use it or can. */
function about(db: Db, v: BundleVersion, email = '') {
  const why = whyNotActivate(db, v.id);
  const maker = db.team.find((t) => t.id === v.createdBy);
  const by = maker?.name ?? 'a former member';
  return {
    number: v.number, id: v.id, note: v.note, by, byYou: !!email && maker?.email?.toLowerCase() === email, created: v.created,
    ...(v.from ? { from: db.documentBundles.find((x) => x.id === v.from)?.number ?? v.from } : {}),
    active: db.documentBundle === v.id, canBeUsed: !why, ...(why ? { why } : {}),
    problems: v.problems.map((p) => `${p.stops ? '' : 'Note: '}${problemText(p)}`),
    said: `version ${v.number} ("${v.note}", made by ${by} on ${v.created.slice(0, 10)})`,
  };
}

async function list(s: Signed, l: Loaded, t: Record<string, unknown>) {
  const v = named(l.db, t.bundle);
  const files = entriesOf(l, v);
  return {
    showing: v === 'standard' ? 'Standard' : `version ${v.number}`,
    ...(v === 'standard' ? {} : { version: about(l.db, v, s.user.email) }),
    files: Object.entries(files).map(([path, f]) => ({ path, part: partOf(path), bytes: f.size })).sort((a, b) => a.path.localeCompare(b.path)),
    guide: `${KIT.guide}: how templates work and every field they're given; read it with read_bundle_file.`,
    active: l.db.documentBundle ? `version ${l.db.documentBundles.find((x) => x.id === l.db.documentBundle)?.number ?? '?'}` : 'Standard',
    versions: [...l.db.documentBundles].sort((a, b) => b.number - a.number).map((x) => about(l.db, x, s.user.email)),
  };
}

/** The kinds and samples a kit or its guide is written for: the kinds that are on, samples made from every kind. */
function kitInput(l: Loaded, company: string) {
  const every = allBases(PLUGIN_BASES, l.db).flatMap((p) => p.documentKinds ?? []);
  return { company, kinds: l.plugins.flatMap((p) => p.documentKinds ?? []), sources: dataSources(l.plugins), samples: allSamples(seed(), every) };
}

async function read(s: Signed, l: Loaded, t: Record<string, unknown>) {
  const v = named(l.db, t.bundle);
  const path = pathOf(t.path);
  const files = entriesOf(l, v);
  const showing = v === 'standard' ? 'Standard' : `version ${v.number}`;
  if (path === KIT.guide) {
    const input = kitInput(l, s.company.name);
    const on = new Set(input.kinds.map((k) => k.id));
    return { path, version: showing, text: guide({ ...input, samples: input.samples.filter((x) => on.has(x.kind)), files: [KIT.guide, ...Object.keys(files)] }) };
  }
  const f = Object.prototype.hasOwnProperty.call(files, path) ? files[path] : undefined;
  if (!f) throw new Refused(`${showing} has no ${path}.${leftOut(path) ? ' samples/ and preview.html are in the kit: download_bundle.' : ' list_bundle_files lists its files.'}`, 404);
  if (f.text === undefined) return { path, version: showing, type: assetType(path), bytes: f.size, text: null, note: 'An image or font: download_bundle has its bytes.' };
  return { path, version: showing, text: f.text };
}

/** A path in a kit, as an agent may write it: no leading ./ or /, nothing that leaves the kit. */
function pathOf(raw: unknown): string {
  const path = String(raw ?? '').trim().replace(/^\.\//, '');
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) throw new Refused(`"${raw}" isn't a path in the kit: write it as list_bundle_files does, e.g. theme/style.css.`);
  return path;
}

const UNUSED = `Templates are documents/<name>.mustache, the stylesheets theme/style.css and theme/pages.css, images and fonts theme/assets/<file> (${['png', 'jpg', 'gif', 'webp', 'svg', 'woff2', 'woff', 'ttf', 'otf'].join(', ')}), pages pages/<name>.md and pages/page.mustache, data pages data-pages/<source>.mustache, blocks blocks/<source>.mustache.`;

/** Decodes base64 sent in a call, refusing more than `max` bytes before decoding it. */
function bytesOf(base64: string, max: number, what: string): Uint8Array {
  const clean = base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (Math.floor(clean.length * 3 / 4) > max + 2) throw new Refused(`${what} can be at most ${mb(max)} sent in the call; this is ${mb(Math.floor(clean.length * 3 / 4))}.`);
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

async function store(s: Signed, fileId: string, bytes: Uint8Array, type: string) {
  const { error } = await s.sb.storage.from(BUCKET).upload(`${s.company.id}/${fileId}`, bytes, { contentType: type, upsert: true });
  if (error) throw new Error(`The file couldn't be stored in the company's files: ${error.message}`);
}

/** A new version from `files`: checked (pages against the sources that are on), with the file records it adds. Nothing is saved. */
function made(s: Signed, l: Loaded, files: NewBundleFiles, problems: BundleProblem[], note: string, from?: string) {
  const createdBy = l.db.team.find((m) => m.email?.toLowerCase() === s.user.email)?.id ?? '';
  const { db, version, existing } = addBundleVersion(l.db, files, { note, createdBy, created: new Date().toISOString(), problems, from });
  const added: BundleFile[] = existing ? [] : db.bundleFiles.slice((l.db.bundleFiles ?? []).length);
  return { version, added, canBeUsed: !problems.some((p) => p.stops), problems: problems.map((p) => `${p.stops ? '' : 'Note: '}${problemText(p)}`), ...(existing ? { existing: true } : {}) };
}

async function write(s: Signed, l: Loaded, t: Record<string, unknown>) {
  const from = named(l.db, t.from);
  const path = pathOf(t.path);
  const part = partOf(path);
  if (leftOut(path)) throw new Refused(`${path} isn't part of the templates: GUIDE.md, samples/ and preview.html are BuildTrack's own, written fresh for every kit.`);
  if (part === 'unused') throw new Refused(`BuildTrack doesn't use ${path}. ${UNUSED}`);
  const files = entriesOf(l, from);
  if (t.remove === true) {
    if (!files[path]) throw new Refused(`There's no ${path} to remove.`, 404);
    delete files[path];
  } else if (typeof t.text === 'string') {
    if (part === 'asset') throw new Refused(`${path} is an image or font: send its bytes as base64.`);
    files[path] = { id: sha256(t.text), text: t.text, size: new TextEncoder().encode(t.text).length };
  } else if (typeof t.base64 === 'string') {
    if (part !== 'asset') throw new Refused(`${path} is a text file: send its text.`);
    const bytes = bytesOf(t.base64, MAX_BUNDLE_FILE, 'An image or font');
    const id = sha256(bytes);
    if (STANDARD_FONT_FILES[id]) files[path] = { id, size: bytes.length };
    else {
      const fileId = storedFileId(id);
      await store(s, fileId, bytes, assetType(path));
      files[path] = { id, file: { fileId, name: path, type: assetType(path), size: bytes.length, uploaded: new Date().toISOString() }, size: bytes.length };
    }
  } else throw new Refused('Send the file as text, an image or font as base64, or remove: true.');
  const problems = checkBundle(Object.fromEntries(Object.entries(files).map(([p, f]) => [p, f.text ?? { size: f.size }])), sourcesOf(l));
  const note = String(t.note ?? '').trim().slice(0, 200) || `${t.remove === true ? 'Removed' : 'Changed'} ${path}`;
  return made(s, l, files, problems, note, from === 'standard' ? undefined : from.id);
}

async function download(s: Signed, l: Loaded, t: Record<string, unknown>) {
  const v = named(l.db, t.bundle);
  const files = entriesOf(l, v);
  const text: Record<string, string> = {};
  const assets: Record<string, Uint8Array> = {};
  for (const [path, f] of Object.entries(files)) {
    if (f.text !== undefined) text[path] = f.text;
    else if (STANDARD_FONT_FILES[f.id]) assets[path] = new Uint8Array(Buffer.from(STANDARD_FONTS[`fonts/${STANDARD_FONT_FILES[f.id].name}`].split(',')[1], 'base64'));
    else {
      const { data, error } = await s.sb.storage.from(BUCKET).download(`${s.company.id}/${f.file!.fileId}`);
      const bytes = data && new Uint8Array(await data.arrayBuffer());
      if (error || !bytes || sha256(bytes) !== f.id) throw new Refused(`${path} isn't in the company's files as this version made it${error ? ` (${error.message})` : ''}, so the kit can't be made.`, 404);
      assets[path] = bytes;
    }
  }
  const { name, bytes } = zipKit(s.company.name, kitOf({ ...kitInput(l, s.company.name), text, assets }));
  const hash = sha256(bytes);
  const file = `kit-${hash}.zip`;
  await store(s, file, bytes, 'application/zip');
  const signed = await s.sb.storage.from(BUCKET).createSignedUrl(`${s.company.id}/${file}`, LINK_SECONDS, { download: name });
  if (signed.error || !signed.data) throw new Error(`The kit was stored but no link could be made: ${signed.error?.message}`);
  return { url: signed.data.signedUrl, name, bytes: bytes.length, sha256: hash, file, version: v === 'standard' ? 'Standard' : v.number };
}

async function upload(s: Signed, l: Loaded, t: Record<string, unknown>) {
  let zip: Uint8Array;
  if (typeof t.base64 === 'string') zip = bytesOf(t.base64, MAX_UPLOAD_BASE64, 'A zip');
  else if (typeof t.file === 'string') {
    // a file already in this company's folder of the bucket, by its name there: never an address
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(t.file)) throw new Refused(`"${t.file}" isn't the name of a file in the company's files (e.g. kit-<sha256>.zip, or an attachment's fileId).`);
    const { data, error } = await s.sb.storage.from(BUCKET).download(`${s.company.id}/${t.file}`);
    if (error || !data) throw new Refused(`There's no ${t.file} in the company's files${error ? ` (${error.message})` : ''}.`, 404);
    zip = new Uint8Array(await data.arrayBuffer());
  } else throw new Refused('Send the zip as base64, or name a file in the company\'s files.');
  const kit = readKitZip(zip, sourcesOf(l));
  const stops = kit.problems.filter((p) => p.stops);
  if (stops.length) throw new Refused(`The kit wasn't kept: fix ${stops.length === 1 ? 'this problem' : `these ${stops.length} problems`} and upload it again.\n${stops.map((p) => `- ${problemText(p)}`).join('\n')}`, 422);
  const created = new Date().toISOString();
  const { files, uploads } = bundleFilesOf(kit.files, new Set((l.db.bundleFiles ?? []).map((f) => f.id)), created);
  for (const u of uploads) await store(s, u.fileId, u.bytes, u.type);
  return made(s, l, files, kit.problems, String(t.note ?? '').trim().slice(0, 200) || 'Uploaded by an agent');
}

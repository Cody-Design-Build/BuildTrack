// A preview of one version of a company's document templates as page images, for agents
// (preview_bundle):
//
//   POST /api/pdf  { preview: { bundle, part, on }, as: "png" }
//     bundle  a version's number or id, "active" or "standard"; it needn't be active
//     part    "document" (the document `on` names), "page:<name>" (pages/<name>.md) or
//             "data:<source>" (data-pages/<source>.mustache)
//     on      { kind, id }: a document by its kind and id or number; or { job } for a page with no document
//   → { showing, version, pages, shown, images: [{ page, url, width, height, bytes }], warnings }
//
// Drawn exactly as a PDF is (./guard.ts: JavaScript off, offline, every request but data: refused),
// then each page rasterised (./png.ts) and stored like PDFs, as <company>/preview-tmp/<time>-<sha256>, with a
// link signed for 10 minutes. It changes no data. A version with a problem that stops is refused
// rather than drawn as Standard, so a preview never shows something other than what was asked.
import { collectPreviews, previewFolder } from './preview-storage';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Db } from '../../data';
import type { loadCompany } from '../../agent/signin';
import { renderDocument, type Bundle } from '../render';
import { STANDARD } from '../standard';
import { pageFiles, pageHtml, pageTitle, renderDataPage, renderPage } from '../pages';
import { inlineBundle, storedDataUrl } from '../inline';
import { bundleOf, problemText } from '../../core/documents/bundle';
import { documentRefs, pickDocument, type DocumentRef } from '../../core/documents/kinds';
import { dataAt, dataSources } from '../../core/documents/data';
import { mergeFields } from '../../core/documents/merge';
import { findVersion } from '../../core/documents/versions';
import { STANDARD_FONTS } from './fonts';
import { browser } from './chromium';
import { renderPdf } from './guard';
import { pageImages } from './png';

/** The most pages one preview draws; the reply says how many the whole has. */
export const MAX_PREVIEW_PAGES = 10;
const LINK_SECONDS = 10 * 60;

type Loaded = Awaited<ReturnType<typeof loadCompany>>;

/** The signed-in request this works for. */
export interface Signed {
  sb: SupabaseClient;
  company: { id: string; name: string };
  user: { email: string; name: string };
}

/** A failure the agent is told, with the HTTP status it goes back with. */
export class Refused extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** The version asked for, drawable, with every file it names written in; Refused when it can't be drawn. */
async function drawable(s: Signed, db: Db, name: unknown): Promise<{ bundle: Bundle; showing: string; warnings: string[] }> {
  let v;
  try {
    v = findVersion(db, typeof name === 'number' || typeof name === 'string' ? name : undefined);
  } catch (e) {
    throw new Refused((e as Error).message, 404);
  }
  if (v === 'standard') return { ...(await inlineBundle(STANDARD, (p) => STANDARD_FONTS[p])), showing: 'Standard', warnings: [] };
  const state = bundleOf(db, v);
  if (state.problems.length) throw new Refused(`Version ${v.number} can't be drawn until this is fixed: ${state.problems.map(problemText).join(' ')}`, 409);
  const stored = state.bundle.stored ?? {};
  const { bundle } = await inlineBundle(state.bundle, async (path) => {
    if (STANDARD_FONTS[path]) return STANDARD_FONTS[path];
    const file = stored[path];
    if (!file) return undefined;
    const { data, error } = await s.sb.storage.from('files').download(`${s.company.id}/${file.fileId}`);
    if (error || !data) throw new Refused(`${file.name} isn't in the company's files${error ? ` (${error.message})` : ''}, so version ${v.number} can't be drawn.`, 409);
    return storedDataUrl(path, file, new Uint8Array(await data.arrayBuffer()));
  }).catch((e) => { throw e instanceof Refused ? e : new Refused(String((e as Error).message), 409); });
  return { bundle, showing: `version ${v.number}`, warnings: v.problems.map((p) => `Note: ${problemText(p)}`) };
}

/** The page to draw: a document, a written page or a data page, as a whole HTML page, with what the drawing warns about. */
function drawing(l: Loaded, bundle: Bundle, part: string, on: { kind?: unknown; id?: unknown; job?: unknown }): { html: string; shown: string; warnings: string[] } {
  const kinds = l.plugins.flatMap((p) => p.documentKinds ?? []);
  // a document by its number or id, of on.kind or of any kind
  const picked = typeof on.id === 'string' ? pickDocument(l.db, kinds, typeof on.kind === 'string' ? on.kind : undefined, on.id) : undefined;
  if (picked && 'why' in picked) throw new Refused(picked.why, picked.missing ? 404 : 400);
  if (on.kind !== undefined && !picked) throw new Refused(`on: { kind, id } names a document by its kind and its number or id (e.g. { "kind": "invoice", "id": "12-1" }).`);
  const doc = picked;
  if (part === 'document') {
    if (!doc) throw new Refused('A document preview needs on: { id } (its number or id), with kind when several kinds share the number (e.g. { "kind": "invoice", "id": "12-1" }).');
    const model = doc.kind.build(l.db, doc.record);
    return { html: renderDocument(model, bundle), shown: model.name, warnings: [] };
  }
  if (part.startsWith('layout:')) throw new Refused("Layouts can't be previewed yet: preview a document, a page or a data page.");
  const jobId = doc?.record.jobId ?? (typeof on.job === 'string' ? on.job : '');
  if (!l.db.jobs.some((j) => j.id === jobId)) throw new Refused('A page is drawn for a job: give on: { job } or on: { kind, id } for one of its documents.', jobId ? 404 : 400);
  const ref: DocumentRef | undefined = doc && documentRefs(l.db, kinds, { jobId }).find((r) => r.kind === doc.kind.id && r.id === doc.record.id);
  const at = dataAt(l.db, kinds, jobId, ref);
  const sources = dataSources(l.plugins);
  const fields = mergeFields(l.db, at);
  const data = Object.fromEntries(sources.map((src) => [src.id, src.build(l.db, at)]));
  const files = pageFiles(bundle);
  if (part.startsWith('page:')) {
    const name = part.slice(5);
    if (!Object.prototype.hasOwnProperty.call(files.written, name)) throw new Refused(`There's no page ${name} (pages/${name}.md). Pages: ${Object.keys(files.written).join(', ')}.`, 404);
    const drawn = renderPage(files.written[name], fields, data, bundle);
    return { html: pageHtml(drawn.body, pageTitle(name), bundle), shown: pageTitle(name), warnings: drawn.warnings };
  }
  if (part.startsWith('data:')) {
    const source = sources.find((src) => src.id === part.slice(5));
    if (!source) throw new Refused(`No data source ${part.slice(5)} is on. Sources: ${sources.map((src) => src.id).join(', ')}.`, 404);
    const drawn = renderDataPage(source, fields, data, bundle);
    return { html: pageHtml(drawn.body, source.label, bundle), shown: source.label, warnings: drawn.warnings };
  }
  throw new Refused(`part is "document", "page:<name>" or "data:<source>", not "${part}".`);
}

export async function preview(s: Signed, l: Loaded, asked: Record<string, unknown>) {
  const { bundle, showing, warnings } = await drawable(s, l.db, asked.bundle);
  const part = typeof asked.part === 'string' && asked.part ? asked.part : 'document';
  const page = drawing(l, bundle, part, (asked.on ?? {}) as Record<string, unknown>);
  const { browser: b } = await browser();
  const { pages, images } = await pageImages(await renderPdf(b, page.html), MAX_PREVIEW_PAGES);
  const files = s.sb.storage.from('files');
  await collectPreviews(files, s.company.id).catch(() => undefined);
  const out = [];
  for (const [i, img] of images.entries()) {
    const path = `${previewFolder(s.company.id)}/${Date.now()}-${createHash('sha256').update(img.png).digest('hex')}`;
    const up = await files.upload(path, img.png, { contentType: 'image/png', upsert: true });
    if (up.error) throw new Error(`The preview couldn't be stored: ${up.error.message}`);
    const signed = await files.createSignedUrl(path, LINK_SECONDS);
    if (signed.error || !signed.data) throw new Error(`The preview was stored but no link could be made: ${signed.error?.message}`);
    out.push({ page: i + 1, url: signed.data.signedUrl, width: img.width, height: img.height, bytes: img.png.length });
  }
  return {
    showing, shown: page.shown, pages, images: out,
    ...(pages > images.length ? { cut: `It has ${pages} pages; a preview shows the first ${MAX_PREVIEW_PAGES}.` } : {}),
    warnings: [...warnings, ...page.warnings],
  };
}

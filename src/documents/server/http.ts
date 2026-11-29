// The PDF function, /api/pdf (api/pdf.js): a PDF of any document, the same file whether a person,
// an agent (download_pdf) or the command line asks.
//
//   POST /api/pdf  { document: { kind, id } }   (id: the record's id or its number)
//   → { url, pages, bytes, sha256, name }
//
//   POST /api/pdf  { document, layout: "proposal-contract" }          a package from a layout
//   POST /api/pdf  { document, parts: [PartSpec…], numbering?: true }  a package of these parts
//   POST /api/pdf  { document, parts | layout, to: "<party id>" }      its copy for one recipient
//   → { url, pages, bytes, sha256, name, fileId, warnings }
//
// `to` makes the copy for that person or company: its pages' merge fields name them as the party
// (a bid package's copy for each vendor). `fileId` is the stored file's id in the company's folder
// (pdf-<sha256>), so marking a package as sent keeps the very file made here, uploaded once.
//
// A package (src/core/documents/package.ts) is the document with pages around it, and files from
// the company's folder of the `files` bucket or from the company's chosen Dropbox folders (read as
// the person, confined by src/files-server/download.ts): each document and page drawn on its own
// (so the document's pages are the pages it has alone), merged with the files, and stamped
// "Page N of M" through the whole PDF unless its layout says not to (./assemble.ts). Stored files
// that can't go in (missing or unreadable) and missing pages are left out, and `warnings` say so;
// Dropbox files that are outside the chosen folders, missing in Dropbox, or not a PDF, JPEG or PNG
// stop the request with a clear reason naming the file. The single-document request is unchanged:
// same file, no stamp.
//
// It also does agents' work on the document templates, { templates } and { preview } (./bundle.ts).
//
// It signs in as the person (their bearer token, src/agent/signin.ts), loads the company's data,
// builds the document with its kind's own builder, draws it with the company's active document
// templates (activeBundle: Standard when none is active or the active one can't be drawn) in a locked
// down browser (./guard.ts), stores the file in the company's folder of the `files` bucket as
// `pdf-<sha256>` (so the same content is stored once) and answers with a link signed for 10
// minutes. A link rather than the file: a package with photos passes Vercel's 4.5 MB response limit.
//
//   GET /api/pdf?probe=1  → { chromium, launchMs }
//
// launches the browser and says which it is, so a preview deployment proves Chromium starts on
// Vercel. It takes no input and answers only on a preview deployment (VERCEL_ENV=preview): it
// starts a browser for anyone who asks, so everywhere else, production and self-hosts off Vercel
// included, it's refused.
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isLinked, type Db } from '../../data';
import type { PluginBase } from '../../plugins/sdk';
import { documentRefs, findDocument, type DocumentKind, type DocumentRef } from '../../core/documents/kinds';
import { dataAt, dataSources } from '../../core/documents/data';
import { mergeFields } from '../../core/documents/merge';
import { layoutsFor, MAX_PARTS, resolveParts, LAYOUT_NAME, type PartSpec } from '../../core/documents/package';
import { partProblem } from '../../core/documents/layout-check';
import { json, loadCompany, signInRequest, supabaseSignIn, type SignIn, type SignedIn } from '../../agent/signin';
import type { PdfReply } from '../../agent/sdk';
import { ConnectionProblem, openConnection, type FilesEnv } from '../../files-server/connection';
import { Outside } from '../../files-server/confine';
import { KeyProblem } from '../../files-server/crypto';
import { downloadFile } from '../../files-server/download';
import { DropboxError } from '../../files-server/dropbox';
import type { FilesDeps } from '../../files-server/http';
import { renderDocument, type Bundle } from '../render';
import { STANDARD } from '../standard';
import { inlineBundle, storedDataUrl } from '../inline';
import { activeBundleState, problemText } from '../../core/documents/bundle';
import { STANDARD_FONTS } from './fonts';
import { browser } from './chromium';
import { pdfPages, renderPdf, stampDate } from './guard';
import { drawParts } from '../assemble';
import { isSupportedFileBytes, mergeParts, type PdfPart } from './assemble';
import { bundleWork } from './bundle';
import { freezeWork } from './freeze';

export interface PdfEnv extends FilesEnv {
  vercelEnv?: string; // VERCEL_ENV: 'production', 'preview' or 'development'
}

export type PdfFilesDeps = Pick<FilesDeps, 'fetch' | 'sleep'>;

const BUCKET = 'files';
const LINK_SECONDS = 10 * 60;

let standard: Promise<{ bundle: Bundle; bytes: number }> | undefined;
/** Standard with its fonts written in, once per instance. */
const inlinedStandard = () => (standard ??= inlineBundle(STANDARD, (path) => STANDARD_FONTS[path]));

/**
 * The company's active document templates with every file they name written in as data:: Standard's
 * Inter from the function's own copies, the company's images and fonts from its folder of the
 * `files` bucket. Standard (and why, for the log) when none is active or the active one can't be
 * drawn, as the app's document pages do.
 */
async function companyBundle(sb: SupabaseClient, companyId: string, db: Parameters<typeof activeBundleState>[0]): Promise<{ bundle: Bundle; bytes: number; look: string }> {
  const state = activeBundleState(db);
  if (!state.bundle.version) return { ...(await inlinedStandard()), look: state.problems.length ? `Standard: ${problemText(state.problems[0])}` : 'Standard' };
  const stored = state.bundle.stored ?? {};
  try {
    const inlined = await inlineBundle(state.bundle, async (path) => {
      if (STANDARD_FONTS[path]) return STANDARD_FONTS[path];
      const file = stored[path];
      if (!file) return undefined;
      const { data, error } = await sb.storage.from(BUCKET).download(`${companyId}/${file.fileId}`);
      if (error || !data) throw new Error(`${file.name} isn't in the company's files${error ? ` (${error.message})` : ''}.`);
      return storedDataUrl(path, file, new Uint8Array(await data.arrayBuffer()));
    });
    return { ...inlined, look: `version ${state.bundle.version.number}` };
  } catch (e) {
    return { ...(await inlinedStandard()), look: `Standard: version ${state.bundle.version.number} can't be drawn: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const unauthorized = (error: string, description: string) =>
  json(401, { error, error_description: description }, { 'www-authenticate': `Bearer error="${error}", error_description="${description}"` });

async function probe(env: PdfEnv) {
  if (env.vercelEnv !== 'preview') return json(404, { error: 'not_found', error_description: 'The probe is for preview deployments only.' });
  try {
    const { browser: b, launchMs } = await browser();
    return json(200, { chromium: await b.version(), launchMs });
  } catch (e) {
    return json(500, { error: 'launch_failed', error_description: e instanceof Error ? e.message : String(e) });
  }
}

/** What a request asks for: one document, or a package of it from a layout or from parts. */
interface Asked {
  document: { kind: string; id: string };
  layout?: string;
  parts?: PartSpec[];
  numbering?: boolean;
  to?: string;
  name?: string;
}

/** Reads `{ document: { kind, id }, layout? | parts?, to?, name? }`, or says what's wrong with it. */
function asked(body: unknown): Asked | string {
  const b = (body ?? {}) as { document?: { kind?: unknown; id?: unknown }; layout?: unknown; parts?: unknown; numbering?: unknown; to?: unknown; name?: unknown };
  const d = b.document;
  if (!d || typeof d.kind !== 'string' || !d.kind || typeof d.id !== 'string' || !d.id) return 'Send {"document": {"kind": "invoice", "id": "<its id or number>"}}.';
  const out: Asked = { document: { kind: d.kind, id: d.id } };
  if (b.layout !== undefined && b.parts !== undefined) return 'Send a layout or parts, not both.';
  if (b.layout !== undefined) {
    if (typeof b.layout !== 'string' || !LAYOUT_NAME.test(b.layout)) return 'A layout is named as its file is, e.g. "proposal-contract".';
    out.layout = b.layout;
  }
  if (b.parts !== undefined) {
    if (!Array.isArray(b.parts) || !b.parts.length || b.parts.length > MAX_PARTS) return `Send "parts" as a list of 1 to ${MAX_PARTS} parts.`;
    const why = b.parts.map((p) => partProblem(p, false)).find(Boolean);
    if (why) return why;
    out.parts = b.parts as PartSpec[];
  }
  if (b.numbering !== undefined) {
    if (typeof b.numbering !== 'boolean' || !out.parts) return '"numbering" (true or false) goes with "parts"; a layout says its own.';
    out.numbering = b.numbering;
  }
  if (b.to !== undefined) {
    if (typeof b.to !== 'string' || !b.to || (!out.parts && !out.layout)) return '"to" (a person\'s or company\'s id) goes with "parts" or a layout.';
    out.to = b.to;
  }
  if (b.name !== undefined) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 200 || /[\\/\0]/.test(b.name) || !out.parts) return '"name" goes with "parts" and must be 1 to 200 characters without slashes.';
    out.name = b.name.trim();
  }
  return out;
}

/** Serves /api/pdf. `signIn` and `filesDeps` are replaced only by tests. */
export async function handlePdfRequest(request: Request, env: PdfEnv, signIn: SignIn = supabaseSignIn, filesDeps: PdfFilesDeps = {}): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.searchParams.has('probe')) return probe(env);
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed', error_description: 'POST {"document": {"kind", "id"}}.' }, { allow: 'POST' });

  const signedIn = await signInRequest(request, env, signIn, unauthorized);
  if (signedIn instanceof Response) return signedIn;
  const { sb, company } = signedIn;
  const body = await request.json().catch(() => null);
  // the document templates' own work for agents (./bundle.ts): { templates } and { preview }
  const work = await bundleWork(signedIn, body);
  if (work) return work;
  // freezing a sent package for agents (./freeze.ts): { freeze }
  const frozen = await freezeWork(signedIn, body, { companyBundle, renderPartsPdf: (s, l, b, o) => renderPartsPdf(s, l, b, o, env, filesDeps) });
  if (frozen) return frozen;
  const ask = asked(body);
  if (typeof ask === 'string') return json(400, { error: 'invalid_request', error_description: ask });
  try {
    return ask.layout || ask.parts ? await makePackage(signedIn, ask, env, filesDeps) : await makePdf(sb, company, ask.document);
  } catch (e) {
    return json(500, { error: 'server_error', error_description: e instanceof Error ? e.message : String(e) });
  }
}

/** The reply when there's no such document. */
function notFound(kinds: DocumentKind[], asked: { kind: string; id: string }, company: { name: string }) {
  const kind = kinds.find((k) => k.id === asked.kind);
  return json(404, { error: 'not_found', error_description: kind ? `No ${kind.label.toLowerCase()} "${asked.id}" in ${company.name}.` : `No kind of document called "${asked.kind}". Kinds: ${kinds.map((k) => k.id).join(', ')}.` });
}

/** Stores a PDF in the company's folder as pdf-<sha256> and signs a link to it, or says why it couldn't. */
async function store(sb: SupabaseClient, companyId: string, pdf: Uint8Array, name: string): Promise<{ url: string; sha256: string; fileId: string } | Response> {
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  const path = `${companyId}/pdf-${sha256}`;
  const files = sb.storage.from(BUCKET);
  const uploaded = await files.upload(path, pdf, { contentType: 'application/pdf', upsert: true });
  if (uploaded.error) return json(500, { error: 'server_error', error_description: `The PDF couldn't be stored: ${uploaded.error.message}` });
  const signed = await files.createSignedUrl(path, LINK_SECONDS, { download: name });
  if (signed.error || !signed.data) return json(500, { error: 'server_error', error_description: `The PDF was stored but no link could be made: ${signed.error?.message}` });
  return { url: signed.data.signedUrl, sha256, fileId: `pdf-${sha256}` };
}

async function makePdf(sb: SupabaseClient, company: { id: string; name: string }, asked: { kind: string; id: string }): Promise<Response> {
  const t0 = performance.now();
  const { db, plugins } = await loadCompany(sb, company.id);
  const kinds = plugins.flatMap((p) => p.documentKinds ?? []);
  const found = findDocument(db, kinds, asked.kind, asked.id);
  if (!found) return notFound(kinds, asked, company);
  const model = found.kind.build(db, found.record);
  const date = found.kind.refs(db, [found.record])[0]?.date ?? '';
  const t1 = performance.now();

  const { bundle, bytes: fontBytes, look } = await companyBundle(sb, company.id, db);
  const html = renderDocument(model, bundle);
  const { browser: b } = await browser();
  const pdf = stampDate(await renderPdf(b, html), date);
  const t2 = performance.now();

  const name = `${model.name}.pdf`;
  const kept = await store(sb, company.id, pdf, name);
  if (kept instanceof Response) return kept;
  const t3 = performance.now();

  const reply: PdfReply = { url: kept.url, pages: pdfPages(pdf), bytes: pdf.length, sha256: kept.sha256, name, fileId: kept.fileId };
  const ms = (a: number, b: number) => Math.round(b - a);
  console.log(JSON.stringify({ pdf: name, pages: reply.pages, bytes: reply.bytes, htmlBytes: html.length, fontBytes, look, ms: { load: ms(t0, t1), render: ms(t1, t2), store: ms(t2, t3) } }));
  return json(200, reply);
}

/** A file of the job, from the company's folder of the bucket as the person: its bytes, or why it can't go in. */
async function jobFile(sb: SupabaseClient, companyId: string, file: { fileId: string; name: string }): Promise<Uint8Array | string> {
  const { data, error } = await sb.storage.from(BUCKET).download(`${companyId}/${file.fileId}`);
  if (error || !data) return `${file.name} isn't in the company's files${error ? ` (${error.message})` : ''}, so it's left out.`;
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * A file kept in the company's Dropbox, fetched by id inside the chosen folders: its bytes (a PDF,
 * JPEG or PNG), or the HTTP error response stopping the package download (outside the chosen
 * folders / missing in Dropbox, wrong file type, or Dropbox unavailable / not connected).
 */
async function dropboxFile(
  conn: () => Promise<Awaited<ReturnType<typeof openConnection>>>,
  file: { fileId: string; name: string },
): Promise<Uint8Array | Response> {
  let opened: Awaited<ReturnType<typeof openConnection>>;
  try {
    opened = await conn();
  } catch (e) {
    if (e instanceof ConnectionProblem) return json(e.status, { error: e.code, error_description: `Can't include ${file.name}: ${e.message}` });
    if (e instanceof KeyProblem) return json(500, { error: 'key_problem', error_description: `Can't include ${file.name}: ${e.message}` });
    throw e;
  }
  const id = file.fileId.slice('dropbox:'.length);
  let bytes: Uint8Array;
  try {
    ({ bytes } = await downloadFile(opened.session, opened.roots, id));
  } catch (e) {
    if (e instanceof Outside) {
      return json(403, { error: 'outside', error_description: `${file.name} isn't in the chosen Dropbox folders (it may have been moved out of them or deleted in Dropbox).` });
    }
    if (e instanceof DropboxError) {
      return json(e.kind === 'auth' ? 409 : 502, { error: `dropbox_${e.kind}`, error_description: `Couldn't read ${file.name} from Dropbox: ${e.message}` }, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {});
    }
    throw e;
  }
  if (!isSupportedFileBytes(bytes)) {
    return json(422, { error: 'unsupported_file', error_description: `${file.name} isn't a PDF, JPEG or PNG, so it can't go in a package.` });
  }
  return bytes;
}

/** Renders `parts` for one job (and optional document and recipient), merges with job and Dropbox files, and stores the PDF. */
async function renderPartsPdf(
  { sb, company, user }: SignedIn,
  { db, plugins }: { db: Db; plugins: PluginBase[] },
  { bundle, bytes: fontBytes, look }: { bundle: Bundle; bytes: number; look: string },
  opts: { jobId: string; ref?: DocumentRef; parts: PartSpec[]; numbering: boolean; to?: string; date: string; name: string },
  env: PdfEnv,
  filesDeps: PdfFilesDeps,
): Promise<PdfReply | Response> {
  const t0 = performance.now();
  const kinds = plugins.flatMap((p) => p.documentKinds ?? []);
  const at = dataAt(db, kinds, opts.jobId, opts.ref, opts.to);
  const sources = dataSources(plugins);
  const resolved = resolveParts(db, kinds, sources, at, opts.parts);
  // who sends it: the person asking, as the team knows them (the server has no signed-in session of its own)
  const me = db.team.find((t) => t.email?.toLowerCase() === user.email);
  const fields = { ...mergeFields(db, at), sender: { name: me?.name ?? user.name, email: me?.email ?? user.email } };
  const drawn = drawParts(resolved.pages, fields, Object.fromEntries(sources.map((s) => [s.id, s.build(db, at)])), bundle);
  const warnings = [...resolved.warnings, ...drawn.warnings];
  const t1 = performance.now();

  // Fetch Dropbox-linked files first (confined to the company's chosen folders) so a missing,
  // outside or unsupported file stops the request before rendering HTML pages.
  let fileMs = 0;
  let opened: Promise<Awaited<ReturnType<typeof openConnection>>> | undefined;
  const conn = () => (opened ??= openConnection(sb, company.id, env, filesDeps));
  const linkedBytes = new Map<number, Uint8Array>();
  for (const [i, part] of drawn.parts.entries()) {
    if ('html' in part || !isLinked(part.file.fileId)) continue;
    const started = performance.now();
    const got = await dropboxFile(conn, part.file);
    fileMs += performance.now() - started;
    if (got instanceof Response) return got;
    linkedBytes.set(i, got);
  }

  let b: Awaited<ReturnType<typeof browser>>['browser'] | undefined;
  const pdfs: PdfPart[] = [];
  let htmlBytes = 0;
  for (const [i, part] of drawn.parts.entries()) {
    if ('html' in part) {
      b ??= (await browser()).browser;
      htmlBytes += part.html.length;
      pdfs.push({ pdf: await renderPdf(b, part.html), name: part.title });
    } else if (linkedBytes.has(i)) {
      pdfs.push({ pdf: linkedBytes.get(i)!, name: part.file.name });
    } else {
      const started = performance.now();
      const bytes = await jobFile(sb, company.id, part.file);
      fileMs += performance.now() - started;
      if (typeof bytes === 'string') warnings.push(bytes);
      else pdfs.push({ pdf: bytes, name: part.file.name });
    }
  }
  const t2 = performance.now();
  const merged = await mergeParts(pdfs, { numbering: opts.numbering, date: opts.date });
  warnings.push(...merged.warnings);
  if (!merged.pages) return json(422, { error: 'empty_package', error_description: `Nothing could go in the package: ${warnings.join(' ')}` });
  const t3 = performance.now();

  const kept = await store(sb, company.id, merged.bytes, opts.name);
  if (kept instanceof Response) return kept;
  const t4 = performance.now();

  const reply: PdfReply = { url: kept.url, pages: merged.pages, bytes: merged.bytes.length, sha256: kept.sha256, name: opts.name, fileId: kept.fileId, warnings };
  const ms = (a: number, b: number) => Math.round(b - a);
  console.log(JSON.stringify({ pdf: opts.name, pages: reply.pages, bytes: reply.bytes, parts: drawn.parts.length, warnings: warnings.length, htmlBytes, fontBytes, look, ms: { load: ms(t0, t1), render: ms(t1, t2) - Math.round(fileMs), files: Math.round(fileMs), merge: ms(t2, t3), store: ms(t3, t4), total: ms(t0, t4) } }));
  return reply;
}

/**
 * A package of the document: from one of its kind's layouts (the company's active document
 * templates', else Standard's) or from the parts asked for. Each document and page is drawn on its
 * own, files are read from the company's folder, and everything is merged in order.
 */
async function makePackage(signedIn: SignedIn, ask: Asked, env: PdfEnv, filesDeps: PdfFilesDeps): Promise<Response> {
  const { sb, company } = signedIn;
  const loaded = await loadCompany(sb, company.id);
  const { db, plugins } = loaded;
  const kinds = plugins.flatMap((p) => p.documentKinds ?? []);
  const found = findDocument(db, kinds, ask.document.kind, ask.document.id);
  if (!found) return notFound(kinds, ask.document, company);
  const ref = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === found.record.id)!;
  const loadedBundle = await companyBundle(sb, company.id, db);
  let parts = ask.parts ?? [];
  let numbering = ask.numbering ?? true;
  let label = 'Package';
  if (ask.layout) {
    const layouts = layoutsFor(loadedBundle.bundle, found.kind.id);
    const layout = layouts.find((l) => l.name === ask.layout);
    if (!layout) return json(404, { error: 'not_found', error_description: `No layout "${ask.layout}" for ${found.kind.plural.toLowerCase()}. ${layouts.length ? `Layouts: ${layouts.map((l) => l.name).join(', ')}.` : 'There are none.'}` });
    ({ parts, numbering, label } = layout);
  }
  if (ask.to && !db.people.some((p) => p.id === ask.to) && !db.accounts.some((a) => a.id === ask.to)) return json(404, { error: 'not_found', error_description: `No person or company "${ask.to}" in ${company.name}.` });
  const name = ask.name ? `${ask.name}.pdf` : `${ref.name} - ${label}.pdf`;
  const reply = await renderPartsPdf(signedIn, loaded, loadedBundle, { jobId: ref.jobId, ref, parts, numbering, to: ask.to, date: ref.date, name }, env, filesDeps);
  return reply instanceof Response ? reply : json(200, reply);
}

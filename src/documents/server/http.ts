// The PDF function, /api/pdf (api/pdf.js): a PDF of any document, the same file whether a person,
// an agent (download_pdf) or the command line asks.
//
//   POST /api/pdf  { document: { kind, id } }   (id: the record's id or its number)
//   → { url, pages, bytes, sha256, name }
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
import { findDocument } from '../../core/documents/kinds';
import { json, loadCompany, signInRequest, supabaseSignIn, type AgentEnv, type SignIn } from '../../agent/signin';
import type { PdfReply } from '../../agent/sdk';
import { renderDocument, type Bundle } from '../render';
import { STANDARD } from '../standard';
import { inlineBundle, storedDataUrl } from '../inline';
import { activeBundleState, problemText } from '../../core/documents/bundle';
import { STANDARD_FONTS } from './fonts';
import { browser } from './chromium';
import { pdfPages, renderPdf, stampDate } from './guard';

export interface PdfEnv extends AgentEnv {
  vercelEnv?: string; // VERCEL_ENV: 'production', 'preview' or 'development'
}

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

/** Reads `{ document: { kind, id } }`, or says what's wrong with it. */
function documentAsked(body: unknown): { kind: string; id: string } | string {
  const d = (body as { document?: { kind?: unknown; id?: unknown } } | null)?.document;
  if (!d || typeof d.kind !== 'string' || !d.kind || typeof d.id !== 'string' || !d.id) return 'Send {"document": {"kind": "invoice", "id": "<its id or number>"}}.';
  return { kind: d.kind, id: d.id };
}

/** Serves /api/pdf. `signIn` is replaced only by tests. */
export async function handlePdfRequest(request: Request, env: PdfEnv, signIn: SignIn = supabaseSignIn): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.searchParams.has('probe')) return probe(env);
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed', error_description: 'POST {"document": {"kind", "id"}}.' }, { allow: 'POST' });

  const signedIn = await signInRequest(request, env, signIn, unauthorized);
  if (signedIn instanceof Response) return signedIn;
  const { sb, company } = signedIn;
  const asked = documentAsked(await request.json().catch(() => null));
  if (typeof asked === 'string') return json(400, { error: 'invalid_request', error_description: asked });
  try {
    return await makePdf(sb, company, asked);
  } catch (e) {
    return json(500, { error: 'server_error', error_description: e instanceof Error ? e.message : String(e) });
  }
}

async function makePdf(sb: SupabaseClient, company: { id: string; name: string }, asked: { kind: string; id: string }): Promise<Response> {
  const t0 = performance.now();
  const { db, plugins } = await loadCompany(sb, company.id);
  const kinds = plugins.flatMap((p) => p.documentKinds ?? []);
  const found = findDocument(db, kinds, asked.kind, asked.id);
  if (!found) {
    const kind = kinds.find((k) => k.id === asked.kind);
    return json(404, { error: 'not_found', error_description: kind ? `No ${kind.label.toLowerCase()} "${asked.id}" in ${company.name}.` : `No kind of document called "${asked.kind}". Kinds: ${kinds.map((k) => k.id).join(', ')}.` });
  }
  const model = found.kind.build(db, found.record);
  const date = found.kind.refs(db, [found.record])[0]?.date ?? '';
  const t1 = performance.now();

  const { bundle, bytes: fontBytes, look } = await companyBundle(sb, company.id, db);
  const html = renderDocument(model, bundle);
  const { browser: b } = await browser();
  const pdf = stampDate(await renderPdf(b, html), date);
  const t2 = performance.now();

  const sha256 = createHash('sha256').update(pdf).digest('hex');
  const path = `${company.id}/pdf-${sha256}`;
  const name = `${model.name}.pdf`;
  const files = sb.storage.from(BUCKET);
  const uploaded = await files.upload(path, pdf, { contentType: 'application/pdf', upsert: true });
  if (uploaded.error) return json(500, { error: 'server_error', error_description: `The PDF couldn't be stored: ${uploaded.error.message}` });
  const signed = await files.createSignedUrl(path, LINK_SECONDS, { download: name });
  if (signed.error || !signed.data) return json(500, { error: 'server_error', error_description: `The PDF was stored but no link could be made: ${signed.error?.message}` });
  const t3 = performance.now();

  const reply: PdfReply = { url: signed.data.signedUrl, pages: pdfPages(pdf), bytes: pdf.length, sha256, name };
  const ms = (a: number, b: number) => Math.round(b - a);
  console.log(JSON.stringify({ pdf: name, pages: reply.pages, bytes: reply.bytes, htmlBytes: html.length, fontBytes, look, ms: { load: ms(t0, t1), render: ms(t1, t2), store: ms(t2, t3) } }));
  return json(200, reply);
}

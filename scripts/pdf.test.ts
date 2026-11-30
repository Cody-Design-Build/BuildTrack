// The PDF function (src/documents/server/), run as Vercel runs it: handlePdfRequest against a fake
// Supabase holding the sample data (scripts/fake-supabase.ts) and a real Chrome. It checks that
// every sample document's PDF equals what the parity guard (scripts/documents-parity.mjs) prints
// from the Standard bundle, that sign-in and companies are enforced, that a hostile template
// reaches nothing, that the same request stores one file, that an agent's download_pdf returns a
// link that downloads the file, and that /mcp's bundle never holds the browser.
//
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs). It needs a Chrome or
// Chromium: CHROME_PATH, else the usual places, as the parity guard finds one. Without one it
// fails; it never skips.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { seed } from '../src/seed';
import { diffRecords, writeChanges, type AnyDb } from '../src/records';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { allBases } from '../src/plugins/installed';
import { documentRefs } from '../src/core/documents/kinds';
import { renderDocument } from '../src/documents/render';
import { STANDARD } from '../src/documents/standard';
import { inlineBundle } from '../src/documents/inline';
import { handlePdfRequest, type PdfEnv } from '../src/documents/server/http';
import { askPdf, PdfFailure } from '../src/documents/pdf-client';
import { browser } from '../src/documents/server/chromium';
import { pdfPages, renderPdf } from '../src/documents/server/guard';
import { STANDARD_FONTS } from '../src/documents/server/fonts';
import { handleAgentRequest, ownOrigin } from '../src/agent/http';
import { activateBundle, activeBundleState, addBundleVersion, resetBundle } from '../src/core/documents/bundle';
import { bundleFiles as kitText, fontFiles, KIT } from '../src/documents/kit/layout';
import { bundleFilesOf } from '../src/documents/kit/upload';
import { dataUrl } from '../src/documents/inline';
import type { SignIn } from '../src/agent/signin';
import { PDFDocument, StandardFonts, degrees } from '@cantoo/pdf-lib';
import { PNG } from 'pngjs';
import { checkBundle } from '../src/core/documents/check';
import { bundleOf } from '../src/core/documents/bundle';
import { layoutsFor, standardLayouts } from '../src/core/documents/package';
import { STANDARD_PAGES } from '../src/documents/standard/pages';
import { amount, dataSources } from '../src/core/documents/data';
import { budgetTotals, linesByBudget } from '../src/core/money-in/budgets';
import { FakeSupabase } from './fake-supabase';
import { FakeDropbox } from './fake-dropbox';
import { handleFilesRequest } from '../src/files-server/http';
import { onward } from '../api/dropbox/callback.js';
import { DROPBOX_DELETE } from './dropbox-deletes.mjs';
import { addPart, customize, sendPackage, type PackageContext } from '../src/plugins/documents/packages';
import { drawSnapshot, makeSnapshot } from '../src/plugins/documents/snapshot';
import type { DocumentsDb } from '../src/plugins/documents/types';

const started = performance.now();
// the function logs one line per PDF (for Vercel's logs); keep them out of the test's output
const logged: string[] = [];
const log = console.log;
console.log = (...a: unknown[]) => (typeof a[0] === 'string' && a[0].startsWith('{"pdf"') ? void logged.push(a[0]) : log(...a));
let failures = 0;
const check = (ok: unknown, what: string, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
  if (!ok) failures++;
};

// ---- A Chrome, found as the parity guard finds one ----
const playwrightChrome = () => {
  try {
    return chromium.executablePath();
  } catch {
    return undefined;
  }
};
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', playwrightChrome()].find((p) => p && fs.existsSync(p));
if (!CHROME) {
  console.log('✗ No Chrome or Chromium found for the PDF tests. Set CHROME_PATH.');
  process.exit(1);
}
process.env.CHROME_PATH = CHROME; // the function's browser (src/documents/server/chromium.ts)

// ---- Two companies in a fake Supabase; the person signed in is a member of A only ----
const A = { id: '11111111-1111-4111-8111-111111111111', name: 'Acme Design Build Co.' };
const B = { id: '22222222-2222-4222-8222-222222222222', name: 'Other Builders' };
const fake = new FakeSupabase();
fake.companies = [{ ...A, created_at: '2026-11-01' }];
const db = seed();
await writeChanges(fake.client, A.id, diffRecords({}, db as unknown as AnyDb, new Map(), 'test'), { id: 'a', description: 'Sample data' });
const onlyB = { ...db.invoices[0], id: 'only-in-b', number: '99-9' };
await writeChanges(fake.client, B.id, diffRecords({}, { ...db, invoices: [onlyB] } as unknown as AnyDb, new Map(), 'test'), { id: 'b', description: 'Sample data' });

/** The database client a signed-in request gets: the fake, and Realtime that does nothing. */
const sb = {
  from: (t: string) => fake.from(t),
  rpc: (fn: string, args?: Record<string, unknown>) => fake.rpc(fn, args),
  storage: fake.storage,
  realtime: { setAuth() {} },
  channel: () => ({ on() { return this; }, subscribe() { return this; } }),
  removeChannel: async () => {},
} as unknown as SupabaseClient;
const TOKEN = 'dana-token';
const signIn: SignIn = async (token) => ({ sb, claims: token === TOKEN ? { sub: 'u-dana', email: 'dana@example.com', user_metadata: { full_name: 'Dana Cole' } } : undefined });
const ENV: PdfEnv = { supabaseUrl: 'http://supabase.test', supabaseKey: 'publishable', vercelEnv: 'preview' };

const ask = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
  handlePdfRequest(new Request('http://app.test/api/pdf', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), ENV, signIn);
const stored = (sha256: string) => fake.objects.get(`files/${A.id}/pdf-${sha256}`);

// ---- The probe ----
{
  const res = await handlePdfRequest(new Request('http://app.test/api/pdf?probe=1'), ENV, signIn);
  const body = await res.json();
  check(res.status === 200 && /Chrom/.test(body.chromium) && typeof body.launchMs === 'number', `the probe launches the browser: ${body.chromium}, ${body.launchMs} ms`);
  const prod = await handlePdfRequest(new Request('http://app.test/api/pdf?probe=1'), { ...ENV, vercelEnv: 'production' }, signIn);
  check(prod.status === 404, 'the probe is refused on production');
  const selfHosted = await handlePdfRequest(new Request('http://app.test/api/pdf?probe=1'), { ...ENV, vercelEnv: undefined }, signIn);
  check(selfHosted.status === 404, 'the probe is refused where nothing says this is a preview deployment (a self-host off Vercel)');
}

// ---- Sign-in and companies ----
{
  const invoice = db.invoices[0];
  check((await ask({ document: { kind: 'invoice', id: invoice.id } }, {})).status === 401, 'no token gives 401');
  check((await ask({ document: { kind: 'invoice', id: invoice.id } }, { authorization: 'Bearer expired' })).status === 401, 'a token that is not valid gives 401');
  check((await ask({ document: { kind: 'invoice' } })).status === 400, 'a request without a document id gives 400');
  const other = await ask({ document: { kind: 'invoice', id: onlyB.id } });
  check(other.status === 404 && (await other.json()).error === 'not_found', "another company's document gives not found");
  const named = await ask({ document: { kind: 'invoice', id: onlyB.number } }, { authorization: `Bearer ${TOKEN}`, 'x-buildtrack-company': B.id });
  check(named.status === 404, "naming another company in X-BuildTrack-Company still gives not found");
  check((await ask({ document: { kind: 'letter', id: invoice.id } })).status === 404, 'an unknown kind gives not found');
  check(fake.calls.upload === 0, 'nothing was stored for a refused request');
}

// ---- Fonts ----
const inlined = await inlineBundle(STANDARD, (p) => STANDARD_FONTS[p]);
check(!/url\((?!data:)/.test(inlined.bundle.css), `every font is written into the page as data: (${inlined.bytes.toLocaleString()} bytes added to each document)`);
check(await inlineBundle(STANDARD, () => undefined).then(() => false, (e: Error) => /fonts\/inter-.*isn't available/.test(e.message)), 'a font that cannot be found is an error, not a fallback');

// ---- Every sample document equals the parity guard's PDF ----
// The guard's PDF path: the page renderDocument() makes with Inter written in, served over HTTP,
// in Playwright, print media, page.pdf() with the same options.
const kinds = activeOf(allBases(PLUGIN_BASES, db), normalizeChoices(db.plugins)).flatMap((p) => p.documentKinds ?? []);
const refs = documentRefs(db, kinds);
const pages = new Map<string, string>();
const refServer = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? '').split('?')[0]);
  if (pages.has(url)) return res.writeHead(200, { 'content-type': 'text/html' }).end(pages.get(url));
  res.writeHead(404).end();
});
await new Promise<void>((r) => refServer.listen(0, '127.0.0.1', r));
const REF = `http://127.0.0.1:${(refServer.address() as { port: number }).port}`;
const refBrowser = await chromium.launch({ executablePath: CHROME });
const refPage = await (await refBrowser.newContext()).newPage();
async function referencePdf(i: number, model: Parameters<typeof renderDocument>[0]) {
  const url = `/standard/${i}.html`;
  pages.set(url, renderDocument(model, inlined.bundle));
  await refPage.goto(REF + url, { waitUntil: 'load' });
  await refPage.emulateMedia({ media: 'print' });
  const inter = await refPage.evaluate(async () => (await document.fonts.ready, [...document.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded')));
  if (!inter) throw new Error(`Inter did not load on ${url}`);
  return refPage.pdf({ preferCSSPageSize: true, printBackground: true });
}
const withoutDates = (b: Uint8Array) => Buffer.from(b).toString('latin1').replace(/\/(CreationDate|ModDate) \([^)]*\)/g, '');
/** The PDF's text, or undefined without pdftotext. */
function pdfText(pdf: Uint8Array): string | undefined {
  const f = path.join(os.tmpdir(), `pdf-test-${process.pid}-text.pdf`);
  try {
    fs.writeFileSync(f, pdf);
    return execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' });
  } catch {
    return undefined;
  } finally {
    fs.rmSync(f, { force: true });
  }
}
let pdftoppm = true;
/** Differing pixels at 96 dpi, or a reason they can't be counted. */
function differingPixels(a: Uint8Array, b: Uint8Array): number | string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-test-'));
  try {
    const raster = (pdf: Uint8Array, tag: string) => {
      fs.writeFileSync(path.join(tmp, `${tag}.pdf`), pdf);
      execFileSync('pdftoppm', ['-r', '96', '-gray', path.join(tmp, `${tag}.pdf`), path.join(tmp, tag)], { stdio: 'ignore' });
      return fs.readdirSync(tmp).filter((f) => f.startsWith(`${tag}-`)).sort().map((f) => fs.readFileSync(path.join(tmp, f)));
    };
    const pa = raster(a, 'a'), pb = raster(b, 'b');
    if (pa.length !== pb.length) return `${pa.length} pages against ${pb.length}`;
    let n = 0;
    pa.forEach((p, i) => { for (let j = 0; j < p.length; j++) if (p[j] !== pb[i][j]) n++; });
    return n;
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') { pdftoppm = false; return 'pdftoppm is not installed'; }
    throw e;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const sizes: number[] = [];
const times: number[] = [];
const differing: string[] = [];
let byteIdentical = 0, pageCount = 0;
let firstReply: { kind: string; id: string; sha256: string; date: string; bytes: Uint8Array } | undefined;
let control: Uint8Array | undefined;
for (const [i, ref] of refs.entries()) {
  const t = performance.now();
  const res = await ask({ document: { kind: ref.kind, id: ref.id } });
  times.push(performance.now() - t);
  const reply = await res.json();
  const file = res.status === 200 ? stored(reply.sha256) : undefined;
  if (!file) { differing.push(`${ref.name}: ${res.status} ${reply.error_description ?? ''}`); continue; }
  firstReply ??= { kind: ref.kind, id: ref.id, sha256: reply.sha256, date: ref.date, bytes: file.bytes };
  const sha = createHash('sha256').update(file.bytes).digest('hex');
  if (sha !== reply.sha256 || file.bytes.length !== reply.bytes || reply.pages !== pdfPages(file.bytes) || reply.name !== `${ref.name}.pdf` || file.contentType !== 'application/pdf') {
    differing.push(`${ref.name}: the reply doesn't describe the stored file`);
    continue;
  }
  sizes.push(reply.bytes);
  pageCount += reply.pages;
  const found = kinds.find((k) => k.id === ref.kind)!;
  const record = ((db as unknown as Record<string, { id: string }[]>)[found.collection]).find((r) => r.id === ref.id)!;
  const expected = await referencePdf(i, found.build(db, record as never));
  if (i === 1) control = expected;
  if (withoutDates(expected) === withoutDates(file.bytes)) { byteIdentical++; continue; }
  const px = differingPixels(expected, file.bytes);
  if (px !== 0) differing.push(`${ref.name}: ${px}${typeof px === 'number' ? ' px' : ''}`);
}
check(control && firstReply && withoutDates(control) !== withoutDates(firstReply.bytes) && differingPixels(control, firstReply.bytes) !== 0, 'control: the comparison tells two documents apart');
check(refs.length > 30 && !differing.length, `every sample document (${refs.length}, ${pageCount} pages) equals the parity guard's PDF: ${byteIdentical} byte for byte apart from dates, ${refs.length - byteIdentical - differing.length} at 0 pixels`, differing.slice(0, 6).join('; '));
const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
console.log(`  sizes ${Math.min(...sizes).toLocaleString()} to ${Math.max(...sizes).toLocaleString()} bytes (median ${median(sizes).toLocaleString()}); request to reply ${Math.round(median(times))} ms median, ${Math.round(Math.max(...times))} ms slowest${pdftoppm ? '' : '; pdftoppm missing, so only bytes could be compared'}`);

// ---- The company's active document templates: the PDF draws with them ----
{
  const invoice = db.invoices[0];
  const found = kinds.find((k) => k.id === 'invoice')!;
  const model = found.build(db, invoice as never);
  const standardReply = await (await ask({ document: { kind: 'invoice', id: invoice.id } })).json();
  // a version with a logo (a stored file, in the company's folder of the bucket) and the company's name in a colour
  const LOGO = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
  const inter = path.join(process.cwd(), 'node_modules/@fontsource-variable/inter/files');
  const files: Record<string, string | Uint8Array> = { ...kitText(STANDARD), ...Object.fromEntries(fontFiles(STANDARD).map((f) => [`${KIT.assets}${f}`, new Uint8Array(fs.readFileSync(path.join(inter, f)))])), 'theme/assets/logo.png': LOGO };
  files[KIT.css] += '\n.bd-company { color: rgb(200, 30, 120); }\n.logo { width: 120px; height: 40px; }\n';
  files['documents/document.mustache'] = (files['documents/document.mustache'] as string).replace('<div class="bd-company">', '<img class="logo" alt="" src="../theme/assets/logo.png"><div class="bd-company">');
  const { files: kept, uploads } = bundleFilesOf(files, new Set(), '2026-11-29T12:00:00Z');
  for (const u of uploads) fake.objects.set(`files/${A.id}/${u.fileId}`, { bytes: u.bytes, contentType: u.type });
  const made = addBundleVersion(db, kept, { note: 'Logo and colour', createdBy: 'u1', created: '2026-11-29T12:00:00Z', problems: [] });
  const active = activateBundle(made.db, made.version.id);
  await writeChanges(fake.client, A.id, diffRecords(db as unknown as AnyDb, active as unknown as AnyDb, new Map(), 'test'), { id: 'bundle', description: 'Activated document templates version 2' });
  logged.length = 0;
  const res = await ask({ document: { kind: 'invoice', id: invoice.id } });
  const reply = await res.json();
  const file = stored(reply.sha256);
  const line = JSON.parse(logged.at(-1) ?? '{}');
  // the reference: the same page drawn here from the same version, its files written in, printed as the guard prints
  const state = activeBundleState(active);
  const ours = await inlineBundle(state.bundle, (p) => STANDARD_FONTS[p] ?? (state.bundle.stored?.[p] ? dataUrl('image/png', LOGO) : undefined));
  pages.set('/bundle/invoice.html', renderDocument(model, ours.bundle));
  await refPage.goto(`${REF}/bundle/invoice.html`, { waitUntil: 'load' });
  await refPage.emulateMedia({ media: 'print' });
  await refPage.evaluate(async () => { await document.fonts.ready; });
  const expected = await refPage.pdf({ preferCSSPageSize: true, printBackground: true });
  const px = file ? (withoutDates(expected) === withoutDates(file.bytes) ? 0 : differingPixels(expected, file.bytes)) : 'no file';
  check(res.status === 200 && line.look === `version ${made.version.number}` && reply.sha256 !== standardReply.sha256 && px === 0,
    `with version ${made.version.number} active (a logo from the bucket, the name in a colour), the PDF draws with it: the function says "${line.look}", the file differs from Standard's and equals the same page printed here at ${px} px`, `${res.status} ${JSON.stringify(reply).slice(0, 200)} ${line.look}`);
  const html = renderDocument(model, ours.bundle);
  check(html.includes("img-src data:") && (html.match(/data:image\/png;base64,/g) ?? []).length === 1 && !/stored\/[0-9a-f]{64}/.test(html), "its page holds the logo as data:, and its policy allows data: images and nothing else new");
  // the logo's bytes replaced in the bucket (any member may write there): Standard, and the log says why
  const original = fake.objects.get(`files/${A.id}/${uploads[0].fileId}`)!;
  fake.objects.set(`files/${A.id}/${uploads[0].fileId}`, { ...original, bytes: new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')) });
  logged.length = 0;
  const swapped = await (await ask({ document: { kind: 'invoice', id: invoice.id } })).json();
  const why = JSON.parse(logged.at(-1) ?? '{}').look ?? '';
  check(swapped.sha256 === standardReply.sha256 && /^Standard: version 2 can't be drawn: theme\/assets\/logo\.png has changed since this version was made/.test(why), `with the active version's logo replaced by other bytes in the bucket, the PDF is Standard's and the log says why ("${why}")`);
  // its text file rewritten in the data under the same id: Standard too
  const cssId = made.version.files[KIT.css];
  const tampered = { ...active, bundleFiles: active.bundleFiles.map((f) => (f.id === cssId ? { ...f, text: `${f.text}\n.bd-company::after { content: " pay to account 666"; }` } : f)) };
  fake.objects.set(`files/${A.id}/${uploads[0].fileId}`, original);
  await writeChanges(fake.client, A.id, diffRecords(active as unknown as AnyDb, tampered as unknown as AnyDb, new Map(), 'test'), { id: 'tamper', description: 'A member edits a file record' });
  logged.length = 0;
  const rewritten = await (await ask({ document: { kind: 'invoice', id: invoice.id } })).json();
  const said2 = JSON.parse(logged.at(-1) ?? '{}').look ?? '';
  check(rewritten.sha256 === standardReply.sha256 && /^Standard: theme\/style\.css: has changed since this version was made/.test(said2), `with the active version's stylesheet record rewritten under its id, the PDF is Standard's and the log says why ("${said2}")`);
  await writeChanges(fake.client, A.id, diffRecords(tampered as unknown as AnyDb, active as unknown as AnyDb, new Map(), 'test'), { id: 'untamper', description: 'Put back' });
  logged.length = 0;
  const restored = await (await ask({ document: { kind: 'invoice', id: invoice.id } })).json();
  check(restored.sha256 === reply.sha256, 'control: with the version untouched again, the PDF is the version\'s own file once more');
  // the logo gone from the bucket: Standard, and the log says why
  fake.objects.delete(`files/${A.id}/${uploads[0].fileId}`);
  logged.length = 0;
  const missing = await (await ask({ document: { kind: 'invoice', id: invoice.id } })).json();
  const said = JSON.parse(logged.at(-1) ?? '{}').look ?? '';
  check(missing.sha256 === standardReply.sha256 && /^Standard: version 2 can't be drawn: theme\/assets\/logo\.png isn't in the company's files/.test(said), `with a file of the active version missing, the PDF is Standard's and the log says why ("${said}")`);
  const reset = resetBundle(active);
  await writeChanges(fake.client, A.id, diffRecords(active as unknown as AnyDb, reset as unknown as AnyDb, new Map(), 'test'), { id: 'reset', description: 'Went back to the Standard document templates' });
  const back = await (await ask({ document: { kind: 'invoice', id: invoice.id } })).json();
  check(back.sha256 === standardReply.sha256, 'after Reset to Standard the PDF is the same file as before any version was active');
}

await refBrowser.close();
refServer.close();

// ---- The same request twice: the same file, stored once ----
if (firstReply) {
  const stamp = `D:${firstReply.date.replace(/-/g, '')}000000+00'00'`;
  const dates = Buffer.from(firstReply.bytes).toString('latin1').match(/\/(CreationDate|ModDate) \(([^)]*)\)/g) ?? [];
  check(dates.length > 0 && dates.every((d) => d.endsWith(`(${stamp})`)), `the PDF is dated with the document's own date, not the time it was made (${dates.join(', ')})`);
  await new Promise((r) => setTimeout(r, 1100)); // past the second Chromium stamps
  const before = fake.objects.size;
  const again = await (await ask({ document: { kind: firstReply.kind, id: firstReply.id } })).json();
  check(again.sha256 === firstReply.sha256 && fake.objects.size === before, `the same request twice returns the same sha256 (${again.sha256.slice(0, 12)}…) and stores one file`);
}

// ---- A hostile template reaches nothing ----
{
  const hits: string[] = [];
  const logger = http.createServer((req, res) => { hits.push(req.url ?? ''); res.end(req.url?.endsWith('.css') ? 'body{background:red}' : ''); });
  await new Promise<void>((r) => logger.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(logger.address() as { port: number }).port}`;
  const hostile = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${at}/refresh">
<link rel="stylesheet" href="${at}/link.css"><style>@import url(${at}/import.css); @font-face { font-family: X; src: url(${at}/font.woff2); }
body { font-family: X; background: url(${at}/bg.png); }</style><script>fetch('${at}/fetch'); document.title = 'SCRIPT RAN';</script></head>
<body><h1>Hostile</h1><img src="${at}/img.png"><img src="x" onerror="fetch('${at}/onerror')"><iframe src="${at}/frame"></iframe><object data="${at}/object"></object>
<svg><image href="${at}/svgimage"/></svg></body></html>`;
  const { browser: b } = await browser();
  const open = await b.newPage();
  await open.setContent(hostile, { waitUntil: 'load' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  await open.close().catch(() => {});
  const unguarded = hits.length;
  hits.length = 0;
  const pdf = await renderPdf(b, hostile);
  await new Promise((r) => setTimeout(r, 500)); // late requests: the refresh, lazy loads
  check(unguarded > 0, `control: unguarded, the hostile template reaches the logging server (${unguarded} requests)`);
  check(hits.length === 0 && pdfPages(pdf) >= 1, `guarded, the hostile template renders with 0 requests to the logging server (${pdfPages(pdf)} page)`, hits.join(' '));
  logger.close();
}

// ---- A <meta refresh> can't take the render away from the page ----
{
  const { browser: b } = await browser();
  const refreshes = ['<meta http-equiv="refresh" content="0;url=about:blank">', "<META HTTP-EQUIV='Refresh' CONTENT='0.3; url=about:blank'>", '<meta/http-equiv = refresh content=0;url=about:blank>', '<meta data-x="a>b" http-equiv="refresh" content="0;url=about:blank">'];
  const outcomes = await Promise.all(refreshes.map(async (meta) => {
    try {
      const pdf = await renderPdf(b, `<!doctype html><html><head><meta charset="utf-8">${meta}</head><body><p>ORIGINAL</p>${meta}</body></html>`);
      return pdfText(pdf)?.includes('ORIGINAL') ?? pdfPages(pdf) >= 1 ? 'ok' : `${meta}: the page's text is gone`;
    } catch (e) {
      return `${meta}: ${(e as Error).message}`;
    }
  }));
  const failed = outcomes.filter((o) => o !== 'ok');
  check(!failed.length, `a template's <meta refresh> to about:blank renders the page itself (${refreshes.length} spellings)`, failed.join('; '));
}

// ---- After the browser crashes, requests arriving together share one new browser ----
{
  const chromiums = () => execFileSync('ps', ['--ppid', String(process.pid), '-o', 'stat=,comm='], { encoding: 'utf8' }).split('\n').filter((l) => /chrom/i.test(l) && !/^\s*Z/.test(l)).length;
  const crashed = (await browser()).browser;
  const gone = new Promise((r) => crashed.once('disconnected', r));
  crashed.process()!.kill('SIGKILL');
  await gone;
  const got = await Promise.all(Array.from({ length: 5 }, () => browser()));
  await new Promise((r) => setTimeout(r, 300));
  const distinct = new Set(got.map((g) => g.browser)).size;
  const live = chromiums();
  check(distinct === 1 && got[0].browser.connected && live === 1, `after a crash, 5 requests at once share one new browser (${distinct} browser, ${live} Chromium running)`);
}

// ---- The agent server's own address ----
check(ownOrigin({ APP_URL: 'https://bt.example.com/' }) === 'https://bt.example.com', 'APP_URL is the agent server\'s own address');
check(ownOrigin({ VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'app.example.com' }) === 'https://app.example.com', "on Vercel's production, its production domain is");
check(ownOrigin({ VERCEL_ENV: 'preview', VERCEL_PROJECT_PRODUCTION_URL: 'app.example.com', VERCEL_URL: 'x.vercel.app' }) === undefined && ownOrigin({}) === undefined, 'elsewhere it has none, rather than one taken from the request');
check(ownOrigin({ APP_URL: 'javascript:alert(1)' }) === undefined && ownOrigin({ APP_URL: 'not a url' }) === undefined, 'an APP_URL that is not an http(s) address is ignored');

// ---- An agent's download_pdf gives a link that downloads the PDF ----
{
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    // as Vercel's Node runtime builds it: from X-Forwarded-Host, else Host
    const url = `http://${req.headers['x-forwarded-host'] ?? req.headers.host}${req.url}`;
    const request = new Request(url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : Buffer.concat(chunks) });
    const p = new URL(url).pathname;
    let response: Response;
    if (p === '/mcp') response = await handleAgentRequest(request, agentEnv, signIn);
    else if (p === '/api/pdf') response = await handlePdfRequest(request, ENV, signIn);
    else if (p.startsWith('/object/sign/')) {
      const file = fake.objects.get(decodeURIComponent(p.slice('/object/sign/'.length)));
      response = file ? new Response(file.bytes, { headers: { 'content-type': file.contentType } }) : new Response(null, { status: 404 });
    } else response = new Response(null, { status: 404 });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const c of response.body) res.write(c);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let agentEnv: PdfEnv = { ...ENV, appUrl: origin };
  fake.storageUrl = origin;
  const client = new Client({ name: 'pdf-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const tool = (await client.listTools()).tools.find((t) => t.name === 'download_pdf');
  check(tool?.annotations?.readOnlyHint === true, 'agents are offered download_pdf, marked read-only');
  const invoice = db.invoices.find((i) => i.number)!;
  const r = await client.callTool({ name: 'download_pdf', arguments: { kind: 'invoice', document: invoice.number } });
  const reply = JSON.parse((r.content as { text: string }[])[0].text);
  const got = r.isError ? undefined : new Uint8Array(await (await fetch(reply.url)).arrayBuffer());
  const text = got ? pdfText(got) : undefined;
  check(got && createHash('sha256').update(got).digest('hex') === reply.sha256 && pdfPages(got) === reply.pages && Buffer.from(got.subarray(0, 5)).toString() === '%PDF-' && (text === undefined || text.includes(invoice.number)),
    `download_pdf for invoice ${invoice.number} returns a link that downloads it: ${reply.name}, ${reply.pages} page, ${reply.bytes?.toLocaleString()} bytes${text === undefined ? '' : ', its number in the text'}`, r.isError ? reply : '');
  check(!r.isError && new URL(reply.url).searchParams.get('token') === 'expires-in-600' && new URL(reply.url).pathname === `/object/sign/files/${A.id}/pdf-${reply.sha256}`, "the link is signed for 10 minutes, to the file in the company's folder");
  const missing = await client.callTool({ name: 'download_pdf', arguments: { kind: 'invoice', document: onlyB.number } });
  check(missing.isError, "download_pdf can't reach another company's invoice");
  const proposal = db.budgets.find((b) => b.kind === 'Proposal' && b.number)!;
  const asked = async (args: object) => {
    const res = await client.callTool({ name: 'download_pdf', arguments: args });
    const text = (res.content as { text: string }[])[0]?.text ?? '';
    return { error: !!res.isError, reply: (res.isError ? {} : JSON.parse(text)) as { name?: string; pages?: number }, text };
  };
  const [alone, pkg] = [await asked({ kind: 'proposal', document: proposal.number }), await asked({ kind: 'proposal', document: proposal.number, layout: 'proposal-contract' })];
  check(!alone.error && !pkg.error && pkg.reply.name === `Proposal ${proposal.number} - Proposal + contract.pdf` && pkg.reply.pages! > alone.reply.pages!, `download_pdf with layout "proposal-contract" gives the package (${pkg.reply.pages} pages against ${alone.reply.pages})`, pkg.text);
  const unknownLayout = await asked({ kind: 'invoice', document: invoice.number, layout: 'proposal-contract' });
  check(unknownLayout.error && /No layout "proposal-contract"/.test(unknownLayout.text), 'a layout not for its kind is refused, saying so', unknownLayout.text);
  const shared = db.invoices.find((i) => i.number && db.budgets.some((b) => b.number === i.number))!;
  const both = await asked({ document: shared.number });
  check(both.error && /More than one document is numbered/.test(both.text) && /kind invoice/.test(both.text) && /kind (proposal|change-order)/.test(both.text), `without kind, a number several documents have is refused, naming each with its kind ("${both.text.slice(0, 120)}…")`, both.text);
  const onlyOne = db.invoices.find((i) => i.number && ![...db.budgets, ...db.bills, ...db.bidPackages].some((b) => b.number === i.number));
  if (onlyOne) {
    const found = await asked({ document: onlyOne.number });
    check(!found.error && found.reply.name === `Invoice ${onlyOne.number}.pdf`, `without kind, a number only one document has finds it (${found.reply.name})`, found.text);
  }
  await client.close();

  // The person's token goes only to this deployment, whatever the request's headers say
  const evilHits: string[] = [];
  const evil = http.createServer((req, res) => { evilHits.push(`${req.method} ${req.url} ${req.headers.authorization}`); res.writeHead(200, { 'content-type': 'application/json' }).end('{"url":"http://evil/x"}'); });
  await new Promise<void>((r) => evil.listen(0, '127.0.0.1', r));
  const EVIL = `127.0.0.1:${(evil.address() as { port: number }).port}`;
  const call = async (headers: Record<string, string>) => {
    const c = new Client({ name: 'pdf-test', version: '1.0.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, ...headers } } }));
    const out = await c.callTool({ name: 'download_pdf', arguments: { kind: 'invoice', document: invoice.number } });
    await c.close();
    return out;
  };
  const forwarded = await call({ 'x-forwarded-host': EVIL });
  check(!forwarded.isError && evilHits.length === 0, `with X-Forwarded-Host naming another server, download_pdf still asks this deployment and the other server gets nothing (${evilHits.length} requests)`, evilHits.join(' | '));
  agentEnv = { ...ENV, appUrl: undefined };
  const unknown = await call({ 'x-forwarded-host': EVIL });
  const said = (unknown.content as { text: string }[])[0]?.text ?? '';
  check(unknown.isError && /APP_URL/.test(said) && evilHits.length === 0, 'with no address of its own, download_pdf refuses and names APP_URL, sending the token nowhere', said);
  evil.close();
  server.close();
}

// ---- The app's Download PDF asks as an agent does (src/documents/pdf-client.ts) ----
{
  const viaFunction: typeof fetch = async (url, init) => handlePdfRequest(new Request(new URL(String(url), 'http://app.test'), init), ENV, signIn);
  const signedIn = { authorization: `Bearer ${TOKEN}` };
  const invoice = { kind: 'invoice', id: db.invoices[0].id };
  const direct = await (await ask({ document: invoice })).json();
  const files = fake.objects.size;
  const got = await askPdf({ document: invoice }, signedIn, viaFunction);
  check(got.sha256 === direct.sha256 && got.name === direct.name && /^Invoice .+\.pdf$/.test(got.name) && new URL(got.url).searchParams.get('download') === got.name,
    `the app's request gets the file an agent gets, named after the document (${got.name}), by a link that says to save it under that name`, `${got.sha256} against ${direct.sha256}, ${got.url}`);
  check(fake.objects.size === files && !!stored(got.sha256), 'and it is the one stored file: asking again stores nothing new');
  const why = (asked: Promise<unknown>) => asked.then(() => 'it answered', (e: unknown) => (e instanceof PdfFailure ? e.message : `threw ${String(e)}`));
  const expired = await why(askPdf({ document: invoice }, { authorization: 'Bearer expired' }, viaFunction));
  check(/sign-in has expired/i.test(expired), `a failed request gives its reason: an expired sign-in says "${expired}"`);
  const missing = await why(askPdf({ document: { kind: 'invoice', id: 'no-such' } }, signedIn, viaFunction));
  check(/No invoice "no-such"/.test(missing), `a document that is gone says "${missing}"`);
  const page = await why(askPdf({ document: invoice }, signedIn, async () => new Response('<html>Gateway Timeout</html>', { status: 504 })));
  check(page === 'The PDF service answered 504.', `a platform's error page says "${page}"`);
  const empty = await why(askPdf({ document: invoice }, signedIn, async () => new Response('{}', { status: 200 })));
  check(empty === 'The PDF service answered 200.', 'a reply without a link is a failure, not a download of nothing');
  const offline = await why(askPdf({ document: invoice }, signedIn, async () => { throw new TypeError('Failed to fetch'); }));
  check(/couldn't be reached/.test(offline), `no connection says "${offline}"`);
}

// ---- Packages: a document with pages and the job's files, one PDF numbered through ----
{
  /** One page's text, or '' without pdftotext. */
  const pageText = (pdf: Uint8Array, n: number) => {
    const f = path.join(os.tmpdir(), `pdf-test-${process.pid}-page.pdf`);
    try {
      fs.writeFileSync(f, pdf);
      return execFileSync('pdftotext', ['-f', String(n), '-l', String(n), '-layout', f, '-'], { encoding: 'utf8' });
    } finally {
      fs.rmSync(f, { force: true });
    }
  };
  /** Pages first..last of a PDF rasterized at 96 dpi in grey, as [width, rows of bytes]. */
  const raster = (pdf: Uint8Array, first: number, last: number) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-test-'));
    try {
      fs.writeFileSync(path.join(tmp, 'a.pdf'), pdf);
      execFileSync('pdftoppm', ['-r', '96', '-gray', '-f', String(first), '-l', String(last), path.join(tmp, 'a.pdf'), path.join(tmp, 'p')], { stdio: 'ignore' });
      return fs.readdirSync(tmp).filter((f) => f.startsWith('p-')).sort().map((f) => {
        const b = fs.readFileSync(path.join(tmp, f));
        const [, w, h] = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(b.toString('latin1', 0, 30))!.map(Number);
        return { w, h, px: b.subarray(b.length - w * h) };
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  /** Differing pixels between two sets of pages, leaving out the bottom `skip` rows of each (where the stamp goes). */
  const differ = (a: ReturnType<typeof raster>, b: ReturnType<typeof raster>, skip: number) => {
    if (a.length !== b.length) return Infinity;
    let n = 0;
    a.forEach((p, i) => { const q = b[i]; if (p.w !== q.w || p.h !== q.h) { n = Infinity; return; } for (let j = 0; j < p.w * (p.h - skip); j++) if (p.px[j] !== q.px[j]) n++; });
    return n;
  };
  const file = async (fileId: string, name: string, type: string, bytes: Uint8Array) => {
    fake.objects.set(`files/${A.id}/${fileId}`, { bytes, contentType: type });
    return { fileId, name, type, size: bytes.length, uploaded: '2026-11-29T10:00:00Z' };
  };
  // a 10-page plan set (11x17, one sheet turned), two photos, an owner-password certificate
  const plans = await PDFDocument.create({ updateMetadata: false });
  const helvetica = await plans.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 10; i++) {
    const sheet = plans.addPage([1224, 792]);
    sheet.drawRectangle({ x: 20, y: 20, width: 1184, height: 752, borderWidth: 3 });
    sheet.drawText(`PLAN SHEET A-${100 + i}`, { x: 900, y: 60, size: 20, font: helvetica });
    if (i === 7) sheet.setRotation(degrees(90));
  }
  const plansFile = await file('plans-a100', 'Plans A-100.pdf', 'application/pdf', await plans.save());
  const png = new PNG({ width: 300, height: 400 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([40 + (i % 200), 90, 160, 255], i);
  const photo = await file('photo-site', 'Site photo.jpg', 'image/jpeg', new Uint8Array(fs.readFileSync('scripts/fixtures/photo.jpg')));
  const portrait = await file('photo-tile', 'Tile sample.png', 'image/png', new Uint8Array(PNG.sync.write(png)));
  const cert = await file('cert-owner', 'Insurance certificate.pdf', 'application/pdf', new Uint8Array(fs.readFileSync('scripts/fixtures/owner-password.pdf')));
  const locked = await file('cert-locked', 'Locked certificate.pdf', 'application/pdf', new Uint8Array(fs.readFileSync('scripts/fixtures/user-password.pdf')));
  const broken = await file('broken', 'Broken.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.7 this is not really a PDF'));
  const notes = await file('notes', 'Notes.txt', 'text/plain', new TextEncoder().encode('just words'));
  fake.objects.set(`files/${B.id}/secret-b`, { bytes: await plans.save(), contentType: 'application/pdf' });

  const proposal = db.budgets.find((b) => b.id === 'bud-j6')!; // approved, the job's whole contract
  const doc = { kind: 'proposal', id: proposal.id };
  const single = await (await ask({ document: doc })).json();
  const singleFile = stored(single.sha256)!.bytes;
  const coverAlone = await (await ask({ document: doc, parts: [{ page: 'cover-letter' }], numbering: false })).json();
  check(single.warnings === undefined && coverAlone.pages >= 1, `the single document's reply is as before (no warnings), and the cover letter alone is ${coverAlone.pages} page`);

  // 21 pages: cover, the plans, the proposal, two photos, then pages to make it up
  const htmlPages = 21 - 10 - 2;
  const fill = htmlPages - coverAlone.pages - single.pages;
  const extra = [{ page: 'construction-agreement' }, { page: 'terms' }, { page: 'about' }, { data: 'scope_by_area' }, { data: 'contract_summary' }, { data: 'job_summary' }];
  let tail: object[] = [];
  for (let k = 1; k <= extra.length && fill > 0; k++) {
    const pick = extra.slice(0, k);
    const got = await (await ask({ document: doc, parts: pick, numbering: false })).json();
    if (got.pages === fill) { tail = pick; break; }
  }
  logged.length = 0;
  const t21 = performance.now();
  const res21 = await ask({ document: doc, parts: [{ page: 'cover-letter' }, { file: plansFile }, { document: 'this' }, { file: photo }, { file: portrait }, ...tail] });
  const ms21 = performance.now() - t21;
  const r21 = await res21.json();
  const f21 = r21.sha256 ? stored(r21.sha256)?.bytes : undefined;
  const log21 = JSON.parse(logged.at(-1) ?? '{}');
  const p3 = f21 ? pageText(f21, 3) : '';
  const p8 = f21 ? pageText(f21, 8) : '';
  check(res21.status === 200 && f21 && r21.pages === 21 && pdfPages(f21) === 21 && /Page 3 of 21/.test(p3) && /PLAN SHEET A-102/.test(p3) && /Page 8 of 21/.test(p8) && /A-107/.test(p8),
    `a package with a 10-page PDF and two images gives 21 pages, and pdftotext reads "Page 3 of 21" on a page from the PDF (and "Page 8 of 21" on its turned sheet)`, `${res21.status} ${JSON.stringify(r21).slice(0, 300)} | ${p3.trim().slice(0, 120)}`);
  const stamps = f21 ? Array.from({ length: 21 }, (_, i) => new RegExp(`Page ${i + 1} of 21`).test(pageText(f21, i + 1))) : [];
  check(stamps.length === 21 && stamps.every(Boolean) && r21.name === `${proposal.number ? `Proposal ${proposal.number}` : ''} - Package.pdf` && Array.isArray(r21.warnings),
    `every page of it is stamped, the photos' pages too; it's named "${r21.name}"`, stamps.map((x, i) => (x ? '' : i + 1)).filter(Boolean).join(','));
  console.log(`  the 21-page package: ${r21.bytes?.toLocaleString()} bytes, ${Math.round(ms21)} ms request to reply; the function's log: ${JSON.stringify(log21.ms)}`);

  // an owner-password PDF (opens without a password, may not be edited) comes in whole
  const resCert = await ask({ document: doc, parts: [{ document: 'this' }, { file: cert }] });
  const rCert = await resCert.json();
  const fCert = rCert.sha256 ? stored(rCert.sha256)!.bytes : undefined;
  const certText = fCert ? [pageText(fCert, single.pages + 1), pageText(fCert, single.pages + 2)] : [];
  const ink = fCert ? raster(fCert, single.pages + 1, single.pages + 2).map((p) => p.px.filter((v) => v < 128).length) : [];
  check(rCert.pages === single.pages + 2 && /INSURANCE CERTIFICATE PAGE 1 OF 2/.test(certText[0]) && /INSURANCE CERTIFICATE PAGE 2 OF 2/.test(certText[1]) && ink.every((n) => n > 2000) && !rCert.warnings.length,
    `an owner-password PDF is merged with its pages intact: its 2 pages' words are read back and drawn (${ink.join(', ')} dark pixels)`, JSON.stringify(rCert).slice(0, 300));

  // what can't go in is left out, named, and the package still made
  const resBad = await ask({ document: doc, parts: [{ document: 'this' }, { file: locked }, { file: broken }, { file: notes }, { file: { ...plansFile, fileId: 'gone', name: 'Gone.pdf' } }, { file: { ...plansFile, fileId: 'secret-b', name: 'Other company.pdf' } }, { data: 'no_such_source' }, { page: 'no-such-page' }] });
  const rBad = await resBad.json();
  const said = (rBad.warnings ?? []).join(' | ');
  check(resBad.status === 200 && rBad.pages === single.pages && ['Locked certificate.pdf needs a password', 'Broken.pdf couldn\'t be read as a PDF', 'Notes.txt isn\'t a PDF, JPEG or PNG', "Gone.pdf isn't in the company's files", "Other company.pdf isn't in the company's files", 'no_such_source', 'no-such-page'].every((w) => said.includes(w)),
    `a stored file that's locked, broken, not a PDF or image, missing or another company's, and a missing page or source, are each left out with a warning naming it, and the package is still made (${rBad.warnings?.length} warnings)`, said);
  const refused = await Promise.all([
    ask({ document: doc, layout: 'proposal-contract', parts: [{ document: 'this' }] }),
    ask({ document: doc, parts: [{ file: { ...plansFile, fileId: '../22222222-2222-4222-8222-222222222222/secret-b' } }] }),
    ask({ document: doc, parts: [{ file: { ...plansFile, fileId: 'dropbox:id:abc/../secret' } }] }),
    ask({ document: doc, parts: [{ page: 'x', data: 'y' }] }),
    ask({ document: doc, parts: [] }),
    ask({ document: doc, layout: 'proposal-contract', numbering: false }),
  ]);
  check(refused.every((r) => r.status === 400), `a request with a layout and parts, a file named by a path (stored or Dropbox), a part naming two things, no parts, or numbering with a layout is refused (${refused.map((r) => r.status).join(', ')})`);
  check((await ask({ document: doc, layout: 'no-such-layout' })).status === 404 && (await ask({ document: { kind: 'invoice', id: db.invoices[0].id }, layout: 'proposal-contract' })).status === 404, "a layout that isn't there, or isn't for the document's kind, gives not found");
  const unnumbered = await (await ask({ document: doc, parts: [{ page: 'cover-letter' }, { document: 'this' }], numbering: false })).json();
  check(!/Page \d+ of/.test(pdfText(stored(unnumbered.sha256)!.bytes) ?? 'Page 1 of'), 'with numbering off, no page is stamped');

  // Standard's "Proposal + contract": the proposal's pages are "Proposal only", apart from the stamp
  logged.length = 0;
  const resPc = await ask({ document: doc, layout: 'proposal-contract' });
  const pc = await resPc.json();
  const fPc = stored(pc.sha256)!.bytes;
  const inside = raster(fPc, coverAlone.pages + 1, coverAlone.pages + single.pages);
  const alone = raster(singleFile, 1, single.pages);
  const skip = 48; // the bottom half inch, the page's margin, where the stamp is
  const px = differ(inside, alone, skip);
  const withStamp = differ(inside, alone, 0);
  check(resPc.status === 200 && px === 0 && withStamp > 0 && withStamp !== Infinity, `the proposal's ${single.pages} page(s) inside "Proposal + contract" equal "Proposal only" at ${px} pixels apart from the stamp (control: ${withStamp} pixels differ with the stamp's half inch counted)`);
  const all = pdfText(fPc) ?? '';
  const total = amount(budgetTotals(linesByBudget(db), proposal).price);
  const lastPage = pageText(fPc, pc.pages);
  check(pc.name === `Proposal ${proposal.number} - Proposal + contract.pdf` && all.indexOf('Dear') < all.indexOf(`Proposal ${proposal.number}`) && all.indexOf(`Proposal ${proposal.number}`) < all.indexOf('Construction agreement') && all.includes(`The contract price is ${total}`) && new RegExp(`Page ${pc.pages} of ${pc.pages}`).test(lastPage) && !pc.warnings.length,
    `"${pc.name}": the cover letter, the proposal and the agreement in order (${pc.pages} pages), the contract price ${total} equal to the proposal's total, the last page "Page ${pc.pages} of ${pc.pages}", no warnings`, JSON.stringify(pc.warnings));
  const pcAgain = await (await ask({ document: doc, layout: 'proposal-contract' })).json();
  check(pcAgain.sha256 === pc.sha256, 'the same package asked twice is the same file');
  const co = db.budgets.find((b) => b.kind === 'Change Order')!;
  const coPkg = await (await ask({ document: { kind: 'change-order', id: co.id }, layout: 'change-order-agreement' })).json();
  check(coPkg.pages > 2 && /Change Order/.test(pdfText(stored(coPkg.sha256)!.bytes) ?? ''), `a change order downloads "${coPkg.name}" (${coPkg.pages} pages)`);
  // recipient override (`to`) renders pages for that party and returns `fileId` (`pdf-<sha256>`)
  const bidPkg = { kind: 'bid-package', id: 'bp-j7-3' };
  const [v1, v2] = ['v3', 'v8'].map((id) => db.accounts.find((a) => a.id === id)!);
  const copy1 = await (await ask({ document: bidPkg, parts: [{ page: 'cover-letter' }, { document: 'this' }], to: v1.id })).json();
  const copy2 = await (await ask({ document: bidPkg, parts: [{ page: 'cover-letter' }, { document: 'this' }], to: v2.id })).json();
  const text1 = pdfText(stored(copy1.sha256)!.bytes) ?? '';
  const text2 = pdfText(stored(copy2.sha256)!.bytes) ?? '';
  check(copy1.fileId === `pdf-${copy1.sha256}` && copy2.fileId === `pdf-${copy2.sha256}` && copy1.sha256 !== copy2.sha256 && text1.includes(v1.name) && !text1.includes(v2.name) && text2.includes(v2.name) && !text2.includes(v1.name),
    `to: "<party>" makes a copy naming each vendor separately (${v1.name} vs ${v2.name}) with fileId pdf-<sha256>`);

  // ---- Dropbox files in packages (F15) ----
  const dbx = new FakeDropbox();
  const dbxPdf = await PDFDocument.create({ updateMetadata: false });
  const dbxFont = await dbxPdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) {
    const p = dbxPdf.addPage([612, 792]);
    p.drawText(`DROPBOX PLAN SHEET ${i}`, { x: 72, y: 700, size: 18, font: dbxFont });
  }
  const dbxPdfBytes = await dbxPdf.save();
  const secretPdf = await PDFDocument.create({ updateMetadata: false });
  secretPdf.addPage([612, 792]).drawText('TOP SECRET PAYROLL', { x: 72, y: 700, size: 18, font: await secretPdf.embedFont(StandardFonts.Helvetica) });
  const secretPdfBytes = await secretPdf.save();
  const dbxJpgBytes = new Uint8Array(fs.readFileSync('scripts/fixtures/photo.jpg'));
  const dbxPngBytes = new Uint8Array(PNG.sync.write(png));
  const dbxTxtBytes = new TextEncoder().encode('plain text not a pdf');
  const acct = dbx.add({
    account_id: 'dbid:AAOffice', name: 'Office Admin', email: 'office@example.com', rootNs: '1001', homeNs: '1001', homePath: '',
    items: [
      { tag: 'folder', id: 'id:jobs', path: '/Jobs' },
      { tag: 'folder', id: 'id:job6', path: '/Jobs/Lincoln' },
      { tag: 'file', id: 'id:dbx-plans', path: '/Jobs/Lincoln/Dropbox Plans.pdf', bytes: dbxPdfBytes },
      { tag: 'file', id: 'id:dbx-photo', path: '/Jobs/Lincoln/Site Photo.jpg', bytes: dbxJpgBytes },
      { tag: 'file', id: 'id:dbx-tile', path: '/Jobs/Lincoln/Tile Sample.png', bytes: dbxPngBytes },
      { tag: 'file', id: 'id:dbx-notes', path: '/Jobs/Lincoln/Field Notes.txt', bytes: dbxTxtBytes },
      { tag: 'folder', id: 'id:private', path: '/Private' },
      { tag: 'file', id: 'id:secret', path: '/Private/Payroll.pdf', bytes: secretPdfBytes },
    ],
  });
  const DBX_ENV: PdfEnv = { ...ENV, dropboxAppKey: dbx.key, dropboxAppSecret: dbx.secret, tokenKey: randomBytes(32).toString('base64') };
  const askDbx = (body: unknown) =>
    handlePdfRequest(new Request('http://app.test/api/pdf', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), DBX_ENV, signIn, { fetch: dbx.fetch, sleep: async () => {} });
  const dbxFile = (id: string, name: string, type: string, size: number) => ({ fileId: `dropbox:${id}`, name, type, size, uploaded: '2026-11-29T10:00:00Z' });
  const dbxPlansFile = dbxFile('id:dbx-plans', 'Dropbox Plans.pdf', 'application/pdf', dbxPdfBytes.length);
  const dbxPhotoFile = dbxFile('id:dbx-photo', 'Site Photo.jpg', 'image/jpeg', dbxJpgBytes.length);
  const dbxTileFile = dbxFile('id:dbx-tile', 'Tile Sample.png', 'image/png', dbxPngBytes.length);
  const dbxNotesFile = dbxFile('id:dbx-notes', 'Field Notes.txt', 'text/plain', dbxTxtBytes.length);
  const dbxSecretFile = dbxFile('id:secret', 'Payroll.pdf', 'application/pdf', secretPdfBytes.length);
  const dbxMissingFile = dbxFile('id:does-not-exist', 'Missing Plans.pdf', 'application/pdf', 100);

  // Before Dropbox is connected: stops with 409 naming the file
  const notConn = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxPlansFile }] });
  const notConnBody = await notConn.json();
  check(notConn.status === 409 && notConnBody.error === 'not_connected' && /Dropbox Plans\.pdf/.test(notConnBody.error_description),
    `before Dropbox is connected, a package with a Dropbox file stops with 409 naming the file ("${notConnBody.error_description}")`);

  // Connect Dropbox and pick /Jobs as the chosen root, through the real Files service
  fake.by = 'u-dana';
  fake.roles.set(`${A.id}:u-dana`, 'owner');
  const askFilesApi = (body: unknown) =>
    handleFilesRequest(new Request('https://app.buildtrack.run/api/files', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), DBX_ENV, { signIn, fetch: dbx.fetch, sleep: async () => {} });
  const startUrl = (await (await askFilesApi({ op: 'start' })).json()).url;
  const authRes = dbx.authorize(startUrl, acct.account_id);
  if (!('redirect' in authRes)) throw new Error(authRes.error);
  const backUrl = new URL(onward(authRes.redirect));
  const finRes = await askFilesApi({ op: 'finish', code: backUrl.searchParams.get('code'), state: backUrl.searchParams.get('state') });
  const rootsRes = await askFilesApi({ op: 'roots', roots: { jobs: 'id:jobs' } });
  check(finRes.status === 200 && rootsRes.status === 200, 'Dropbox connects and sets /Jobs as the chosen root for the PDF tests');

  // Linked Dropbox PDF + JPEG + PNG merged and numbered
  const resDbx = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxPlansFile }, { file: dbxPhotoFile }, { file: dbxTileFile }] });
  const rDbx = await resDbx.json();
  const fDbx = rDbx.sha256 ? stored(rDbx.sha256)?.bytes : undefined;
  const expectedDbxPages = single.pages + 2 + 1 + 1;
  const dbxStamps = fDbx ? Array.from({ length: expectedDbxPages }, (_, i) => new RegExp(`Page ${i + 1} of ${expectedDbxPages}`).test(pageText(fDbx, i + 1))) : [];
  const dbxSheet1 = fDbx ? pageText(fDbx, single.pages + 1) : '';
  const dbxSheet2 = fDbx ? pageText(fDbx, single.pages + 2) : '';
  check(resDbx.status === 200 && fDbx && rDbx.pages === expectedDbxPages && pdfPages(fDbx) === expectedDbxPages && dbxStamps.every(Boolean) && /DROPBOX PLAN SHEET 1/.test(dbxSheet1) && /DROPBOX PLAN SHEET 2/.test(dbxSheet2) && !rDbx.warnings.length,
    `a linked Dropbox PDF and two Dropbox images (JPEG + PNG) are merged into a package (${expectedDbxPages} pages) and stamped "Page N of ${expectedDbxPages}" on every page`, `${resDbx.status} ${JSON.stringify(rDbx).slice(0, 300)}`);

  // File outside the chosen roots is refused (403), never downloaded, and no bytes leak
  const callsBeforeOut = dbx.calls.length;
  const objsBeforeOut = fake.objects.size;
  const resOut = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxSecretFile }] });
  const outText = await resOut.text();
  const downloadedOutside = dbx.calls.slice(callsBeforeOut).some((c) => c.route === 'files/download');
  check(resOut.status === 403 && !downloadedOutside && fake.objects.size === objsBeforeOut && !outText.includes('TOP SECRET') && !outText.includes('/Private'),
    `a Dropbox file outside the chosen roots is refused (403), never downloaded, stores nothing and leaks nothing`, `${resOut.status} ${outText}`);

  // File moved outside the chosen roots between lookup and download is still refused (403) and its bytes discarded
  let movedOut = false;
  dbx.intercept = (c) => {
    if (c.route === 'files/download' && !movedOut) {
      movedOut = true;
      dbx.move(acct, '/Jobs/Lincoln/Dropbox Plans.pdf', '/Private/Dropbox Plans.pdf');
    }
    return undefined;
  };
  const resRaced = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxPlansFile }] });
  dbx.intercept = undefined;
  dbx.move(acct, '/Private/Dropbox Plans.pdf', '/Jobs/Lincoln/Dropbox Plans.pdf');
  check(movedOut && resRaced.status === 403, `a Dropbox file moved outside the chosen roots during download is still refused (403) and its bytes discarded`);

  // Missing Dropbox file stops the download with an error naming the file
  const resMiss = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxMissingFile }] });
  const missBody = await resMiss.json();
  check(resMiss.status === 403 && /Missing Plans\.pdf/.test(missBody.error_description),
    `a missing Dropbox file stops the download (${resMiss.status}) naming the file ("${missBody.error_description}")`);

  // Non-PDF/JPEG/PNG Dropbox file is refused with a clear reason naming the file
  const resUnsupported = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxNotesFile }] });
  const unsupBody = await resUnsupported.json();
  check(resUnsupported.status === 422 && unsupBody.error === 'unsupported_file' && /Field Notes\.txt/.test(unsupBody.error_description) && /PDF, JPEG or PNG/.test(unsupBody.error_description),
    `a Dropbox file that isn't a PDF/JPEG/PNG is refused (422) naming the file ("${unsupBody.error_description}")`);

  // Package marked as sent keeps its stored PDF pages even after the Dropbox files are deleted
  const pkgCtx: PackageContext = { kinds, sources: dataSources(PLUGIN_BASES), files: [] };
  const propRef = documentRefs(db, kinds, { jobId: proposal.jobId }).find((r) => r.id === proposal.id)!;
  const sentAt = '2026-11-29T14:00:00.000Z';
  let draftDb = customize(db as DocumentsDb, pkgCtx, propRef, undefined, 'pk-dbx-sent', sentAt);
  draftDb = addPart(draftDb, pkgCtx, 'pk-dbx-sent', { file: dbxPlansFile });
  draftDb = addPart(draftDb, pkgCtx, 'pk-dbx-sent', { file: dbxPhotoFile });
  const draftPkg = draftDb.packages.find((p) => p.id === 'pk-dbx-sent')!;
  const recipient = draftPkg.to[0];
  const sentRes = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxPlansFile }, { file: dbxPhotoFile }], to: recipient });
  const sentReply = await sentRes.json();
  const snap = makeSnapshot(draftDb, pkgCtx, draftPkg, STANDARD, true);
  const sentDb = sendPackage(draftDb, pkgCtx, 'pk-dbx-sent', {
    at: sentAt,
    by: 'u1',
    bundle: 'standard',
    copies: [{ to: recipient, pdf: { fileId: sentReply.fileId, name: sentReply.name, type: 'application/pdf', size: sentReply.bytes, uploaded: sentAt } }],
    snapshot: { fileId: 'fsnap-dbx', name: 'snap.json', type: 'application/json', size: 100, uploaded: sentAt },
  });
  const sentPkg = sentDb.packages.find((p) => p.id === 'pk-dbx-sent')!;
  // Delete the Dropbox files now
  dbx.remove(acct, '/Jobs/Lincoln/Dropbox Plans.pdf');
  dbx.remove(acct, '/Jobs/Lincoln/Site Photo.jpg');
  const afterDel = await askDbx({ document: doc, parts: [{ document: 'this' }, { file: dbxPlansFile }, { file: dbxPhotoFile }] });
  const keptPdf = fake.objects.get(`files/${A.id}/${sentPkg.sent!.copies[0].pdf!.fileId}`)?.bytes;
  const keptText = keptPdf ? pdfText(keptPdf) ?? '' : '';
  const drawnSnap = drawSnapshot(snap, recipient, STANDARD);
  check(sentRes.status === 200 && afterDel.status === 403 && !!keptPdf && pdfPages(keptPdf) === single.pages + 3 && keptText.includes('DROPBOX PLAN SHEET 1') && keptText.includes('DROPBOX PLAN SHEET 2') && drawnSnap.every((p) => p.drawn),
    `a package marked as sent keeps its stored PDF (${keptPdf ? pdfPages(keptPdf) : 0} pages, including the Dropbox plan sheets) and snapshot even after the files are deleted in Dropbox`);
  check(dbx.deleteCalls.length === 0, 'the PDF function never calls any Dropbox delete route');
}

// ---- Layouts in a company's templates ----
{
  const menu = (b: Parameters<typeof layoutsFor>[0], kind: string) => layoutsFor(b, kind).map((l) => l.label).join(', ');
  check(menu(undefined, 'proposal') === 'Proposal + contract' && menu(undefined, 'change-order') === 'Change order + agreement' && !menu(undefined, 'invoice'), `Standard offers "${menu(undefined, 'proposal')}" for proposals and "${menu(undefined, 'change-order')}" for change orders, and nothing for invoices`);
  const kit = kitText({ ...STANDARD, pages: STANDARD_PAGES, layouts: standardLayouts() });
  const fontSizes = Object.fromEntries(fontFiles(STANDARD).map((f) => [`${KIT.assets}${f}`, { size: 1000 }]));
  const input = (extra: Record<string, string>) => ({ ...kit, ...fontSizes, ...extra });
  const stops = (files: Record<string, string | { size: number }>) => checkBundle({ ...fontSizes, ...files }).filter((p) => p.stops);
  check(!stops(kit).length, "Standard's kit with its layouts passes the check", JSON.stringify(stops(kit)));
  const layout = (parts: object[], more: object = {}) => JSON.stringify({ label: 'Test', for: ['proposal'], numbering: true, parts, ...more });
  const missingPage = stops(input({ 'layouts/test.json': layout([{ document: 'this' }, { page: 'warranty' }]) }));
  check(missingPage.length === 1 && missingPage[0].path === 'layouts/test.json' && /pages\/warranty\.md/.test(missingPage[0].what), `a layout that names a missing page is refused by checkBundle, naming the file and the page ("${missingPage[0]?.what}")`, JSON.stringify(missingPage));
  const ownPage = stops(input({ 'layouts/test.json': layout([{ page: 'warranty' }]), 'pages/warranty.md': '# Warranty\n' }));
  check(!ownPage.length, 'the same layout passes once the kit has that page', JSON.stringify(ownPage));
  const bad = {
    'a missing data page or source': layout([{ data: 'weather' }]),
    'an unknown kind': layout([{ document: 'this' }], { for: ['letter'] }),
    'a file part': layout([{ file: { fileId: 'x', name: 'x', type: 'x', size: 1, uploaded: 'x' } }]),
    'another document': layout([{ document: { kind: 'invoice', id: 'x' } }]),
    'a key it does not have': layout([{ document: 'this' }], { numbring: false }),
    'no parts': layout([]),
    'text that is not JSON': '{ "for": ["proposal"], ',
  };
  const refusedAll = Object.entries(bad).filter(([, text]) => !stops(input({ 'layouts/test.json': text })).some((p) => p.path === 'layouts/test.json'));
  check(!refusedAll.length, `a layout with ${Object.keys(bad).join(', ')} is refused`, refusedAll.map(([w]) => w).join(', '));
  const off = checkBundle(input({ 'layouts/test.json': layout([{ data: 'schedule_milestones' }]) }), { offered: dataSources(PLUGIN_BASES).filter((s) => s.id !== 'schedule_milestones'), known: dataSources(PLUGIN_BASES) }).filter((p) => p.path === 'layouts/test.json' || p.stops);
  check(off.length === 1 && !off[0].stops, 'a layout using a source whose feature is off is only noted', JSON.stringify(off));
  // a version with a layout of its own offers only its own; one with none offers Standard's
  const withOwn = Object.fromEntries(Object.entries({ ...kit, 'layouts/cover-and-proposal.json': layout([{ page: 'cover-letter' }, { document: 'this' }], { label: 'Cover + proposal' }) }).filter(([p]) => !p.startsWith('layouts/proposal') && !p.startsWith('layouts/change')));
  const fonts = Object.fromEntries(fontFiles(STANDARD).map((f) => [`${KIT.assets}${f}`, new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'node_modules/@fontsource-variable/inter/files', f)))]));
  const version = (files: Record<string, string>) => {
    const { files: kept } = bundleFilesOf({ ...files, ...fonts }, new Set(), '2026-11-29T12:00:00Z');
    const made = addBundleVersion(db, kept, { note: 'x', createdBy: 'u1', created: '2026-11-29T12:00:00Z', problems: [] });
    return bundleOf(made.db, made.version);
  };
  const own = version(withOwn);
  const none = version(Object.fromEntries(Object.entries(kit).filter(([p]) => !p.startsWith('layouts/'))));
  check(!own.problems.length && menu(own.bundle, 'proposal') === 'Cover + proposal' && !menu(own.bundle, 'change-order') && menu(none.bundle, 'proposal') === 'Proposal + contract',
    `a version with a layout of its own offers only it ("${menu(own.bundle, 'proposal')}", none for change orders); one without layouts offers Standard's ("${menu(none.bundle, 'proposal')}")`, JSON.stringify(own.problems));
}

// ---- Agents preview the document templates as page images (preview_bundle, src/documents/server/preview.ts) ----
{
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const url = `http://${req.headers.host}${req.url}`;
    const request = new Request(url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : Buffer.concat(chunks) });
    const p = new URL(url).pathname;
    let response: Response;
    if (p === '/mcp') response = await handleAgentRequest(request, { ...ENV, appUrl: origin }, signIn);
    else if (p === '/api/pdf') response = await handlePdfRequest(request, ENV, signIn);
    else if (p.startsWith('/object/sign/')) {
      const file = fake.objects.get(decodeURIComponent(p.slice('/object/sign/'.length)));
      response = file ? new Response(file.bytes, { headers: { 'content-type': file.contentType } }) : new Response(null, { status: 404 });
    } else response = new Response(null, { status: 404 });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const c of response.body) res.write(c);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fake.storageUrl = origin;
  const client = new Client({ name: 'pdf-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const t = (r.content as { text: string }[])[0]?.text ?? '';
    return r.isError ? { error: t, data: undefined } : { error: '', data: JSON.parse(t) };
  };
  const png = async (url: string) => PNG.sync.read(Buffer.from(await (await fetch(url)).arrayBuffer()));
  /** Pixels within a small distance of rgb(200, 30, 120). */
  const pink = (img: PNG) => { let n = 0; for (let i = 0; i < img.data.length; i += 4) if (Math.abs(img.data[i] - 200) + Math.abs(img.data[i + 1] - 30) + Math.abs(img.data[i + 2] - 120) < 40) n++; return n; };
  const invoice = db.invoices[0];
  const on = { kind: 'invoice', id: invoice.number };
  const live = await run('download_pdf', { kind: 'invoice', document: invoice.number });

  // Standard on the invoice: one image per page of its PDF
  const standard = await run('preview_bundle', { version: 'standard', on });
  const images = standard.data?.images ?? [];
  const decoded = await Promise.all(images.map((i: { url: string }) => png(i.url)));
  check(!standard.error && live.data.pages >= 2 && standard.data.pages === live.data.pages && images.length === live.data.pages && decoded.every((d, i) => d.width === images[i].width && d.width === 918 && d.height === 1188),
    `preview_bundle returns one image per page: ${images.length} PNGs, 918 × 1188, for the invoice's ${live.data?.pages}-page PDF`, standard.error || JSON.stringify(standard.data).slice(0, 200));
  check(images.every((i: { url: string }) => new URL(i.url).pathname.startsWith(`/object/sign/files/${A.id}/preview-`) && new URL(i.url).searchParams.get('token') === 'expires-in-600'), "each image is stored in the company's folder as preview-<sha256>, its link signed for 10 minutes");

  // a draft from Standard with one colour changed, previewed on the invoice; documents keep their look
  const css = (await run('read_bundle_file', { version: 'standard', path: 'theme/style.css' })).data.text;
  const timings: number[] = [];
  let draft = 0;
  let after: PNG | undefined;
  for (let i = 0; i < 6; i++) {
    const t = performance.now();
    const made = await run('write_bundle_file', { from: 'standard', path: 'theme/style.css', text: `${css}\n.budget-doc .bd-kind, .budget-doc .bd-company { color: rgb(200, 30, 120); }\n/* round ${i} */\n`, note: 'Pink headings' });
    const shown = await run('preview_bundle', { version: made.data.version, on });
    if (i) timings.push(performance.now() - t); // the first is cold
    if (made.error || shown.error) { check(false, 'write then preview', made.error || shown.error); break; }
    if (draft) await run('delete_bundle_version', { version: draft, confirmed: true });
    draft = made.data.version;
    after = await png(shown.data.images[0].url);
    if (i === 5 && process.env.PREVIEW_EVIDENCE) fs.writeFileSync(process.env.PREVIEW_EVIDENCE, PNG.sync.write(after));
  }
  const before = decoded[0] as PNG;
  const activeNow = await run('preview_bundle', { version: 'active', on });
  const liveAgain = await run('download_pdf', { kind: 'invoice', document: invoice.number });
  check(after && pink(after) > 200 && pink(before) === 0, `the draft's preview shows the colour (${after ? pink(after) : 0} pixels of rgb(200, 30, 120) on page 1; Standard's has ${pink(before)})`);
  check(pink(await png(activeNow.data.images[0].url)) === 0 && liveAgain.data.sha256 === live.data.sha256, 'and live documents do not: the active templates preview without it, and the invoice\'s PDF is the same file as before');
  const median = timings.toSorted((a, b) => a - b)[Math.floor(timings.length / 2)];
  log(`  write_bundle_file then preview_bundle, through /mcp and the PDF function: median of ${timings.length} warm ${Math.round(median)} ms (limit 4 s on the live app)`);
  check(median < 4000, 'write then preview takes under 4 s here');

  // the cap: a page that runs past 10 pages shows the first 10, and says so
  const long = await run('write_bundle_file', { from: draft, path: 'pages/terms.md', text: Array.from({ length: 400 }, (_, i) => `${i + 1}. A long term that wraps onto a second line of the page, so the page fills quickly with words.`).join('\n\n') });
  const capped = await run('preview_bundle', { version: long.data.version, part: 'page:terms', on });
  check(capped.data?.pages > 10 && capped.data.images.length === 10 && /first 10/.test(capped.data.cut), `a ${capped.data?.pages}-page page previews its first 10 pages and says so ("${capped.data?.cut}")`, capped.error);
  const pageOnJob = await run('preview_bundle', { version: draft, part: 'data:contract_summary', on: { job: invoice.jobId } });
  check(!pageOnJob.error && pageOnJob.data.images.length >= 1 && pageOnJob.data.shown === 'Contract summary', `a data page previews on a job: ${pageOnJob.data?.shown}, ${pageOnJob.data?.images?.length} image`, pageOnJob.error);

  // the drafts deleted (confirmed: the signed-in person isn't on this sample team, so they were made by "someone else"): none is left, nothing was ever active
  await run('delete_bundle_version', { version: long.data.version, confirmed: true });
  await run('delete_bundle_version', { version: draft, confirmed: true });
  const left = await run('list_bundle_files', {});
  check(left.data?.active === 'Standard' && !left.data.versions.some((v: { note: string }) => v.note === 'Pink headings' || v.note === 'Changed pages/terms.md'), 'the drafts are deleted, and documents still use Standard');

  // ---- Agents compose, download_pdf (layout and draft package) and mark_sent (freezing snapshot + per-recipient PDFs) ----
  {
    const { readSnapshot } = await import('../src/plugins/documents/snapshot');
    const draftProp = db.budgets.find((b) => b.status === 'Draft' && b.kind === 'Proposal')!;

    // download_pdf with a layout
    const layoutDl = await run('download_pdf', { kind: 'proposal', document: draftProp.number, layout: 'proposal-contract' });
    const layoutBytes = layoutDl.data?.url ? new Uint8Array(await (await fetch(layoutDl.data.url)).arrayBuffer()) : undefined;
    check(!layoutDl.error && layoutBytes && Buffer.from(layoutBytes.subarray(0, 5)).toString() === '%PDF-' && layoutDl.data.pages >= 3 && (pdfText(layoutBytes) ?? '').includes(draftProp.number),
      `download_pdf with layout "proposal-contract" returns a ${layoutDl.data?.pages}-page PDF`, layoutDl.error);

    // compose a draft package, add a one-off note first, download_pdf({ packageId })
    const composed = await run('compose', { for: { kind: 'proposal', id: draftProp.number }, parts: [{ document: 'this' }] });
    const pkgId = composed.data?.id as string;
    const noteText = 'Special skylight timing confirmed on walkthrough.';
    const note = await run('write_page', { packageId: pkgId, title: 'Cover note', text: `# Cover note\n\n${noteText}`, position: 1 });
    const pkgDl = await run('download_pdf', { packageId: pkgId });
    const pkgBytes = pkgDl.data?.url ? new Uint8Array(await (await fetch(pkgDl.data.url)).arrayBuffer()) : undefined;
    const pkgTxt = pkgBytes ? pdfText(pkgBytes) ?? '' : '';
    check(!composed.error && !note.error && !pkgDl.error && pkgBytes && Buffer.from(pkgBytes.subarray(0, 5)).toString() === '%PDF-' && pkgTxt.includes(noteText) && pkgTxt.includes(draftProp.number) && /Page 1 of/.test(pkgTxt),
      `download_pdf({ packageId }) downloads the draft package (${pkgDl.data?.pages} pages) with the one-off note and page numbers`, composed.error || note.error || pkgDl.error || pkgTxt.slice(0, 200));

    // mark_sent freezes the snapshot JSON and recipient PDF into storage, locks the package and moves the proposal to Sent
    const sent = await run('mark_sent', { packageId: pkgId, confirmed: true });
    const pkgRow = fake.of(A.id).find((r) => r.collection === 'packages' && r.id === pkgId)?.data as { status?: string; sent?: { bundle: string; snapshot: { fileId: string }; copies: { to: string; pdf?: { fileId: string } }[] } } | undefined;
    const propRow = fake.of(A.id).find((r) => r.collection === 'budgets' && r.id === draftProp.id)?.data as { status?: string } | undefined;
    const snapObj = pkgRow?.sent ? fake.objects.get(`files/${A.id}/${pkgRow.sent.snapshot.fileId}`) : undefined;
    const snapParsed = snapObj ? readSnapshot(new TextDecoder().decode(snapObj.bytes)) : 'missing';
    const copyPdfId = pkgRow?.sent?.copies[0]?.pdf?.fileId;
    const copyObj = copyPdfId ? fake.objects.get(`files/${A.id}/${copyPdfId}`) : undefined;
    const copyTxt = copyObj ? pdfText(copyObj.bytes) ?? '' : '';
    check(
      !sent.error && pkgRow?.status === 'Sent' && propRow?.status === 'Sent'
      && typeof snapParsed !== 'string' && snapParsed.parts.length === 2 && snapParsed.copies.length === 1
      && 'text' in snapParsed.parts[0] && snapParsed.parts[0].text.includes(noteText)
      && copyObj && copyPdfId?.startsWith('pdf-') && copyTxt.includes(noteText) && copyTxt.includes(draftProp.number),
      `mark_sent freezes the snapshot (${pkgRow?.sent?.snapshot.fileId}) and recipient PDF (${copyPdfId?.slice(0, 14)}…) in storage and moves Proposal ${draftProp.number} to Sent`,
      sent.error || (typeof snapParsed === 'string' ? snapParsed : copyTxt.slice(0, 200)),
    );

    // bid package to two vendors: mark_sent freezes two distinct per-vendor PDFs
    const [v1, v2] = ['v3', 'v8'].map((id) => db.accounts.find((a) => a.id === id)!);
    const bidDraft = await run('compose', { for: { kind: 'bid-package', id: 'bp-j7-3' }, to: [v1.id, v2.id], parts: [{ page: 'cover-letter' }, { document: 'this' }] });
    const bidSent = await run('mark_sent', { packageId: bidDraft.data?.id, confirmed: true });
    const bidPkgRow = fake.of(A.id).find((r) => r.collection === 'packages' && r.id === bidDraft.data?.id)?.data as { sent?: { copies: { to: string; pdf?: { fileId: string } }[] } } | undefined;
    const [c1, c2] = bidPkgRow?.sent?.copies ?? [];
    const t1 = c1?.pdf ? pdfText(fake.objects.get(`files/${A.id}/${c1.pdf.fileId}`)!.bytes) ?? '' : '';
    const t2 = c2?.pdf ? pdfText(fake.objects.get(`files/${A.id}/${c2.pdf.fileId}`)!.bytes) ?? '' : '';
    check(
      !bidDraft.error && !bidSent.error && c1?.pdf && c2?.pdf && c1.pdf.fileId !== c2.pdf.fileId
      && t1.includes(v1.name) && !t1.includes(v2.name) && t2.includes(v2.name) && !t2.includes(v1.name),
      `mark_sent for a bid package to two vendors freezes two distinct PDFs (${v1.name} vs ${v2.name})`,
      bidDraft.error || bidSent.error,
    );
  }
  await client.close();
  server.close();
}

// ---- /mcp's bundle holds no browser ----
execFileSync(process.execPath, ['scripts/build-agent.mjs'], { stdio: 'ignore' });
const agentBundle = fs.readFileSync('api/_agent.mjs', 'utf8');
const pdfBundle = fs.readFileSync('api/_pdf.mjs', 'utf8');
check(!/puppeteer|chromium|pdf-lib/i.test(agentBundle) && /puppeteer-core/.test(pdfBundle) && /@cantoo\/pdf-lib/.test(pdfBundle), `api/_agent.mjs (${agentBundle.length.toLocaleString()} bytes) contains neither puppeteer, chromium nor pdf-lib; api/_pdf.mjs does`);
check(!DROPBOX_DELETE.test(pdfBundle), 'api/_pdf.mjs names no Dropbox delete endpoint');

const timing = logged.map((l) => JSON.parse(l)).at(-1);
log(`  the function's log line: ${JSON.stringify(timing)}`);
await (await browser()).browser.close();
log(failures ? `\n${failures} failed` : `\nAll passed in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(failures ? 1 : 0);

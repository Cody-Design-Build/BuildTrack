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
import { createHash } from 'node:crypto';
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
import { FakeSupabase } from './fake-supabase';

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
  const got = await askPdf(invoice, signedIn, viaFunction);
  check(got.sha256 === direct.sha256 && got.name === direct.name && /^Invoice .+\.pdf$/.test(got.name) && new URL(got.url).searchParams.get('download') === got.name,
    `the app's request gets the file an agent gets, named after the document (${got.name}), by a link that says to save it under that name`, `${got.sha256} against ${direct.sha256}, ${got.url}`);
  check(fake.objects.size === files && !!stored(got.sha256), 'and it is the one stored file: asking again stores nothing new');
  const why = (asked: Promise<unknown>) => asked.then(() => 'it answered', (e: unknown) => (e instanceof PdfFailure ? e.message : `threw ${String(e)}`));
  const expired = await why(askPdf(invoice, { authorization: 'Bearer expired' }, viaFunction));
  check(/sign-in has expired/i.test(expired), `a failed request gives its reason: an expired sign-in says "${expired}"`);
  const missing = await why(askPdf({ kind: 'invoice', id: 'no-such' }, signedIn, viaFunction));
  check(/No invoice "no-such"/.test(missing), `a document that is gone says "${missing}"`);
  const page = await why(askPdf(invoice, signedIn, async () => new Response('<html>Gateway Timeout</html>', { status: 504 })));
  check(page === 'The PDF service answered 504.', `a platform's error page says "${page}"`);
  const empty = await why(askPdf(invoice, signedIn, async () => new Response('{}', { status: 200 })));
  check(empty === 'The PDF service answered 200.', 'a reply without a link is a failure, not a download of nothing');
  const offline = await why(askPdf(invoice, signedIn, async () => { throw new TypeError('Failed to fetch'); }));
  check(/couldn't be reached/.test(offline), `no connection says "${offline}"`);
}

// ---- /mcp's bundle holds no browser ----
execFileSync(process.execPath, ['scripts/build-agent.mjs'], { stdio: 'ignore' });
const agentBundle = fs.readFileSync('api/_agent.mjs', 'utf8');
check(!/puppeteer|chromium/i.test(agentBundle) && /puppeteer-core/.test(fs.readFileSync('api/_pdf.mjs', 'utf8')), `api/_agent.mjs (${agentBundle.length.toLocaleString()} bytes) contains neither puppeteer nor chromium; api/_pdf.mjs does`);

const timing = logged.map((l) => JSON.parse(l)).at(-1);
log(`  the function's log line: ${JSON.stringify(timing)}`);
await (await browser()).browser.close();
log(failures ? `\n${failures} failed` : `\nAll passed in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(failures ? 1 : 0);

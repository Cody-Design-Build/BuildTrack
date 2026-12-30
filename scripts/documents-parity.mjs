// Proves the Standard bundle (src/documents/standard/) draws every document exactly as the React
// renderer did. The renderer is frozen in scripts/reference/: DocumentView.tsx as it was, the
// two formatting helpers it calls (format.ts), and the app's CSS and Inter fonts as `vite build`
// made them at 5d0192d (assets/). The reference bundles nothing else from src/, so no change to
// the app can move it. Each sample document, and the made-up ones that reach what no sample does,
// is drawn both ways in Chromium and compared in five captures: the screen at 1280 px and at
// 390 px (both at 2x) and 768 px (at 1x) and print media, pixel by pixel, and page.pdf(), byte by
// byte. A sixth runs the app itself (its Vite dev server, on sample data): every sample document
// that has a page is opened in its Document view in windows 1440 and 1024 px wide, and the paper in
// the app's sealed frame (src/components/DocumentFrame.tsx) must equal the reference's paper pixel
// for pixel, in the expected column (scripts/documents-paper.mjs); Print / PDF's frame, and the app's
// page itself (the browser's own Print, light and dark), are printed with page.pdf() and must equal
// the reference's PDF; and the first document and every print must not wait on, or print without,
// Inter. The frame's guard is pinned, and a hostile template inside it must run nothing, reach no
// server but the app's font files, and never reach the app's page through its print copy. The reference's files are pinned by their sha256 in scripts/reference.sha256, and the
// documents drawn by theirs in scripts/documents.sha256. Controls prove the comparison can fail,
// and checks keep the stylesheet, the view and the captures honest.
//
// Run with `npm run test:documents` (bundled by scripts/agent-test.mjs). It needs a Chrome or
// Chromium (CHROME_PATH, else the usual places). When PDFs differ it saves them and, if pdftoppm
// (poppler-utils) is installed, counts their differing pixels at 150 dpi.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { build as esbuild } from 'esbuild';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { documentRefs } from '../src/core/documents/kinds';
import { madeUpDocuments, sampleDocuments } from '../src/documents/kit/samples';
import { createServer as viteServer } from 'vite';
import { DOCUMENT_POLICY, documentPolicy, renderDocument } from '../src/documents/render';
import { inlineBundle } from '../src/documents/inline';
import { STANDARD_FONTS } from '../src/documents/server/fonts';
import { STANDARD as STANDARD_FILES } from '../src/documents/standard';
import { documentView, VIEW_SCHEMA } from '../src/documents/view';
import { PAPER_BOX } from './documents-paper.mjs';

const ROOT = process.cwd();
const REFERENCE = path.join(ROOT, 'scripts/reference');
/** The sha256 of every file in the reference, as `sha256sum` writes them (so `sha256sum -c` checks it too). */
const PINS = path.join(ROOT, 'scripts/reference.sha256');
/** The app's stylesheets as built, in the order its index.html linked them. */
const LIST = path.join(ROOT, 'scripts/documents.sha256');
const REFERENCE_CSS = ['index-Bij7tYVi.css', 'main-TaRo05JQ.css'];
const CACHE = path.join(ROOT, 'node_modules/.cache/documents-parity');
const DIFFS = path.join(CACHE, 'diffs');
const started = performance.now();
let failed = 0;
function check(what, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
}
// Where the time goes: wall time per phase, and the time workers spent in each kind of step
// (summed over the parallel workers, so it can exceed the wall time).
const phases = [];
let phaseStart = started;
function phase(name) { const now = performance.now(); phases.push(`${name} ${((now - phaseStart) / 1000).toFixed(1)} s`); phaseStart = now; }
const steps = {};
async function step(name, fn) { const t0 = performance.now(); try { return await fn(); } finally { steps[name] = (steps[name] ?? 0) + performance.now() - t0; } }

// ---- The documents: every sample one, and the made-up ones (src/documents/kit/samples.ts) ----

const sampleDb = seed();
const kinds = PLUGIN_BASES.flatMap((p) => p.documentKinds ?? []);
// Each sample drawn as its record's own page shows it has that page's route: a budget's own display, not the other three.
const routes = new Map(documentRefs(sampleDb, kinds).flatMap((r) => [[`${r.kind}-${r.id}`, r.href], [`${r.kind}-${r.id}-own`, r.href]]));
const samples = sampleDocuments(sampleDb, kinds).map((d) => ({ ...d, route: routes.get(d.id) }));
const corpus = [...samples, ...madeUpDocuments(samples)];
console.log(`${corpus.length} documents: ${samples.length} samples and ${corpus.length - samples.length} made up`);

// The documents are pinned too: their ids, and a sha256 of each one's model. The list lives in
// src/documents/kit/samples.ts, shared with the kit, so an edit there (or to the sample data) could
// quietly shrink what this proves. `--pin` rewrites the list after a change meant to make.
{
  const lines = corpus.map((d) => `${createHash('sha256').update(JSON.stringify(d.model)).digest('hex')}  ${d.id}`);
  if (process.argv.includes('--pin')) {
    fs.writeFileSync(LIST, `${lines.join('\n')}\n`);
    console.log(`Pinned ${corpus.length} documents in ${path.relative(ROOT, LIST)}`);
    process.exit(0);
  }
  const pinned = new Map(fs.readFileSync(LIST, 'utf8').trim().split('\n').map((l) => l.split(/\s+/).reverse()));
  const actual = new Map(lines.map((l) => l.split(/\s+/).reverse()));
  const off = [
    ...[...pinned.keys()].filter((id) => !actual.has(id)).map((id) => `${id} is gone`),
    ...[...actual.keys()].filter((id) => !pinned.has(id)).map((id) => `${id} is new`),
    ...[...actual].filter(([id, hash]) => pinned.has(id) && pinned.get(id) !== hash).map(([id]) => `${id} changed`),
  ];
  check(`the ${corpus.length} documents drawn are the ${pinned.size} pinned in scripts/documents.sha256`, !off.length,
    `${off.slice(0, 8).join('; ')}${off.length > 8 ? ` and ${off.length - 8} more` : ''}. This guard proves the documents in that list and no others, so one removed or changed (in src/documents/kit/samples.ts or the sample data) shrinks what it proves without a word. If the change is meant, run node scripts/agent-test.mjs scripts/documents-parity.mjs --pin and commit the list, where a reviewer sees it`);
}

// ---- Checks that need no browser ----

// The reference is how documents look today, so its files are pinned: an edit to one (to the
// reference and Standard alike, say) fails here by name, where a reviewer sees it.
{
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.relative(ROOT, path.join(dir, e.name))]));
  const pinned = new Map(fs.readFileSync(PINS, 'utf8').trim().split('\n').map((l) => l.split(/\s+/).reverse()));
  const actual = files(REFERENCE);
  const off = [
    ...actual.filter((f) => !pinned.has(f)).map((f) => `${f} is not pinned`),
    ...[...pinned.keys()].filter((f) => !actual.includes(f)).map((f) => `${f} is missing`),
    ...actual.filter((f) => pinned.has(f) && createHash('sha256').update(fs.readFileSync(f)).digest('hex') !== pinned.get(f)).map((f) => `${f} differs from its pinned sha256`),
  ];
  check(`scripts/reference/ is unchanged: all ${actual.length} files match scripts/reference.sha256`, !off.length,
    `${off.join('; ')}. The reference is how documents look today and must not be edited to make a difference pass: change the Standard bundle to match it instead`);
}

// Standard's stylesheet names Inter's files as fonts/<file>; a document's page may load nothing
// from an address, so they are written in as data: URLs, as the app and the PDF server do.
const { bundle: STANDARD, bytes: fontBytes } = await inlineBundle(STANDARD_FILES, (p) => STANDARD_FONTS[p]);
check('every file Standard\'s stylesheet names is written in as data:', !/url\((?!data:)/.test(STANDARD.css));
console.log(`  Standard with its fonts: ${(STANDARD.css.length / 1024).toFixed(0)} kB of CSS per document page (${(fontBytes / 1024).toFixed(0)} kB of it fonts)`);

// The frame's whole guard: its sandbox (no scripts, so a template can't use the app's origin) and the
// page's policy, first in <head>.
const PINNED_SANDBOX = 'allow-same-origin allow-modals';
// Fonts are the one thing a page may load: on the server, written in as data: (it blocks every
// request); on screen and in Print / PDF, from the one directory of the app's own origin that holds
// Inter's files (FONTS in DocumentFrame.tsx), which the app has already loaded.
const PINNED_POLICY = (fonts) => `default-src 'none'; style-src 'unsafe-inline'; font-src ${fonts}; base-uri 'none'; form-action 'none'`;
{
  const frame = fs.readFileSync(path.join(ROOT, 'src/components/DocumentFrame.tsx'), 'utf8');
  const sandboxes = [...frame.matchAll(/sandbox(?:=\{|', )(\w+)/g)].map((m) => m[1]);
  check(`DocumentFrame.tsx: the sandbox is "${PINNED_SANDBOX}", both frames use it, and "allow-scripts" appears nowhere`,
    frame.includes(`DOCUMENT_SANDBOX = '${PINNED_SANDBOX}'`) && sandboxes.length === 2 && sandboxes.every((v) => v === 'DOCUMENT_SANDBOX') && !frame.includes('allow-scripts'), `sandbox values: ${sandboxes.join(', ')}`);
  const head = renderDocument(corpus[0].model).match(/<head>(<meta[^>]*>)/)?.[1];
  const dir = 'https://app.example/assets/';
  const screenHead = renderDocument(corpus[0].model, STANDARD_FILES, dir).match(/<head>(<meta[^>]*>)/)?.[1];
  check('the policy is pinned (fonts from data: on the server, from one directory on screen) and is the first thing in every document page\'s <head>',
    DOCUMENT_POLICY === PINNED_POLICY('data:') && documentPolicy(dir) === PINNED_POLICY(dir) && head === `<meta http-equiv="Content-Security-Policy" content="${PINNED_POLICY('data:')}">` && screenHead === `<meta http-equiv="Content-Security-Policy" content="${PINNED_POLICY(dir)}">`, `${head} ${screenHead}`);
}

/** Paths in a view that are missing, or not in VIEW_SCHEMA. Null is a present, empty value. */
function keyProblems(value, schema, at = 'view') {
  if (value === undefined) return [`${at} is missing`];
  if (value === null || schema === true) return [];
  if (Array.isArray(schema)) return Array.isArray(value) ? value.flatMap((v, i) => keyProblems(v, schema[0], `${at}[${i}]`)) : [`${at} is not a list`];
  if (typeof value !== 'object' || Array.isArray(value)) return [`${at} is not an object`];
  const extra = Object.keys(value).filter((k) => !(k in schema)).map((k) => `${at}.${k} is not in VIEW_SCHEMA`);
  return [...extra, ...Object.keys(schema).flatMap((k) => keyProblems(value[k], schema[k], `${at}.${k}`))];
}
const missing = corpus.flatMap((d) => keyProblems(documentView(d.model), VIEW_SCHEMA).map((p) => `${d.id}: ${p}`));
check(`every key of DocumentViewData is present on all ${corpus.length} views`, !missing.length, missing.slice(0, 5).join('; '));

// renderDocument, warm: every document drawn 3 times first, then 20 times each.
for (let n = 0; n < 3; n++) for (const d of corpus) renderDocument(d.model, STANDARD);
const perDoc = corpus.map((d) => {
  const t0 = performance.now();
  for (let n = 0; n < 20; n++) renderDocument(d.model, STANDARD);
  return ((performance.now() - t0) / 20) * 1000;
}).sort((a, b) => a - b);
console.log(`  renderDocument, warm: median ${perDoc[perDoc.length >> 1].toFixed(0)} µs per document (range ${perDoc[0].toFixed(0)}–${perDoc[perDoc.length - 1].toFixed(0)} µs over ${corpus.length})`);
phase('documents and checks');

// ---- The controls: the same bundle with one glyph, one colour, or keep, changed ----

function changed(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`control: expected "${from}" exactly once`);
  return text.replace(from, to);
}
const glyphControl = { ...STANDARD, document: changed(STANDARD.document, '<!----> subtotal', '<!----> subtotaI') };
const colourControl = { ...STANDARD, css: changed(STANDARD.css, '--bd-muted: #6b7280;', '--bd-muted: #6b7281;') };
// Pin the whole corpus before splitting captures. Keep the full set for print selection.
const shard = process.env.DOCUMENT_SHARD;
if (shard !== undefined && shard !== '1' && shard !== '2') throw Error('Expected DOCUMENT_SHARD 1 or 2');
const partition = items => shard ? items.filter((_, i) => i % 2 === Number(shard) - 1) : items;
const docs = partition(corpus);
if (shard) console.log(`Document shard ${shard}/2: ${docs.length} of ${corpus.length}`);
// Exercise the colour control for each kind in this partition.
const colourDocs = new Set(Object.values(Object.groupBy(docs, (d) => d.model.kind)).map((g) => g[0].id));
// keep wrong: the totals and closing kept on one page where they should not be, and the reverse.
if (STANDARD.document.split('{{#keep}}').length !== 3) throw new Error('control: expected {{#keep}} twice');
const keepControl = { ...STANDARD, document: STANDARD.document.replaceAll('{{#keep}}', '{{^keep}}') };
const hasSubtotal = (m) => m.body?.kind === 'table' && m.body.sections.flat().some((r) => r.kind === 'subtotal');

// ---- The reference: the frozen React renderer, its frozen helpers and the app's frozen CSS ----

// DocumentView.tsx is byte for byte the app's, so its two imports name the app's modules. They
// resolve to the frozen helpers instead; anything else it imported from src/ would show in the
// bundle's inputs, which are checked below.
const FROZEN_IMPORTS = { '../model': 'format.ts', '../core/documents/model': 'format.ts' };
const frozenImports = {
  name: 'frozen-imports',
  setup(b) {
    b.onResolve({ filter: /^\.\.\// }, (a) =>
      a.importer === path.join(REFERENCE, 'DocumentView.tsx') && FROZEN_IMPORTS[a.path] ? { path: path.join(REFERENCE, FROZEN_IMPORTS[a.path]) } : undefined,
    );
  },
};
fs.rmSync(CACHE, { recursive: true, force: true });
fs.mkdirSync(DIFFS, { recursive: true });
const { metafile } = await esbuild({
  stdin: {
    contents: `import { createElement } from 'react'; import { flushSync } from 'react-dom'; import { createRoot } from 'react-dom/client';
      import { DocumentView } from './scripts/reference/DocumentView';
      let roots = [];
      window.renderReact = (doc) => {
        for (const root of roots) root.unmount();
        roots = ['screen', 'print'].map((id) => createRoot(document.getElementById(id)));
        for (const root of roots) flushSync(() => root.render(createElement(DocumentView, { doc })));
        document.title = doc.name; // as renderDocument's page has, since a PDF carries it
      };`,
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile: path.join(CACHE, 'reference.js'),
  bundle: true, format: 'iife', minify: true, jsx: 'automatic', logLevel: 'warning', plugins: [frozenImports], metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
});
const fromApp = Object.keys(metafile.inputs).filter((f) => !f.startsWith('node_modules/') && !f.startsWith('scripts/reference/') && f !== '<stdin>');
check('the reference bundles nothing from the app: only React and scripts/reference/', !fromApp.length, fromApp.join(', '));
phase('reference bundle');
const referencePage = `<!doctype html><html lang="en"><head><meta charset="utf-8">${REFERENCE_CSS.map((f) => `<link rel="stylesheet" href="/assets/${f}">`).join('')}<style>@media screen and (min-width: 561px) { .budget-doc { min-height: 1056px; } }</style></head><body><div class="bt-doc-col" id="screen"></div><div class="print-only" id="print"></div><script src="/reference.js"></script></body></html>`;

// ---- One server for both: the reference page and its frozen assets, the bundle's pages and fonts ----

const pages = new Map(); // "/standard/<name>.html" -> HTML
const notFound = new Set();
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.html': 'text/html' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const send = (body, file) => res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  if (url === '/reference.html') return send(referencePage, url);
  if (pages.has(url)) return send(pages.get(url), url);
  const file = url === '/reference.js' ? path.join(CACHE, 'reference.js') : url.startsWith('/assets/') ? path.join(REFERENCE, 'assets', path.basename(url)) : null;
  if (!file || !fs.existsSync(file)) {
    if (url !== '/favicon.ico') notFound.add(url);
    return res.writeHead(404).end();
  }
  res.setHeader('cache-control', 'max-age=3600'); // fonts and scripts: fetched once per tab, not per page
  send(fs.readFileSync(file), file);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
function serve(name, bundle, model) {
  const url = `/standard/${name}.html`;
  pages.set(url, renderDocument(model, bundle));
  return url;
}

// ---- Captures ----

const MODES = [
  { id: 'screen 1280', viewport: { width: 1280, height: 900 }, scale: 2, media: 'screen' },
  { id: 'phone 390', viewport: { width: 390, height: 800 }, scale: 2, media: 'screen' },
  // Between the two: rules that scale with the width (clamp, vw) or apply to a range of widths.
  // At 1x, since the two above already compare at 2x.
  { id: 'tablet 768', viewport: { width: 768, height: 1024 }, scale: 1, media: 'screen' },
  { id: 'print media', viewport: { width: 816, height: 1056 }, scale: 2, media: 'print' },
  { id: 'pdf', pdf: true, media: 'print' },
];

/**
 * A tab: a page in one mode's context, and its CDP session. The reference page loads once per tab
 * and draws each document in place; each of Standard's pages loads anew, and gets the mode's media
 * after it loads.
 */
async function openTab(context, mode, url) {
  const page = await context.newPage();
  if (url) await page.goto(ORIGIN + url, { waitUntil: 'load' });
  await page.emulateMedia({ media: mode.media });
  return { page, cdp: await context.newCDPSession(page), mode };
}

/**
 * Waits for the drawn page's fonts. Returns its full size, as Playwright measures it for a
 * full-page screenshot, and where the company name is drawn.
 */
async function measure(tab) {
  const state = await tab.page.evaluate(async () => {
    await document.fonts.ready;
    const { body: b, documentElement: d } = document;
    const name = [...document.querySelectorAll('.bd-company')].map((e) => e.getBoundingClientRect()).find((r) => r.width && r.height);
    const paper = [...document.querySelectorAll('.budget-doc')].map((e) => e.getBoundingClientRect()).find((r) => r.width && r.height);
    return {
      inter: document.fonts.check('13px "Inter Variable"') && [...document.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded'),
      width: Math.max(b.scrollWidth, d.scrollWidth, b.offsetWidth, d.offsetWidth, b.clientWidth, d.clientWidth),
      height: Math.max(b.scrollHeight, d.scrollHeight, b.offsetHeight, d.offsetHeight, b.clientHeight, d.clientHeight),
      paperHeight: paper?.height ?? 0,
      name: name && { x: name.left + scrollX, y: name.top + scrollY, width: name.width, height: name.height },
    };
  });
  if (!state.inter) throw new Error(`Inter Variable did not load on ${tab.page.url()}`);
  return state;
}

/**
 * A full-page screenshot, as Playwright's page.screenshot({ fullPage: true }) takes it but with
 * Chrome's faster PNG encoding, which is lossless: the same pixels in a bigger file, in half the
 * time. A check below proves the pixels equal Playwright's.
 */
async function screenshot(tab, { width, height }) {
  const { viewport, scale } = tab.mode;
  const { data } = await tab.cdp.send('Page.captureScreenshot', {
    format: 'png', optimizeForSpeed: true, captureBeyondViewport: width > viewport.width || height > viewport.height, clip: { x: 0, y: 0, width, height, scale },
  });
  return Buffer.from(data, 'base64');
}

/** The drawn page, as the tab's mode captures it. */
async function capture(tab) {
  const state = await measure(tab);
  if (tab.mode.pdf) return { bytes: await tab.page.pdf({ preferCSSPageSize: true, printBackground: true }), state };
  return { bytes: await screenshot(tab, state), state };
}
/**
 * The kinds the frozen renderer knew: a proposal and a change order were both a 'budget' then, and
 * a bid package a 'bid-request'. The app's renderer tells them apart the same way today.
 */
const FROZEN_KINDS = { proposal: 'budget', 'change-order': 'budget', 'bid-package': 'bid-request' };
async function captureReference(tab, model) {
  await tab.page.evaluate((m) => window.renderReact(m), { ...model, kind: FROZEN_KINDS[model.kind] ?? model.kind });
  return capture(tab);
}
async function captureStandard(tab, url) {
  await tab.page.goto(ORIGIN + url, { waitUntil: 'load' });
  await tab.page.emulateMedia({ media: tab.mode.media });
  return capture(tab);
}

// ---- Comparing captures ----

function differingPixels(a, b) {
  if (a.equals(b)) return 0;
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) return Infinity;
  let n = 0;
  for (let i = 0; i < A.data.length; i += 4) if (A.data.readUInt32LE(i) !== B.data.readUInt32LE(i)) n++;
  return n;
}

/** Every page's MediaBox in a PDF is US Letter (612 × 792 pt = 8.5" × 11"). */
function pdfIsLetter(pdf) {
  const boxes = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
  return boxes.length > 0 && boxes.every((m) => Math.abs(Number(m[3]) - Number(m[1]) - 612) < 1 && Math.abs(Number(m[4]) - Number(m[2]) - 792) < 1);
}
/** How many pages a PDF has. */
const pdfPages = (pdf) => pdf.toString('latin1').match(/\/Type \/Page(?!s)/g)?.length ?? 0;

/** The same PDF bytes, the dates Chrome stamps aside. Byte-identical PDFs draw identically at any dpi. */
const withoutDates = (b) => b.toString('latin1').replace(/\/(CreationDate|ModDate) \([^)]*\)/g, '');
const samePdf = (a, b) => withoutDates(a) === withoutDates(b);

let pdftoppm = true;
/** For a failure message: differing pixels between two PDFs rasterized at 150 dpi, if pdftoppm is installed. */
function pdfPixels(a, b, tmp) {
  const raster = (pdf, tag) => {
    for (const f of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, f));
    fs.writeFileSync(path.join(tmp, `${tag}.pdf`), pdf);
    execFileSync('pdftoppm', ['-r', '150', '-png', path.join(tmp, `${tag}.pdf`), path.join(tmp, tag)], { stdio: 'ignore' });
    return fs.readdirSync(tmp).filter((f) => f.endsWith('.png')).sort().map((f) => fs.readFileSync(path.join(tmp, f)));
  };
  try {
    const pa = raster(a, 'a'), pb = raster(b, 'b');
    return `${pa.length !== pb.length ? `${pa.length} pages against ${pb.length}` : `${pa.reduce((s, p, i) => s + differingPixels(p, pb[i]), 0)} px at 150 dpi`}`;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    pdftoppm = false;
    return 'bytes differ';
  }
}

// ---- Is there a document in a capture at all? ----

/** The top `rows` rows of an 8-bit RGB(A) PNG, decoded without inflating the rest of a long page. */
function pngTop(png, rows) {
  const width = png.readUInt32BE(16), bpp = { 2: 3, 6: 4 }[png[25]];
  if (png[24] !== 8 || !bpp || png[28] !== 0) throw new Error('pngTop: expected an 8-bit RGB or RGBA PNG, not interlaced');
  const idat = [];
  for (let i = 8; i < png.length; i += 12 + png.readUInt32BE(i)) if (png.toString('latin1', i + 4, i + 8) === 'IDAT') idat.push(png.subarray(i + 8, i + 8 + png.readUInt32BE(i)));
  const compressed = Buffer.concat(idat), stride = width * bpp;
  let raw;
  for (let n = 1 << 16; ; n *= 2) {
    raw = zlib.inflateSync(compressed.subarray(0, n), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    if (raw.length >= rows * (stride + 1) || n >= compressed.length) break;
  }
  const out = Buffer.alloc(rows * stride);
  for (let y = 0; y < rows; y++) {
    const filter = raw[y * (stride + 1)], line = y * (stride + 1) + 1, at = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[at + x - bpp] : 0, b = y ? out[at - stride + x] : 0, c = x >= bpp && y ? out[at - stride + x - bpp] : 0;
      let p = 0;
      if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) { const e = a + b - c, ea = Math.abs(e - a), eb = Math.abs(e - b), ec = Math.abs(e - c); p = ea <= eb && ea <= ec ? a : eb <= ec ? b : c; }
      out[at + x] = (raw[line + x] + p) & 255;
    }
  }
  return { width, bpp, data: out };
}

/** Whether a screenshot draws something in the company name's place: its pixels are not all one colour. */
function inked(png, name, scale) {
  if (!name) return false;
  const x0 = Math.floor(name.x * scale), x1 = Math.ceil((name.x + name.width) * scale), y0 = Math.floor(name.y * scale), y1 = Math.ceil((name.y + name.height) * scale);
  const { width, bpp, data } = pngTop(png, y1);
  const first = data.readUIntBE((y0 * width + x0) * bpp, bpp);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data.readUIntBE((y * width + x) * bpp, bpp) !== first) return true;
  return false;
}

/** Whether a PDF draws text: one of its streams, inflated, shows glyphs between BT and ET. */
function pdfDrawsText(pdf) {
  const s = pdf.toString('latin1');
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    try {
      if (/\bBT\b[^]*?\bT[jJ]\b[^]*?\bET\b/.test(zlib.inflateSync(pdf.subarray(start, s.indexOf('endstream', start))).toString('latin1'))) return true;
    } catch {}
  }
  return false;
}

// ---- The app: the paper in its sealed frame, at 1440 px ----

const routed = samples.filter((d) => d.route);
const appDocs = partition(routed);

/**
 * The app's own dev server on sample data: no Supabase settings from the shell or any .env file.
 * It also serves /__frame-harness, a page that shows DocumentFrame and its PrintCopy, with the app's
 * stylesheet and nothing else of it, with any model and bundle.
 */
async function startApp() {
  for (const k of Object.keys(process.env)) if (k.startsWith('VITE_')) delete process.env[k];
  const harness = {
    name: 'frame-harness',
    configureServer(s) {
      s.middlewares.use('/__frame-harness', async (req, res) => {
        const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Frame harness</title></head><body><div id="root"></div><script type="module">
          import { createElement, Fragment } from 'react'; import { createRoot } from 'react-dom/client';
          import '/src/styles.css';
          import * as frame from '/src/components/DocumentFrame.tsx';
          const { DocumentFrame, PrintCopy = () => null } = frame; // without one, the checks below say so
          window.fonts = frame.FONTS;
          const root = createRoot(document.getElementById('root'));
          let first; // one bundle for the page's life, so a second model patches the frame
          window.show = (model, bundle) => root.render(createElement(Fragment, null,
            createElement(DocumentFrame, { model, bundle: (first ??= bundle), title: 'Harness' }),
            createElement(PrintCopy, { model, bundle: first })));
          // Standard's copy alone (no bundle given), as a document's page has it.
          window.showCopy = (model) => createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(PrintCopy, { model }));
        </script></body></html>`;
        res.setHeader('content-type', 'text/html').end(await s.transformIndexHtml('/__frame-harness', html));
      });
    },
  };
  const free = http.createServer();
  await new Promise((r) => free.listen(0, '127.0.0.1', r));
  const port = free.address().port;
  await new Promise((r) => free.close(r));
  const s = await viteServer({
    root: ROOT, mode: 'development', logLevel: 'error', envDir: fs.mkdtempSync(path.join(os.tmpdir(), 'documents-parity-env-')),
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, plugins: [harness],
  });
  return s.listen();
}

/** Waits for every frame on the page to fit and load its fonts, and for the document labelled `label`; its paper's place on the page. */
function framedPaper(page, label) {
  return page.waitForFunction((label) => {
    const frames = [...document.querySelectorAll('main iframe, #root iframe')];
    if (!frames.length) return null;
    for (const el of frames) {
      const d = el.contentDocument;
      if (!d || el.style.visibility || d.fonts.status !== 'loaded' || ![...d.fonts].some((f) => f.status === 'loaded')) return null;
      if (Math.abs(el.offsetHeight - d.documentElement.getBoundingClientRect().height) >= 1) return null;
    }
    const frame = frames[0];
    const doc = frame.contentDocument;
    const paper = doc?.querySelector('.budget-doc');
    if (!paper || paper.getAttribute('aria-label') !== label) return null;
    const f = frame.getBoundingClientRect(), r = paper.getBoundingClientRect();
    // Its box in the page's content column (inside its padding), to compare with main's (PAPER_BOX).
    const detail = document.querySelector('main .page .detail');
    const scale = f.width / frame.offsetWidth;
    if (Math.abs(f.width - frame.parentElement.clientWidth) > 0.01 || r.width !== 816 || Math.abs(f.height - frame.offsetHeight * scale) > 0.01) return null;
    const inColumn = detail && { left: f.x + r.x * scale - detail.getBoundingClientRect().x - parseFloat(getComputedStyle(detail).paddingLeft), width: r.width * scale };
    return { x: f.x + r.x + scrollX, y: f.y + r.y + scrollY, width: r.width, height: r.height, inColumn };
  }, label, { timeout: 15000 }).then((h) => h.jsonValue());
}

/** A rectangle of the page, at 1x, the window `width` wide and tall enough to hold it. Whole rows only. */
async function clip(page, cdp, r, width) {
  await page.setViewportSize({ width, height: Math.ceil(r.y + r.height) + 40 });
  // The viewport resize can change compositing layers while a tab is transitioning.
  // Let Chrome paint the settled frame before comparing every pixel, including the corners.
  await page.evaluate(async () => {
    const animations = document.getAnimations().filter(a => a.playState === 'running' &&
      Number.isFinite(a.effect?.getComputedTiming().endTime));
    await Promise.allSettled(animations.map(a => a.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: r.x, y: r.y, width: r.width, height: Math.floor(r.height), scale: 1 } });
  return Buffer.from(data, 'base64');
}

/**
 * Opens every sample document that has a page in the app, in its Document view in a window `width`
 * wide. Check the scaled box there, then compare pixels at full Letter width.
 * Also check that the app loads its own fonts without inlining them.
 */
async function appCaptures(browser, base, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const reference = await context.newPage();
  await reference.goto(`${ORIGIN}/reference.html`, { waitUntil: 'load' });
  await reference.addStyleTag({ content: '#screen .bd-page { padding: 0 } #screen .budget-doc { padding: 48px; border-radius: 0; box-shadow: none }' });
  const refCdp = await context.newCDPSession(reference);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/`);
  await page.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
  const differing = [];
  const misplaced = [];
  const inlined = [];
  const stubby = [];
  const expected = PAPER_BOX[width];
  for (const doc of appDocs) {
    const label = `${documentView(doc.model).name} document`;
    await page.setViewportSize({ width, height: 900 });
    await openPage(page, doc.route, 'Document');
    const paper = await framedPaper(page, label).catch(() => null);
    if (!paper) { differing.push(`${doc.id} (no document in the frame${errors.length ? `: ${errors.join('; ')}` : ''})`); continue; }
    if (paper.height < 1055.99) stubby.push(`${doc.id} (${paper.width}×${paper.height})`);
    const at = paper.inColumn;
    if (!expected || !at || Math.abs(at.left - expected.left) > 0.01 || Math.abs(at.width - expected.width) > 0.01) misplaced.push(`${doc.id} (${at ? `left ${at.left}, width ${at.width}` : 'no content column'})`);
    if (await page.evaluate(() => /url\(\s*['"]?data:/.test(document.querySelector('main iframe').contentDocument.head.innerHTML))) inlined.push(doc.id);
    // After measuring the displayed scale, compare at native resolution to avoid
    // fractional resampling differences. Keep both captures at the same origin.
    const captureWidth = Math.max(1152, width);
    await page.setViewportSize({ width: captureWidth, height: 900 });
    const native = await framedPaper(page, label);
    const theirs = await step(`app ${width}`, () => clip(page, cdp, native, captureWidth));
    await reference.setViewportSize({ width: captureWidth, height: 900 });
    await reference.evaluate(({ x, y, width }) => Object.assign(document.getElementById('screen').style,
      { marginLeft: `${x}px`, width: `${width}px`, marginTop: `${y}px`, padding: '0' }), native);
    // Proposal 12-1 opens inside the seeded construction agreement packet. Its
    // standalone layout is still checked by the screen, print and PDF captures.
    const expectedModel = doc.id === 'proposal-bud-j12-own'
      ? { ...doc.model, signatures: undefined, closing: '' }
      : doc.model;
    await reference.evaluate((m) => window.renderReact(m), { ...expectedModel, kind: FROZEN_KINDS[doc.model.kind] ?? doc.model.kind });
    await reference.evaluate(() => document.fonts.ready);
    const r = await reference.evaluate(() => { const b = document.querySelector('#screen .budget-doc').getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }; });
    const ours = await step(`reference app ${width}`, () => clip(reference, refCdp, r, captureWidth));
    const px = differingPixels(ours, theirs);
    if (px) {
      fs.writeFileSync(path.join(DIFFS, `${doc.id}.app-${width}.reference.png`), ours);
      fs.writeFileSync(path.join(DIFFS, `${doc.id}.app-${width}.app.png`), theirs);
      differing.push(`${doc.id} (${px === Infinity ? `paper ${r.width}×${r.height} against ${paper.width}×${paper.height}` : `${px} px`})`);
    }
  }
  await context.close();
  return { differing, misplaced, inlined, stubby };
}

/** Goes to a page by the app's own navigation (no reload) and shows the view named `view`, or the first. */
async function openPage(page, route, view) {
  await page.evaluate((to) => { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0); }, route);
  const views = page.getByRole('group', { name: 'View' }).getByRole('button');
  const button = view ? views.filter({ hasText: new RegExp(`^${view}$`) }) : views.first();
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}

/**
 * Clicks Print / PDF and waits for the print frame to call print(), which it does instead of
 * printing. Resolves with the frame's page as it is then (its HTML, whether its fonts loaded, the
 * frames' policy), or with what the page says instead within `ms`.
 */
async function printed(page, ms = 15000) {
  const result = page.evaluate((ms) => new Promise((resolve) => {
    const get = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get() {
        const w = get.call(this);
        if (w && this.getAttribute('aria-hidden') === 'true') {
          const frame = this;
          w.print = () => {
            const d = frame.contentDocument;
            resolve({
              html: `<!doctype html>${d.documentElement.outerHTML}`,
              titled: d.title === document.title,
              fonts: [...d.fonts].filter((f) => f.status !== 'unloaded').map((f) => `${f.family} ${f.unicodeRange.slice(0, 12)} ${f.status}`),
              inter: d.fonts.check('13px "Inter Variable"') && [...d.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded'),
            });
          };
        }
        return w;
      },
    });
    setTimeout(() => resolve({ said: document.querySelector('main [role=alert]')?.textContent ?? null }), ms);
  }), ms);
  await page.getByRole('button', { name: 'Print / PDF' }).click();
  return result;
}

/**
 * Print / PDF from the app: for one document of each kind, what the print frame holds when it
 * calls print() is printed with page.pdf(), as Chrome prints it, and must equal the reference's PDF.
 * Its title is the browser tab's (the file name browsers suggest), so the PDF is made with the
 * document's name as the reference's is, once that's checked.
 * Then the fonts: the first document of a session must not wait on a font file the app hasn't
 * loaded, and Print / PDF must print in Inter or say it can't, never print in a fallback font.
 * Returns [what, ok, detail] for each check.
 */
async function appPrints(browser, base) {
  const out = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pdfContext = await browser.newContext({ deviceScaleFactor: 1 });
  const reference = await openTab(pdfContext, MODES.find((m) => m.pdf), '/reference.html');
  const pdfPage = await pdfContext.newPage();
  await pdfPage.emulateMedia({ media: 'print' });
  const page = await context.newPage();
  await page.goto(`${base}/`);
  await page.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
  const { kinds, longest } = printedDocs();
  const differing = [], unfonted = [];
  let pages = 0;
  for (const doc of [...kinds, longest]) {
    // From the record's own view, not the Document view: Print / PDF prints from any view.
    await openPage(page, doc.route, null);
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    const got = await printed(page);
    if (!got.html) { differing.push(`${doc.id} (nothing printed${got.said ? `: ${got.said}` : ''})`); continue; }
    if (!got.inter || got.fonts.some((f) => !f.endsWith(' loaded'))) unfonted.push(`${doc.id} (${got.fonts.join(', ') || 'no fonts'})`);
    if (!got.titled) differing.push(`${doc.id} (its title is not the tab's)`);
    await pdfContext.route(`${base}/__printed`, (r) => r.fulfill({ contentType: 'text/html', body: got.html }));
    await pdfPage.goto(`${base}/__printed`, { waitUntil: 'load' });
    await pdfPage.evaluate(async (name) => { document.title = name; await document.fonts.ready; }, doc.model.name);
    const theirs = await step('app print', () => pdfPage.pdf({ preferCSSPageSize: true, printBackground: true }));
    await pdfContext.unroute(`${base}/__printed`);
    const { bytes: ours } = await captureReference(reference, doc.model);
    pages = Math.max(pages, pdfPages(ours));
    if (!samePdf(ours, theirs)) {
      fs.writeFileSync(path.join(DIFFS, `${doc.id}.app-print.reference.pdf`), ours);
      fs.writeFileSync(path.join(DIFFS, `${doc.id}.app-print.app.pdf`), theirs);
      differing.push(`${doc.id} (${pdfPages(ours)} pages against ${pdfPages(theirs)})`);
    }
  }
  const tried = kinds.length + 1;
  out.push([`Print / PDF from the app: ${tried - differing.length} of ${tried} documents (one of each kind, and one of ${pages} pages) print byte-identical to the reference's PDF, the dates Chrome stamps aside, titled as the tab is`, !differing.length && pages > 1, differing.join(', ') || `the longest printed ${pages} page(s)`]);
  out.push(['Print / PDF from the app: each printed in Inter, every font it asked for loaded before print()', !unfonted.length, unfonted.join('; ')]);
  await context.close();

  // The first document of a session, with every font file the app hasn't already loaded held back 10 s.
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    const loaded = new Set();
    p.on('requestfinished', (r) => r.url().endsWith('.woff2') && loaded.add(r.url()));
    await p.goto(`${base}/`);
    await p.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
    await p.waitForFunction(() => [...document.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded'));
    p.removeAllListeners('requestfinished');
    const held = [];
    // A font file, however it is asked for (not the dev server's `?import&url` modules naming one).
    await ctx.route(/\.woff2$/, async (r) => {
      if (loaded.has(r.request().url())) return r.continue();
      held.push(r.request().url().split('/').pop());
      await new Promise((x) => setTimeout(x, 10000));
      await r.continue().catch(() => {});
    });
    const doc = routed[0];
    const t0 = performance.now();
    await openPage(p, doc.route, 'Document');
    const paper = await framedPaper(p, `${documentView(doc.model).name} document`).catch(() => null);
    const ms = performance.now() - t0;
    out.push([`the first document of a session shows in Inter in ${(ms / 1000).toFixed(1)} s with every font file but those the app has loaded (${[...loaded].map((u) => u.split('/').pop()).join(', ')}) held back 10 s`, !!paper && ms < 5000, `${paper ? '' : 'no document in 15 s; '}held ${held.join(', ') || 'none'}`]);
    // Its policy: fonts from one directory of the app's origin, which every font it names is in.
    const framed = await p.evaluate(() => {
      const d = document.querySelector('main iframe').contentDocument;
      return { policy: d.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content, urls: [...d.head.innerHTML.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]) };
    });
    const dir = framed.policy?.match(/font-src (\S+);/)?.[1] ?? '';
    out.push([`the frame's policy is the pinned one, its fonts from one directory of the app's origin (${dir.replace(base, '')}), where every font its page names is`,
      framed.policy === PINNED_POLICY(dir) && dir.startsWith(`${base}/`) && dir.endsWith('/') && dir.length > base.length + 1 && framed.urls.length > 0 && framed.urls.every((u) => u.startsWith(dir)), `${framed.policy}; ${framed.urls.slice(0, 3).join(', ')}`]);
    await ctx.close();
  }

  // Print / PDF with Inter's files taking 2 s, the browser's cache off: it waits for them.
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(`${base}/`);
    await p.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
    await (await ctx.newCDPSession(p)).send('Network.setCacheDisabled', { cacheDisabled: true });
    let held = 0;
    await ctx.route(/\.woff2$/, async (r) => { held++; await new Promise((x) => setTimeout(x, 2000)); await r.continue().catch(() => {}); });
    await openPage(p, routed[0].route, null);
    await p.getByRole('heading', { level: 1 }).first().waitFor();
    const t0 = performance.now();
    const got = await printed(p);
    out.push([`Print / PDF with Inter's files taking 2 s waits for them (${held} held, print() after ${((performance.now() - t0) / 1000).toFixed(1)} s): it prints in Inter, every font it asked for loaded`, !!got.html && got.inter && got.fonts.every((f) => f.endsWith(' loaded')), got.html ? got.fonts.join(', ') || 'no fonts' : `nothing printed: ${got.said}`]);
    await ctx.close();
  }

  // Print / PDF with Inter's files failing: it must say so, and not print.
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.route(/\.woff2$/, (r) => r.abort());
    const p = await ctx.newPage();
    await p.goto(`${base}/`);
    await p.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
    await openPage(p, routed[0].route, 'Document');
    await p.getByRole('heading', { level: 1 }).first().waitFor();
    const got = await printed(p, 8000);
    out.push(['Print / PDF with Inter\'s files failing does not print in another font: it says why instead', !got.html && /font/i.test(got.said ?? ''), got.html ? `printed with fonts ${got.fonts.join(', ') || 'none'}` : `said ${JSON.stringify(got.said)}`]);
    await ctx.close();
  }
  await pdfContext.close();
  return out;
}

/** One document of each kind, and the longest bill or budget, which prints on more than one page. */
function printedDocs() {
  const kinds = Object.values(Object.groupBy(routed, (d) => d.kind)).map((g) => g[0]);
  const longest = routed.filter((d) => !kinds.includes(d)).sort((a, b) => JSON.stringify(b.model).length - JSON.stringify(a.model).length)[0];
  return { kinds, longest };
}

/**
 * The browser's own Print (its menu, the share sheet), which prints the app's page: page.pdf() of
 * the page itself, the documents Print / PDF prints, in the light theme from the record's own view
 * and in the dark one from the Document view, must equal the reference's PDF; and an edit must reach
 * the page's copy. Returns [what, ok, detail].
 */
async function menuPrints(browser, base) {
  const { kinds, longest } = printedDocs();
  const pdfContext = await browser.newContext({ deviceScaleFactor: 1 });
  const reference = await openTab(pdfContext, MODES.find((m) => m.pdf), '/reference.html');
  const references = new Map();
  for (const doc of [...kinds, longest]) references.set(doc.id, (await captureReference(reference, doc.model)).bytes);
  await pdfContext.close();
  const off = [];
  for (const mode of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript((m) => localStorage.setItem('bt-appearance', JSON.stringify({ mode: m })), mode);
    const p = await ctx.newPage();
    await p.goto(`${base}/`);
    await p.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
    if ((await p.evaluate(() => document.documentElement.dataset.mode)) !== mode) off.push(`the app is not in ${mode} mode`);
    for (const doc of [...kinds, longest]) {
      await openPage(p, doc.route, mode === 'light' ? null : 'Document');
      const label = `${documentView(doc.model).name} document`;
      const copied = await p.waitForFunction((label) => document.querySelector('body > .doc-print')?.shadowRoot?.querySelector('.budget-doc')?.getAttribute('aria-label') === label, label, { timeout: 5000 }).then(() => true, () => false);
      if (!copied) { off.push(`${doc.id} ${mode} (no copy of it on the page)`); continue; }
      // Printed once the page has drawn, as a person prints it. Printed while the frame was still
      // loading, Chrome sometimes printed the copy in a fallback font (in 4 of 26 runs; a second
      // page.pdf() a moment later printed it in Inter); waiting for the frame, in 0 of 15.
      if (mode === 'dark' && !(await framedPaper(p, label).catch(() => null))) { off.push(`${doc.id} ${mode} (no document in the frame)`); continue; }
      const fonts = await p.evaluate(async (name) => { document.title = name; await document.fonts.ready; return [...document.fonts].filter((f) => f.status !== 'unloaded').map((f) => `${f.family} ${f.unicodeRange.slice(0, 12)} ${f.status}`).join(', '); }, doc.model.name);
      const theirs = await step('app menu print', () => p.pdf({ preferCSSPageSize: true, printBackground: true }));
      const ours = references.get(doc.id);
      if (!samePdf(ours, theirs)) {
        fs.writeFileSync(path.join(DIFFS, `${doc.id}.menu-print-${mode}.reference.pdf`), ours);
        fs.writeFileSync(path.join(DIFFS, `${doc.id}.menu-print-${mode}.app.pdf`), theirs);
        off.push(`${doc.id} ${mode} (${pdfPages(ours)} pages against ${pdfPages(theirs)}; the page's fonts: ${fonts || 'none'})`);
      }
    }
    if (mode === 'light') {
      // An edit reaches the copy when the browser is idle, and at once when printing starts.
      await openPage(p, '/budgets/bud-j2', 'Document');
      const drawn = await framedPaper(p, 'Proposal 2-1 document').catch(() => null);
      await p.waitForFunction(() => document.querySelector('body > .doc-print')?.shadowRoot?.querySelector('.budget-doc'), null, { timeout: 5000 }).catch(() => {});
      const stale = !drawn ? ['no document in the frame'] : await p.evaluate(async () => {
        if (!document.querySelector('body > .doc-print')?.shadowRoot?.querySelector('body')) return ['no copy of it on the page'];
        const copy = () => document.querySelector('body > .doc-print').shadowRoot.querySelector('body').textContent;
        const frame = () => document.querySelector('main iframe')?.contentDocument?.body?.textContent;
        const box = document.querySelector('main [role="switch"][aria-label="Show quantities"]');
        if (!box || box.disabled) return ['no Show quantities to click'];
        const problems = [];
        const before = copy();
        box.click();
        if (copy() !== before) problems.push('the copy was redrawn in the edit\'s own task');
        dispatchEvent(new Event('beforeprint'));
        if (copy() !== frame()) problems.push('printing started and the copy was not the frame\'s document');
        box.click();
        const t0 = performance.now();
        while (copy() !== frame() && performance.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 50));
        if (copy() !== frame()) problems.push('3 s after an edit the copy was still not the frame\'s document');
        return problems;
      });
      off.push(...stale.map((x) => `bud-j2: ${x}`));
    }
    await ctx.close();
  }
  return [[`the browser's own Print: page.pdf() of the app's page, ${kinds.length + 1} documents in light (from the record's own view) and dark (from the Document view), byte-identical to the reference's PDF, the dates Chrome stamps aside; an edit reaches its copy`, !off.length, off.join(', ')]];
}

/**
 * A template that tries everything: scripts and handlers, outside images, styles, fonts and frames,
 * a form, a refresh, links out of the frame, and styles aimed at the page around it. It is shown in
 * the real DocumentFrame, then patched with a second document, and its links and form are clicked.
 * Returns [what, ok, detail] for each check.
 */
async function hostile(browser, base, own = false) {
  const requests = [];
  const evil = http.createServer((req, res) => { requests.push(req.url); res.end('evil'); });
  await new Promise((r) => evil.listen(0, '127.0.0.1', r));
  const EVIL = `http://127.0.0.1:${evil.address().port}`;
  const pwn = (what) => `try{(window.top.__pwned=window.top.__pwned||[]).push('${what}')}catch(e){(window.__pwned=window.__pwned||[]).push('${what}')}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const popups = [];
  context.on('page', (p) => popups.push(p.url()));
  // Every request the frame makes that reaches the app's own origin (the policy refuses the rest
  // before they leave the browser): fonts, from the one directory it names.
  const ours = [];
  context.on('requestfinished', (r) => r.frame() !== page.mainFrame() && r.url().startsWith(base) && ours.push(r.url()));
  await page.goto(`${base}/__frame-harness`);
  await page.waitForFunction(() => window.show);
  const FONTS = (await page.evaluate(() => window.fonts)) ?? `${base}/(no FONTS from DocumentFrame)/`;
  const bundle = {
    document: `<div id="hostile"><h1>{{name}}</h1>
<script>${pwn('script')};fetch('${EVIL}/fetch')</script>
<img alt="x" src="data:," onerror="${pwn('onerror')}"><svg onload="${pwn('svg-onload')}"></svg>
<img alt="outside" src="${EVIL}/img-{{meta.0.text}}.png"><link rel="stylesheet" href="${EVIL}/link.css">
<form action="${EVIL}/form" method="post"><input name="q" value="secret"><button id="hostile-submit" type="submit">Submit</button></form>
<meta http-equiv="refresh" content="1;url=${EVIL}/refresh">
<a id="hostile-plain" href="${EVIL}/plain">Plain link</a> <a id="hostile-top" href="${EVIL}/top" target="_top">Top link</a> <a id="hostile-blank" href="${EVIL}/blank" target="_blank">Blank link</a>
<iframe src="${EVIL}/frame" title="inner"></iframe><object data="${EVIL}/object"></object><video src="${EVIL}/video.mp4" autoplay></video>
<style>@font-face{font-family:Leak;src:url(${FONTS}leak-{{meta.0.text}}.woff2)} @font-face{font-family:Api;src:url(${base}/api/leak-{{meta.0.text}}.woff2)}</style>
<p style="font-family:Leak">leak</p><p style="font-family:Api">api</p><img alt="api" src="${base}/api/img-{{meta.0.text}}.png">
<div class="hostile-bg">bg</div><div class="hostile-overlay">OVERLAY</div></div>`,
    partials: {},
    // as a company's own bundle: its page's policy also allows data: images and fonts
    ...(own ? { version: { id: 'hostile', number: 1 } } : {}),
    css: `@import url(${EVIL}/import.css); @font-face{font-family:Evil;src:url(${EVIL}/font.woff2)} #hostile{font-family:Evil}
@font-face{font-family:ApiCss;src:url(${base}/api/font.woff2)} h1{font-family:ApiCss}
.hostile-bg{background:url(${EVIL}/bg.png)} html, body, :root { background: red !important; --primary: red !important; }
.hostile-overlay { position: fixed; inset: 0; background: rgb(255 0 0 / 0.35); z-index: 2147483647; }`,
  };
  const model = docs[0].model;
  const shown = (name) => page.waitForFunction((name) => {
    const f = document.querySelector('iframe');
    return !f?.style.visibility && f?.contentDocument?.querySelector('#hostile h1')?.textContent === name;
  }, name, { timeout: 15000 });
  await page.evaluate(([m, b]) => window.show(m, b), [model, bundle]);
  await shown(model.name);
  await page.evaluate(([m, b]) => window.show(m, b), [{ ...model, name: `${model.name} again`, meta: [{ label: 'Number', text: 'patched' }] }, bundle]);
  await shown(`${model.name} again`);
  // Clicked on the elements themselves: the overlay covers them.
  const frame = page.frameLocator('iframe[title="Harness"]');
  const unclicked = [];
  for (const id of ['hostile-plain', 'hostile-top', 'hostile-blank', 'hostile-submit']) {
    await frame.locator(`#${id}`).dispatchEvent('click', {}, { timeout: 3000 }).catch(() => unclicked.push(id));
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(1000); // past the refresh
  const state = await page.evaluate(() => {
    const f = document.querySelector('iframe');
    return {
      sandbox: f.getAttribute('sandbox'), top: location.pathname, frameUrl: f.contentWindow.location.href,
      pwned: [...(window.__pwned ?? []), ...(f.contentWindow.__pwned ?? [])],
      background: getComputedStyle(document.body).backgroundColor,
    };
  }).catch((e) => ({ error: e.message }));
  // The app's page itself, every shadow root in it included, must hold nothing of the template;
  // printed, it shows only the note that says to use Print / PDF. Then Standard's copy, shown the
  // same way, proves the search reaches into shadow roots.
  const inPage = () => page.evaluate(() => {
    const roots = [document];
    for (let i = 0; i < roots.length; i++) for (const e of roots[i].querySelectorAll('*')) if (e.shadowRoot) roots.push(e.shadowRoot);
    const text = roots.map((r) => (r === document ? r.body : r).textContent).join('\n');
    return { template: roots.some((r) => r.querySelector('#hostile, .hostile-overlay')) || /OVERLAY|Plain link/.test(text), documents: roots.filter((r) => r.querySelector('.budget-doc')).length };
  });
  const untrusted = await inPage().catch((e) => ({ error: e.message }));
  await page.emulateMedia({ media: 'print' });
  const printedNote = await page.evaluate(() => [...document.body.children].filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.textContent.trim())).catch((e) => [e.message]);
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate((m) => window.showCopy(m), model);
  const trusted = await page.waitForFunction(() => [...document.querySelectorAll('body > .doc-print')].some((e) => e.shadowRoot?.querySelector('.budget-doc')), null, { timeout: 5000 })
    .then(inPage, (e) => ({ error: e.message }));
  await context.close();
  evil.close();
  const as = own ? "as a company's own bundle (data: images and fonts allowed), " : '';
  return [
    [`${as}its sandbox is "${PINNED_SANDBOX}"`, state.sandbox === PINNED_SANDBOX, state.sandbox ?? state.error],
    [`${as}no script or handler ran, in the frame or the page`, Array.isArray(state.pwned) && !state.pwned.length, (state.pwned ?? []).join(', ') || state.error],
    [`${as}its server got 0 requests, through a patch, links, a form and a refresh`, !requests.length, requests.join(', ')],
    [`${as}on the app's own origin it reached only the fonts' directory (${FONTS.replace(base, '')}), as fonts no script can read: ${ours.length} request(s), ${ours.map((u) => u.replace(FONTS, '')).join(', ') || 'none'}; none to /api`,
      ours.every((u) => u.startsWith(FONTS)) && !ours.some((u) => u.includes('/api/')), ours.join(', ')],
    [`${as}each link and the form were clicked, and the page and the frame stayed where they were, and nothing opened`, !unclicked.length && state.top === '/__frame-harness' && state.frameUrl === 'about:srcdoc' && !popups.length, `${unclicked.length ? `could not click ${unclicked.join(', ')}; ` : ''}${state.top} ${state.frameUrl} ${popups.join(', ')}`],
    [`${as}its styles stayed inside the frame`, state.background === 'rgba(0, 0, 0, 0)', state.background],
    [`${as}its PrintCopy put none of it in the app's page (drawableInApp: only the built-in Standard), shadow roots included, and printed the page prints only "use Download PDF or Print on its page"; Standard's copy, shown the same way, is found in its shadow root`,
      untrusted.template === false && printedNote.length === 1 && /use Download PDF or Print on its page/.test(printedNote[0]) && trusted.documents === 1,
      `untrusted ${JSON.stringify(untrusted)}, printed ${JSON.stringify(printedNote)}, Standard ${JSON.stringify(trusted)}`],
  ];
}

// ---- The run ----

function chrome() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', chromium.executablePath()];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Chrome or Chromium found. Set CHROME_PATH.');
  return found;
}

// A browser takes one screenshot at a time, so captures run in up to 4 browsers at once, each
// with a context per mode, and two workers per browser keep each one busy.
const BROWSERS = Math.max(1, Math.min(4, os.availableParallelism()));
const WORKERS = BROWSERS * 2;
const browsers = await Promise.all(Array.from({ length: BROWSERS }, () => chromium.launch({ executablePath: chrome() })));
console.log(`  ${browsers[0].version()}, ${BROWSERS} browsers`);
const contexts = await Promise.all(browsers.map((b) => Promise.all(MODES.map((m) => b.newContext({ deviceScaleFactor: m.scale ?? 1, viewport: m.viewport })))));
/** A worker's tabs: for each mode, the reference page and a page for Standard's. */
async function openTabs(w) {
  return Promise.all(contexts[w % BROWSERS].map(async (context, m) => ({
    reference: await openTab(context, MODES[m], '/reference.html'),
    standard: await openTab(context, MODES[m]),
  })));
}
phase('browser launch');

// The faster screenshot draws exactly what Playwright's does, the same pixels always encode to the
// same bytes (so captures whose bytes differ differ in pixels), and pngTop decodes them exactly.
{
  const tabs = await openTabs(0);
  const off = [];
  for (const { reference: tab } of tabs.filter((t) => !t.reference.mode.pdf)) {
    const { bytes, state } = await captureReference(tab, docs[0].model);
    const again = (await captureReference(tab, docs[0].model)).bytes;
    const theirs = await tab.page.screenshot({ fullPage: true });
    const top = pngTop(bytes, 200), full = PNG.sync.read(bytes);
    const fullTop = Buffer.alloc(top.data.length);
    for (let i = 0, j = 0; i < fullTop.length; i += top.bpp, j += 4) full.data.copy(fullTop, i, j, j + top.bpp);
    if (differingPixels(bytes, theirs) || !again.equals(bytes) || !fullTop.equals(top.data) || !state.name) off.push(tab.mode.id);
  }
  await Promise.all(tabs.flatMap((t) => [t.reference.page.close(), t.standard.page.close()]));
  check('the captures are full-page screenshots pixel for pixel as Playwright takes them, encode the same pixels to the same bytes, and decode exactly', !off.length, off.join(', '));
}
phase('capture check');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'documents-parity-'));
const results = Object.fromEntries(MODES.map((m) => [m.id, []]));
const blank = [];
const stubbyScreen = [];
const nonLetterPdf = [];
const glyphFailed = new Set();
const keepFailed = [];
const colourFailed = [];

/** How the page draws differently from the reference capture, or null. */
async function differs(tab, ref, url) {
  const { bytes, state } = await captureStandard(tab, url);
  if (tab.mode.pdf) {
    if (!pdfIsLetter(bytes)) nonLetterPdf.push(url);
    return samePdf(ref, bytes) ? null : { bytes };
  }
  if (tab.mode.media === 'screen' && tab.mode.viewport.width > 560 && state.paperHeight < 1055.99) {
    stubbyScreen.push(`${url} ${tab.mode.id} (${state.paperHeight}px)`);
  }
  const px = differingPixels(ref, bytes);
  return px ? { bytes, px } : null;
}
/**
 * Whether a control's page draws differently from the reference capture. Different bytes are
 * different pixels (checked above), so a control needs no decoding to show the run would fail.
 */
async function controlDiffers(tab, ref, url) {
  const { bytes } = await captureStandard(tab, url);
  return tab.mode.pdf ? !samePdf(ref, bytes) : !bytes.equals(ref);
}
/** Saves a capture that differs, to look at, and says how much it differs. */
function saved(diff, tab, ref, name, tmp) {
  const file = path.join(DIFFS, `${name}.${tab.mode.id.replace(/\W+/g, '-')}`);
  const ext = tab.mode.pdf ? 'pdf' : 'png';
  fs.writeFileSync(`${file}.reference.${ext}`, ref);
  fs.writeFileSync(`${file}.standard.${ext}`, diff.bytes);
  return tab.mode.pdf ? pdfPixels(ref, diff.bytes, tmp) : `${diff.px} px`;
}

// The app's captures, its printing and the hostile template run beside the others, in two browsers
// of their own: one captures at 1440 px, tries the hostile template, then prints the app's page as
// the browser's own Print does; the other captures at 1024 px and then checks Print / PDF.
const appRun = (async () => {
  const [vite, wide, narrow] = await Promise.all([startApp(), chromium.launch({ executablePath: chrome() }), chromium.launch({ executablePath: chrome() })]);
  const base = vite.resolvedUrls.local[0].replace(/\/$/, '');
  const timed = async (fn) => { const t0 = performance.now(); const r = await fn(); return [r, (performance.now() - t0) / 1000]; };
  // Each shard covers both widths. Run the whole-corpus print and isolation checks once.
  const onShard = (id, fn) => !shard || shard === id ? timed(fn) : [[], 0];
  const [[[at1440, s1440], [checks, sHostile], [menu, sMenu]], [[at1024, s1024], [prints, sPrints]]] = await Promise.all([
    (async () => [await timed(() => appCaptures(wide, base, 1440)), await onShard('1', async () => [...await hostile(wide, base), ...await hostile(wide, base, true)]), await onShard('1', () => menuPrints(wide, base))])(),
    (async () => [await timed(() => appCaptures(narrow, base, 1024)), await onShard('2', () => appPrints(narrow, base))])(),
  ]);
  await Promise.all([wide.close(), narrow.close()]);
  await vite.close();
  return { captures: { 1440: at1440, 1024: at1024 }, prints: [...prints, ...menu], contained: checks, seconds: `captures at 1440 px ${s1440.toFixed(1)} s, the hostile template ${sHostile.toFixed(1)} s, then the browser's own Print ${sMenu.toFixed(1)} s; at 1024 px ${s1024.toFixed(1)} s then Print / PDF ${sPrints.toFixed(1)} s` };
})();

let next = 0;
await Promise.all(Array.from({ length: WORKERS }, async (_, w) => {
  const tmp = fs.mkdtempSync(path.join(tmpRoot, `w${w}-`));
  const tabs = await openTabs(w);
  while (next < docs.length) {
    const doc = docs[next++];
    const main = serve(doc.id, STANDARD, doc.model);
    const glyph = pages.get(main) === renderDocument(doc.model, glyphControl) ? null : serve(`${doc.id}.glyph`, glyphControl, doc.model);
    for (const { reference, standard: tab } of tabs) {
      const { id, pdf, scale } = tab.mode;
      const { bytes: ref, state } = await step(`reference ${id}`, () => captureReference(reference, doc.model));
      if (!(pdf ? pdfDrawsText(ref) : inked(ref, state.name, scale))) blank.push(`${doc.id} ${id}`);
      const diff = await step(`standard ${id}`, () => differs(tab, ref, main));
      if (diff) results[id].push(`${doc.id} (${saved(diff, tab, ref, doc.id, tmp)})`);
      // keep only matters where a page breaks, so its control is the PDF, of a document printed on
      // more than one page.
      if (pdf && pdfPages(ref) > 1 && (await step('control keep', () => controlDiffers(tab, ref, serve(`${doc.id}.keep`, keepControl, doc.model))))) keepFailed.push(doc.id);
      // The controls need one capture to fail, so they use the tablet's, the smallest image (1x). A
      // document the glyph control draws identically needs no capture: its HTML is the passing one's.
      if (id !== 'tablet 768') continue;
      if (glyph && (await step('control glyph', () => controlDiffers(tab, ref, glyph)))) glyphFailed.add(doc.id);
      if (colourDocs.has(doc.id) && await step('control colour', () => controlDiffers(tab, ref, serve(`${doc.id}.colour`, colourControl, doc.model)))) colourFailed.push(doc.id);
    }
  }
}));
phase('captures');
await Promise.all(browsers.map((b) => b.close()));
const { captures: app, prints, contained, seconds } = await appRun;
phase('app (beside the captures)');
console.log(`  the app: ${seconds}, beside the others`);
server.close();
fs.rmSync(tmpRoot, { recursive: true, force: true });

// ---- Results ----

const screenshots = MODES.filter((m) => !m.pdf).length * docs.length;
check(`every reference capture has a document in it: the company name's place in ${screenshots} screenshots is not one colour, and ${docs.length} PDFs draw text`, !blank.length, blank.slice(0, 8).join(', '));
check('every file the pages asked for was served, the reference\'s from scripts/reference/', !notFound.size, [...notFound].join(', '));
for (const [id, differing] of Object.entries(results)) {
  check(id === 'pdf' ? `pdf: ${docs.length - differing.length} of ${docs.length} documents byte-identical, the dates Chrome stamps aside` : `${id}: ${docs.length - differing.length} of ${docs.length} documents at 0 differing pixels`, !differing.length, differing.slice(0, 8).join(', '));
}
check(`full US Letter sheet on screen: all ${docs.length} documents at 1280 px and 768 px are at least 1056 px (11 in) tall`, !stubbyScreen.length, stubbyScreen.slice(0, 8).join(', '));
check(`full US Letter PDF: all ${docs.length} documents print at 612 × 792 pt (8.5 × 11 in)`, !nonLetterPdf.length, nonLetterPdf.slice(0, 8).join(', '));
const expected = docs.filter((d) => hasSubtotal(d.model)).map((d) => d.id);
const unexpected = [...glyphFailed].filter((id) => !expected.includes(id));
const caught = expected.filter((id) => glyphFailed.has(id));
check(`control, "subtotal" → "subtotaI" in the template: exactly the ${expected.length} documents with a subtotal row differ at 768 px (${glyphFailed.size} differ)`, expected.length > 0 && caught.length === expected.length && !unexpected.length,
  [unexpected.length && `also ${unexpected.join(', ')}`, caught.length < expected.length && `missed ${expected.filter((id) => !glyphFailed.has(id)).join(', ')}`].filter(Boolean).join('; '));
const keepBudgets = keepFailed.filter((id) => ['proposal', 'change-order'].includes(docs.find((d) => d.id === id).kind)).length;
check(`control, keep inverted in the template: the PDFs of ${keepBudgets} proposals and change orders and ${keepFailed.length - keepBudgets} other documents differ`, keepBudgets > 0);
check(`control, --bd-muted one unit off in style.css: all ${colourDocs.size} documents tried, one of each kind, differ at 768 px (${colourFailed.length} differ)`, colourFailed.length === colourDocs.size);
for (const [width, { differing, misplaced, inlined, stubby }] of Object.entries(app).reverse()) {
  check(`app ${width}: ${appDocs.length - differing.length} of ${appDocs.length} sample documents with a page at 0 differing pixels inside the paper, in the app's frame`, appDocs.length > 0 && !differing.length, differing.slice(0, 8).join(', '));
  const box = PAPER_BOX[width];
  check(`app ${width}: in all ${appDocs.length} the paper is in the expected column, ${box?.left} px into the page's content column and ${box?.width} px wide (scripts/documents-paper.mjs)`, appDocs.length > 0 && !misplaced.length, misplaced.slice(0, 8).join(', '));
  check(`app ${width}: in all ${appDocs.length} the paper is at least 1056 px (11 in US Letter) tall`, appDocs.length > 0 && !stubby.length, stubby.slice(0, 8).join(', '));
  check(`app ${width}: nothing is written in as data: on screen, in any of the ${appDocs.length} documents' frames`, !inlined.length, inlined.slice(0, 8).join(', '));
}
for (const [what, ok, detail] of prints) check(what, ok, detail);
for (const [what, ok, detail] of contained) check(`hostile template in the frame: ${what}`, ok, detail);
phase('results');
console.log(`  phases: ${phases.join(', ')}`);
console.log(`  worker time: ${Object.entries(steps).map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)} s`).join(', ')}`);
console.log(`  ${((performance.now() - started) / 1000).toFixed(1)} s`);
if (failed) {
  console.log(`\nDiffering captures are saved in ${path.relative(ROOT, DIFFS)} (on GitHub, the run's document-diffs artifact for this shard).`);
  if (results.pdf.length) console.log(pdftoppm ? 'Each differing PDF\'s pixels at 150 dpi are counted above.' : 'pdftoppm is not installed, so differing PDFs\' pixels were not counted: install poppler-utils (e.g. sudo apt-get install poppler-utils) and rerun, or run pdftoppm -r 150 -png on the saved PDFs to see them.');
  console.log(`\n${failed} document parity check(s) failed`);
  process.exit(1);
}

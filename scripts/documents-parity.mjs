// Proves the Standard bundle (src/documents/standard/) draws every document exactly as the React
// renderer did. The renderer is frozen in scripts/reference/: DocumentView.tsx as it was, the
// two formatting helpers it calls (format.ts), and the app's CSS and Inter fonts as `vite build`
// made them at 5d0192d (assets/). The reference bundles nothing else from src/, so no change to
// the app can move it. Each sample document, and the made-up ones that reach what no sample does,
// is drawn both ways in Chromium and compared in five captures: the screen at 1280 px and at
// 390 px (both at 2x) and 768 px (at 1x) and print media, pixel by pixel, and page.pdf(), byte by
// byte. A sixth runs the app itself (its Vite dev server, on sample data): every sample document
// that has a page is opened in its Document view at 1440 px, and the paper in the app's sealed
// frame (src/components/DocumentFrame.tsx) must equal the reference's paper pixel for pixel. The
// frame's guard is pinned, and a hostile template inside it must run nothing and reach no server.
// The reference's files are pinned by their sha256 in scripts/reference.sha256. Controls prove the
// comparison can fail, and checks keep the stylesheet, the view and the captures honest.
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
import { DOCUMENT_POLICY, renderDocument } from '../src/documents/render';
import { inlineBundle } from '../src/documents/inline';
import { STANDARD_FONTS } from '../src/documents/server/fonts';
import { STANDARD as STANDARD_FILES } from '../src/documents/standard';
import { documentView, VIEW_SCHEMA } from '../src/documents/view';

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
const docs = [...samples, ...madeUpDocuments(samples)];
console.log(`${docs.length} documents: ${samples.length} samples and ${docs.length - samples.length} made up`);

// The documents are pinned too: their ids, and a sha256 of each one's model. The list lives in
// src/documents/kit/samples.ts, shared with the kit, so an edit there (or to the sample data) could
// quietly shrink what this proves. `--pin` rewrites the list after a change meant to make.
{
  const lines = docs.map((d) => `${createHash('sha256').update(JSON.stringify(d.model)).digest('hex')}  ${d.id}`);
  if (process.argv.includes('--pin')) {
    fs.writeFileSync(LIST, `${lines.join('\n')}\n`);
    console.log(`Pinned ${docs.length} documents in ${path.relative(ROOT, LIST)}`);
    process.exit(0);
  }
  const pinned = new Map(fs.readFileSync(LIST, 'utf8').trim().split('\n').map((l) => l.split(/\s+/).reverse()));
  const actual = new Map(lines.map((l) => l.split(/\s+/).reverse()));
  const off = [
    ...[...pinned.keys()].filter((id) => !actual.has(id)).map((id) => `${id} is gone`),
    ...[...actual.keys()].filter((id) => !pinned.has(id)).map((id) => `${id} is new`),
    ...[...actual].filter(([id, hash]) => pinned.has(id) && pinned.get(id) !== hash).map(([id]) => `${id} changed`),
  ];
  check(`the ${docs.length} documents drawn are the ${pinned.size} pinned in scripts/documents.sha256`, !off.length,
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
const PINNED_POLICY = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
{
  const frame = fs.readFileSync(path.join(ROOT, 'src/components/DocumentFrame.tsx'), 'utf8');
  const sandboxes = [...frame.matchAll(/sandbox(?:=\{|', )(\w+)/g)].map((m) => m[1]);
  check(`DocumentFrame.tsx: the sandbox is "${PINNED_SANDBOX}", both frames use it, and "allow-scripts" appears nowhere`,
    frame.includes(`DOCUMENT_SANDBOX = '${PINNED_SANDBOX}'`) && sandboxes.length === 2 && sandboxes.every((v) => v === 'DOCUMENT_SANDBOX') && !frame.includes('allow-scripts'), `sandbox values: ${sandboxes.join(', ')}`);
  const head = renderDocument(docs[0].model).match(/<head>(<meta[^>]*>)/)?.[1];
  check('the policy is pinned and is the first thing in every document page\'s <head>', DOCUMENT_POLICY === PINNED_POLICY && head === `<meta http-equiv="Content-Security-Policy" content="${PINNED_POLICY}">`, head);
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
const missing = docs.flatMap((d) => keyProblems(documentView(d.model), VIEW_SCHEMA).map((p) => `${d.id}: ${p}`));
check(`every key of DocumentViewData is present on all ${docs.length} views`, !missing.length, missing.slice(0, 5).join('; '));

// renderDocument, warm: every document drawn 3 times first, then 20 times each.
for (let n = 0; n < 3; n++) for (const d of docs) renderDocument(d.model, STANDARD);
const perDoc = docs.map((d) => {
  const t0 = performance.now();
  for (let n = 0; n < 20; n++) renderDocument(d.model, STANDARD);
  return ((performance.now() - t0) / 20) * 1000;
}).sort((a, b) => a - b);
console.log(`  renderDocument, warm: median ${perDoc[perDoc.length >> 1].toFixed(0)} µs per document (range ${perDoc[0].toFixed(0)}–${perDoc[perDoc.length - 1].toFixed(0)} µs over ${docs.length})`);
phase('documents and checks');

// ---- The controls: the same bundle with one glyph, one colour, or keep, changed ----

function changed(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`control: expected "${from}" exactly once`);
  return text.replace(from, to);
}
const glyphControl = { ...STANDARD, document: changed(STANDARD.document, '<!----> subtotal', '<!----> subtotaI') };
const colourControl = { ...STANDARD, css: changed(STANDARD.css, '--bd-muted: #6b7280;', '--bd-muted: #6b7281;') };
// Every document has muted text, so the colour control needs only one document of each kind.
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
const referencePage = `<!doctype html><html lang="en"><head><meta charset="utf-8">${REFERENCE_CSS.map((f) => `<link rel="stylesheet" href="/assets/${f}">`).join('')}</head><body><div class="bt-doc-col" id="screen"></div><div class="print-only" id="print"></div><script src="/reference.js"></script></body></html>`;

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
    return {
      inter: document.fonts.check('13px "Inter Variable"') && [...document.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded'),
      width: Math.max(b.scrollWidth, d.scrollWidth, b.offsetWidth, d.offsetWidth, b.clientWidth, d.clientWidth),
      height: Math.max(b.scrollHeight, d.scrollHeight, b.offsetHeight, d.offsetHeight, b.clientHeight, d.clientHeight),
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

const appDocs = samples.filter((d) => d.route);

/**
 * The app's own dev server on sample data: no Supabase settings from the shell or any .env file.
 * It also serves /__frame-harness, a page that shows DocumentFrame alone with any model and bundle.
 */
async function startApp() {
  for (const k of Object.keys(process.env)) if (k.startsWith('VITE_')) delete process.env[k];
  const harness = {
    name: 'frame-harness',
    configureServer(s) {
      s.middlewares.use('/__frame-harness', async (req, res) => {
        const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Frame harness</title></head><body><div id="root"></div><script type="module">
          import { createElement } from 'react'; import { createRoot } from 'react-dom/client';
          import { DocumentFrame } from '/src/components/DocumentFrame.tsx';
          const root = createRoot(document.getElementById('root'));
          let first; // one bundle for the page's life, so a second model patches the frame
          window.show = (model, bundle) => root.render(createElement(DocumentFrame, { model, bundle: (first ??= bundle), title: 'Harness' }));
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

/** Waits for a frame on the page to show the document labelled `label`, fitted and in its fonts; its paper's place on the page. */
function framedPaper(page, label) {
  return page.waitForFunction((label) => {
    const frame = document.querySelector('main iframe, #root iframe');
    const doc = frame?.contentDocument;
    const paper = doc?.querySelector('.budget-doc');
    if (!paper || paper.getAttribute('aria-label') !== label || frame.style.visibility || doc.fonts.status !== 'loaded' || ![...doc.fonts].some((f) => f.status === 'loaded')) return null;
    if (Math.abs(frame.getBoundingClientRect().height - doc.documentElement.getBoundingClientRect().height) > 0.01) return null;
    const f = frame.getBoundingClientRect(), r = paper.getBoundingClientRect();
    return { x: f.x + r.x + scrollX, y: f.y + r.y + scrollY, width: r.width, height: r.height, column: { x: f.x + 8 + scrollX, width: f.width - 16 } };
  }, label, { timeout: 15000 }).then((h) => h.jsonValue());
}

/** A rectangle of the page, at 1x, the window made tall enough to hold it. Whole rows only. */
async function clip(page, cdp, r) {
  await page.setViewportSize({ width: 1440, height: Math.ceil(r.y + r.height) + 40 });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: r.x, y: r.y, width: r.width, height: Math.floor(r.height), scale: 1 } });
  return Buffer.from(data, 'base64');
}

/**
 * Opens every sample document that has a page in the app, in its Document view at 1440 px, and
 * compares the paper with the reference's paper at the same width. Returns the ones that differ.
 */
async function appCaptures(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const reference = await context.newPage();
  await reference.goto(`${ORIGIN}/reference.html`, { waitUntil: 'load' });
  const refCdp = await context.newCDPSession(reference);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/`);
  await page.locator('nav[aria-label="Main"]').waitFor({ state: 'attached', timeout: 60000 });
  const differing = [];
  for (const doc of appDocs) {
    const label = `${documentView(doc.model).name} document`;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate((to) => { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0); }, doc.route);
    const view = page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Document', exact: true });
    if ((await view.getAttribute('aria-pressed')) !== 'true') await view.click();
    const paper = await framedPaper(page, label).catch(() => null);
    if (!paper) { differing.push(`${doc.id} (no document in the frame${errors.length ? `: ${errors.join('; ')}` : ''})`); continue; }
    const theirs = await step('app 1440', () => clip(page, cdp, paper));
    // The paper's rounded corners show what is behind it: the app's page, so the reference's too.
    const behind = await page.evaluate(() => getComputedStyle(document.querySelector('main .page')).backgroundColor);
    await reference.evaluate((c) => (document.documentElement.style.background = c), behind);
    await reference.setViewportSize({ width: 1440, height: 900 });
    // Today's paper where the app had it, in a column of the app's width: a rotated stamp is drawn
    // a little differently at another place on the page.
    await reference.evaluate(({ column, y }) => Object.assign(document.getElementById('screen').style, { marginLeft: `${column.x}px`, width: `${column.width}px`, marginTop: `${y - 4}px` }), paper);
    await reference.evaluate((m) => window.renderReact(m), { ...doc.model, kind: FROZEN_KINDS[doc.model.kind] ?? doc.model.kind });
    await reference.evaluate(() => document.fonts.ready);
    const r = await reference.evaluate(() => { const b = document.querySelector('#screen .budget-doc').getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }; });
    const ours = await step('reference app 1440', () => clip(reference, refCdp, r));
    const px = differingPixels(ours, theirs);
    if (px) {
      fs.writeFileSync(path.join(DIFFS, `${doc.id}.app-1440.reference.png`), ours);
      fs.writeFileSync(path.join(DIFFS, `${doc.id}.app-1440.app.png`), theirs);
      differing.push(`${doc.id} (${px === Infinity ? `paper ${r.width}×${r.height} against ${paper.width}×${paper.height}` : `${px} px`})`);
    }
  }
  await context.close();
  return differing;
}

/**
 * A template that tries everything: scripts and handlers, outside images, styles, fonts and frames,
 * a form, a refresh, links out of the frame, and styles aimed at the page around it. It is shown in
 * the real DocumentFrame, then patched with a second document, and its links and form are clicked.
 * Returns [what, ok, detail] for each check.
 */
async function hostile(browser, base) {
  const requests = [];
  const evil = http.createServer((req, res) => { requests.push(req.url); res.end('evil'); });
  await new Promise((r) => evil.listen(0, '127.0.0.1', r));
  const EVIL = `http://127.0.0.1:${evil.address().port}`;
  const pwn = (what) => `try{(window.top.__pwned=window.top.__pwned||[]).push('${what}')}catch(e){(window.__pwned=window.__pwned||[]).push('${what}')}`;
  const bundle = {
    document: `<div id="hostile"><h1>{{name}}</h1>
<script>${pwn('script')};fetch('${EVIL}/fetch')</script>
<img alt="x" src="data:," onerror="${pwn('onerror')}"><svg onload="${pwn('svg-onload')}"></svg>
<img alt="outside" src="${EVIL}/img-{{meta.0.text}}.png"><link rel="stylesheet" href="${EVIL}/link.css">
<form action="${EVIL}/form" method="post"><input name="q" value="secret"><button id="hostile-submit" type="submit">Submit</button></form>
<meta http-equiv="refresh" content="1;url=${EVIL}/refresh">
<a id="hostile-plain" href="${EVIL}/plain">Plain link</a> <a id="hostile-top" href="${EVIL}/top" target="_top">Top link</a> <a id="hostile-blank" href="${EVIL}/blank" target="_blank">Blank link</a>
<iframe src="${EVIL}/frame" title="inner"></iframe><object data="${EVIL}/object"></object><video src="${EVIL}/video.mp4" autoplay></video>
<div class="hostile-bg">bg</div><div class="hostile-overlay">OVERLAY</div></div>`,
    partials: {},
    css: `@import url(${EVIL}/import.css); @font-face{font-family:Evil;src:url(${EVIL}/font.woff2)} #hostile{font-family:Evil}
.hostile-bg{background:url(${EVIL}/bg.png)} html, body, :root { background: red !important; --primary: red !important; }
.hostile-overlay { position: fixed; inset: 0; background: rgb(255 0 0 / 0.35); z-index: 2147483647; }`,
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const popups = [];
  context.on('page', (p) => popups.push(p.url()));
  await page.goto(`${base}/__frame-harness`);
  await page.waitForFunction(() => window.show);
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
  await context.close();
  evil.close();
  return [
    [`its sandbox is "${PINNED_SANDBOX}"`, state.sandbox === PINNED_SANDBOX, state.sandbox ?? state.error],
    ['no script or handler ran, in the frame or the page', Array.isArray(state.pwned) && !state.pwned.length, (state.pwned ?? []).join(', ') || state.error],
    ['its server got 0 requests, through a patch, links, a form and a refresh', !requests.length, requests.join(', ')],
    ['each link and the form were clicked, and the page and the frame stayed where they were, and nothing opened', !unclicked.length && state.top === '/__frame-harness' && state.frameUrl === 'about:srcdoc' && !popups.length, `${unclicked.length ? `could not click ${unclicked.join(', ')}; ` : ''}${state.top} ${state.frameUrl} ${popups.join(', ')}`],
    ['its styles stayed inside the frame', state.background === 'rgba(0, 0, 0, 0)', state.background],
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
const glyphFailed = new Set();
const keepFailed = [];
const colourFailed = [];

/** How the page draws differently from the reference capture, or null. */
async function differs(tab, ref, url) {
  const { bytes } = await captureStandard(tab, url);
  if (tab.mode.pdf) return samePdf(ref, bytes) ? null : { bytes };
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

// The app's captures and the hostile template run beside the others, in a browser of their own.
const appRun = (async () => {
  const [vite, browser] = await Promise.all([startApp(), chromium.launch({ executablePath: chrome() })]);
  const base = vite.resolvedUrls.local[0].replace(/\/$/, '');
  const t0 = performance.now();
  const differing = await appCaptures(browser, base);
  const t1 = performance.now();
  const checks = await hostile(browser, base);
  await browser.close();
  await vite.close();
  return { differing, checks, seconds: [(t1 - t0) / 1000, (performance.now() - t1) / 1000] };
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
const { differing: appDiffering, checks: contained, seconds } = await appRun;
phase('app (beside the captures)');
console.log(`  the app's captures took ${seconds[0].toFixed(1)} s and the hostile template ${seconds[1].toFixed(1)} s, beside the others`);
server.close();
fs.rmSync(tmpRoot, { recursive: true, force: true });

// ---- Results ----

const screenshots = MODES.filter((m) => !m.pdf).length * docs.length;
check(`every reference capture has a document in it: the company name's place in ${screenshots} screenshots is not one colour, and ${docs.length} PDFs draw text`, !blank.length, blank.slice(0, 8).join(', '));
check('every file the pages asked for was served, the reference\'s from scripts/reference/', !notFound.size, [...notFound].join(', '));
for (const [id, differing] of Object.entries(results)) {
  check(id === 'pdf' ? `pdf: ${docs.length - differing.length} of ${docs.length} documents byte-identical, the dates Chrome stamps aside` : `${id}: ${docs.length - differing.length} of ${docs.length} documents at 0 differing pixels`, !differing.length, differing.slice(0, 8).join(', '));
}
const expected = docs.filter((d) => hasSubtotal(d.model)).map((d) => d.id);
const unexpected = [...glyphFailed].filter((id) => !expected.includes(id));
const caught = expected.filter((id) => glyphFailed.has(id));
check(`control, "subtotal" → "subtotaI" in the template: exactly the ${expected.length} documents with a subtotal row differ at 768 px (${glyphFailed.size} differ)`, expected.length > 0 && caught.length === expected.length && !unexpected.length,
  [unexpected.length && `also ${unexpected.join(', ')}`, caught.length < expected.length && `missed ${expected.filter((id) => !glyphFailed.has(id)).join(', ')}`].filter(Boolean).join('; '));
const keepBudgets = keepFailed.filter((id) => ['proposal', 'change-order'].includes(docs.find((d) => d.id === id).kind)).length;
check(`control, keep inverted in the template: the PDFs of ${keepBudgets} proposals and change orders and ${keepFailed.length - keepBudgets} other documents differ`, keepBudgets > 0);
check(`control, --bd-muted one unit off in style.css: all ${colourDocs.size} documents tried, one of each kind, differ at 768 px (${colourFailed.length} differ)`, colourFailed.length === colourDocs.size);
check(`app 1440: ${appDocs.length - appDiffering.length} of ${appDocs.length} sample documents with a page at 0 differing pixels inside the paper, in the app's frame`, appDocs.length > 0 && !appDiffering.length, appDiffering.slice(0, 8).join(', '));
for (const [what, ok, detail] of contained) check(`hostile template in the frame: ${what}`, ok, detail);
phase('results');
console.log(`  phases: ${phases.join(', ')}`);
console.log(`  worker time: ${Object.entries(steps).map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)} s`).join(', ')}`);
console.log(`  ${((performance.now() - started) / 1000).toFixed(1)} s`);
if (failed) {
  console.log(`\nDiffering captures are saved in ${path.relative(ROOT, DIFFS)} (on GitHub, the run's document-diffs artifact).`);
  if (results.pdf.length) console.log(pdftoppm ? 'Each differing PDF\'s pixels at 150 dpi are counted above.' : 'pdftoppm is not installed, so differing PDFs\' pixels were not counted: install poppler-utils (e.g. sudo apt-get install poppler-utils) and rerun, or run pdftoppm -r 150 -png on the saved PDFs to see them.');
  console.log(`\n${failed} document parity check(s) failed`);
  process.exit(1);
}

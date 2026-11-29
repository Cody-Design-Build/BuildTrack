// Proves the Standard bundle (src/documents/standard/) draws every document exactly as the React
// renderer did. The renderer is frozen in scripts/reference/: DocumentView.tsx as it was, the
// two formatting helpers it calls (format.ts), and the app's CSS and Inter fonts as `vite build`
// made them at 5d0192d (assets/). The reference bundles nothing else from src/, so no change to
// the app can move it. Each sample document, and the made-up ones that reach what no sample does,
// is drawn both ways in Chromium and compared in five captures: the screen at 1280 px and at
// 390 px (both at 2x) and 768 px (at 1x) and print media, pixel by pixel, and page.pdf(), byte by
// byte. The reference's files are pinned by their sha256 in scripts/reference.sha256. Controls
// prove the comparison can fail, and checks keep the generated stylesheet, the view and the
// captures honest.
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
import { billDocument } from '../src/core/documents/bill';
import { invoiceDocument } from '../src/core/documents/invoice';
import { budgetDocument } from '../src/core/documents/budget';
import { bidPackageDocument } from '../src/plugins/bids/document';
import { renderDocument } from '../src/documents/render';
import { STANDARD } from '../src/documents/standard';
import { documentView, VIEW_SCHEMA } from '../src/documents/view';
import { STANDARD_CSS, standardCss } from './make-standard-css.mjs';

const ROOT = process.cwd();
const REFERENCE = path.join(ROOT, 'scripts/reference');
/** The sha256 of every file in the reference, as `sha256sum` writes them (so `sha256sum -c` checks it too). */
const PINS = path.join(ROOT, 'scripts/reference.sha256');
/** The app's stylesheets as built, in the order its index.html linked them. */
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

// ---- The documents: every sample one, and the made-up ones ----

function sampleDocuments() {
  const db = seed();
  const docs = [];
  for (const b of db.bills) docs.push({ id: `bill-${b.id}`, model: billDocument(db, b) });
  for (const i of db.invoices) docs.push({ id: `invoice-${i.id}`, model: invoiceDocument(db, i) });
  const displays = [undefined, { detail: 'lines', quantities: false }, { detail: 'groups', quantities: true }, { detail: 'total', quantities: true }];
  for (const b of db.budgets) {
    displays.forEach((d) => docs.push({ id: `budget-${b.id}-${d ? d.detail + (d.quantities ? '' : '-noqty') : 'own'}`, model: budgetDocument(db, d ? { ...b, display: d } : b) }));
  }
  for (const p of db.bidPackages) docs.push({ id: `bids-${p.id}`, model: bidPackageDocument(db, p) });
  return docs;
}

/**
 * Documents that reach what no sample does: an approval, files, an empty body or none, missing
 * notes, a closing with no words, awkward text, totals spanning one column or none, a blank quantity,
 * rows that cross printed pages, negative totals, and a bill with nothing filled in. Not made up:
 * states no builder makes (no meta rows or parties, an empty scope group or group row, an empty
 * stamp, no signatures, a subtotal with a blank figure, a payment with no method).
 */
function madeUpDocuments(docs) {
  const pick = (kinds, pred = () => true) => structuredClone(docs.find((d) => kinds.split(' ').includes(d.model.kind) && pred(d.model)).model);
  const approved = pick('proposal change-order', (m) => m.signatures);
  approved.approval = { by: 'Maya Harper', date: '2026-10-03' };
  approved.signatures = [{ caption: 'Customer signature', name: 'Maya Harper', date: '2026-10-03' }, { caption: 'Date', name: '' }];
  const files = pick('bill');
  files.files = ['plans.pdf', 'insurance <cert> & "W-9".pdf'];
  files.totals = files.totals.map((t) => (t.payment ? { ...t, payment: { ...t.payment, reference: undefined } } : t));
  const empty = pick('invoice');
  empty.body = { kind: 'empty', text: 'Nothing billed yet.' };
  empty.notes = { missing: 'No notes on this invoice.' };
  empty.totals = [];
  empty.stamp = undefined;
  const awkward = pick('bill', (m) => m.body?.kind === 'table');
  awkward.company = { name: 'Kim & Lee "Builders" <b>Co</b>', license: '' };
  awkward.title = 'Title with {{ customer.name }} and {% raw %} and <script>alert(1)</script>';
  awkward.notes = 'Line one\n  indented line two\n\nLine four with a verylongwordthatdoesnotbreakanywhereatallinthisnotefield';
  awkward.parties[0].note = ['Part one, ', '', 'part three'];
  const table = awkward.body;
  table.sections[0].push({ kind: 'line', cells: [null, ...table.columns.slice(1).map((c) => (c.type === 'money' ? -12.5 : c.type === 'text' || c.type === 'note' ? '' : '3'))], sub: '' });
  table.sections[0].push({ kind: 'line', cells: ['', ...table.columns.slice(1).map((c) => (c.type === 'money' ? 0 : c.type === 'text' || c.type === 'note' ? null : ''))] });
  table.sections[0].push({ kind: 'heading', text: 'A heading', title: 'with a title' });
  table.sections[0].push({ kind: 'total', label: 'Grand <total>', cells: [1234567.891] });
  const scope = pick('proposal change-order', (m) => m.body?.kind === 'scope');
  scope.body.groups[0].items.push({ name: 'Blank quantity', quantity: '' }, { name: 'With description', description: 'Two\nlines' });
  const percent = pick('invoice', (m) => m.body?.kind === 'table');
  for (const r of percent.body.sections.flat()) if (r.kind === 'line') r.cells = r.cells.map((v, i) => (percent.body.columns[i].type === 'percent' ? 33.333 + i : v));
  const noBody = pick('bill');
  delete noBody.body;
  noBody.closing = [];
  // A table with a quantity column: a line whose quantity is null, then a subtotal and a total
  // whose figures fill every column but the first (a span of 1), and every column (no span).
  const spans = pick('proposal change-order', (m) => m.body?.kind === 'table' && m.body.columns.some((c) => c.type === 'quantity'));
  const columns = spans.body.columns;
  const q = columns.findIndex((c) => c.type === 'quantity');
  const line = spans.body.sections.flat().find((r) => r.kind === 'line');
  spans.body.sections[0].push({ ...line, cells: line.cells.map((v, i) => (i === q ? null : v)) });
  const figure = (c) => ({ money: 1250.5, percent: 12.5, quantity: '4 ea', blank: null }[c.type] ?? 'Text');
  spans.body.sections.push([
    { kind: 'subtotal', of: 'One column short', cells: columns.slice(1).map(figure) },
    { kind: 'subtotal', of: 'Every column', cells: columns.map(figure) },
    { kind: 'total', label: 'One column short', cells: columns.slice(1).map(figure) },
    { kind: 'total', label: 'Every column', cells: columns.map(figure) },
  ]);
  spans.closing = '';
  // A bill long enough to print on several pages, whose descriptions wrap to between two and eight
  // lines (Chromium splits a row only at four lines or more), so its page breaks fall inside rows
  // of the table: whether a row is kept whole shows here.
  const long = pick('bill', (m) => m.body?.kind === 'table');
  const words = 'Remove and dispose of existing finishes, frame and sheathe the new openings, set and shim windows, flash the sills and heads, insulate, hang and finish drywall to level four'.split(' ');
  long.body.sections = [Array.from({ length: 24 }, (_, i) => ({
    kind: 'line',
    cells: [`${i + 1}. ${Array.from({ length: 12 + ((i * 17) % 70) }, (_, w) => words[(i + w) % words.length]).join(' ')}`, `0${(i % 9) + 1}-100 Rough carpentry`, 250 + ((i * 137) % 4000)],
  }))];
  // A change order that takes work out: its lines, subtotals and total are negative.
  const deduct = pick('change-order', (m) => m.body?.kind === 'table');
  const negate = (cells) => cells.map((v) => (typeof v === 'number' ? -Math.abs(v) - 0.25 : v));
  for (const r of deduct.body.sections.flat()) if (r.cells) r.cells = negate(r.cells);
  const before = deduct.totals[0].amount;
  deduct.totals = [{ label: 'Previously approved', amount: before }, { label: 'This change order', amount: -1840.5 }, { label: 'New approved total', amount: before - 1840.5, grand: true }];
  // A bill saved by an older version or left half filled in: no lines, no title or notes, no
  // licence, no due date, a vendor with no trade written.
  const sparse = pick('bill', (m) => m.body?.kind === 'table');
  sparse.body.sections = [[]];
  delete sparse.title;
  delete sparse.notes;
  delete sparse.company.license;
  sparse.meta = sparse.meta.map((r) => (r.label === 'Due' ? { label: 'Due', date: '' } : r));
  sparse.parties[0].note = '';
  sparse.totals = [{ label: 'Bill total', amount: 0 }, { label: 'Balance owed', amount: 0, grand: true }];
  sparse.closing = '$0.00 due .';
  return [
    { id: 'made-up-approved', model: approved },
    { id: 'made-up-files', model: files },
    { id: 'made-up-empty', model: empty },
    { id: 'made-up-awkward', model: awkward },
    { id: 'made-up-scope', model: scope },
    { id: 'made-up-percent', model: percent },
    { id: 'made-up-no-body', model: noBody },
    { id: 'made-up-spans', model: spans },
    { id: 'made-up-long', model: long },
    { id: 'made-up-deduct', model: deduct },
    { id: 'made-up-sparse', model: sparse },
  ];
}

const samples = sampleDocuments();
const docs = [...samples, ...madeUpDocuments(samples)];
console.log(`${docs.length} documents: ${samples.length} samples and ${docs.length - samples.length} made up`);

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

check('style.css equals a fresh run of scripts/make-standard-css.mjs', standardCss(ROOT) === fs.readFileSync(STANDARD_CSS, 'utf8') && STANDARD.css === standardCss(ROOT), 'run node scripts/make-standard-css.mjs');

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
for (let n = 0; n < 3; n++) for (const d of docs) renderDocument(d.model);
const perDoc = docs.map((d) => {
  const t0 = performance.now();
  for (let n = 0; n < 20; n++) renderDocument(d.model);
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
const FONTS = path.join(ROOT, 'node_modules/@fontsource-variable/inter/files');
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.html': 'text/html' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const send = (body, file) => res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  if (url === '/reference.html') return send(referencePage, url);
  if (pages.has(url)) return send(pages.get(url), url);
  const file = url === '/reference.js' ? path.join(CACHE, 'reference.js') : url.startsWith('/assets/') ? path.join(REFERENCE, 'assets', path.basename(url)) : url.startsWith('/standard/fonts/') ? path.join(FONTS, path.basename(url)) : null;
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
const keepBudgets = keepFailed.filter((id) => id.startsWith('budget-')).length;
check(`control, keep inverted in the template: the PDFs of ${keepBudgets} budgets and ${keepFailed.length - keepBudgets} other documents differ`, keepBudgets > 0);
check(`control, --bd-muted one unit off in style.css: all ${colourDocs.size} documents tried, one of each kind, differ at 768 px (${colourFailed.length} differ)`, colourFailed.length === colourDocs.size);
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

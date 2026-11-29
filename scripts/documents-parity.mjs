// Proves the Standard bundle (src/documents/standard/) draws every document exactly as the React
// renderer did, frozen in scripts/reference/DocumentView.tsx. Each sample document, and six made
// up to reach the parts no sample does, is drawn both ways in Chromium and compared pixel by pixel
// in four captures: the screen at 1280 px and at 390 px (both at 2x), print media, and page.pdf()
// rasterized at 150 dpi. Two controls prove the comparison can fail, and two checks keep the
// generated stylesheet and the view complete.
//
// Run with `npm run test:documents` (bundled by scripts/agent-test.mjs). It needs a Chrome or
// Chromium (CHROME_PATH, else the usual places) and, when PDFs differ, pdftoppm (poppler).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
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
const CACHE = path.join(ROOT, 'node_modules/.cache/documents-parity');
const DIFFS = path.join(CACHE, 'diffs');
const started = performance.now();
let failed = 0;
// Where the time goes: wall time per phase, and the time workers spent in each kind of step
// (summed over the parallel workers, so it can exceed the wall time).
const phases = [];
let phaseStart = started;
function phase(name) { const now = performance.now(); phases.push(`${name} ${((now - phaseStart) / 1000).toFixed(1)} s`); phaseStart = now; }
const steps = {};
async function step(name, fn) { const t0 = performance.now(); try { return await fn(); } finally { steps[name] = (steps[name] ?? 0) + performance.now() - t0; } }
function check(what, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
}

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

/** Documents that reach what no sample does: an approval, files, an empty body, missing notes, awkward text. */
function madeUpDocuments(docs) {
  const pick = (kind, pred = () => true) => structuredClone(docs.find((d) => d.model.kind === kind && pred(d.model)).model);
  const approved = pick('budget', (m) => m.signatures);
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
  const scope = pick('budget', (m) => m.body?.kind === 'scope');
  scope.body.groups[0].items.push({ name: 'Blank quantity', quantity: '' }, { name: 'With description', description: 'Two\nlines' });
  const percent = pick('invoice', (m) => m.body?.kind === 'table');
  for (const r of percent.body.sections.flat()) if (r.kind === 'line') r.cells = r.cells.map((v, i) => (percent.body.columns[i].type === 'percent' ? 33.333 + i : v));
  return [
    { id: 'made-up-approved', model: approved },
    { id: 'made-up-files', model: files },
    { id: 'made-up-empty', model: empty },
    { id: 'made-up-awkward', model: awkward },
    { id: 'made-up-scope', model: scope },
    { id: 'made-up-percent', model: percent },
  ];
}

const samples = sampleDocuments();
const docs = [...samples, ...madeUpDocuments(samples)];
console.log(`${docs.length} documents: ${samples.length} samples and ${docs.length - samples.length} made up`);

// ---- Checks that need no browser ----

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

// ---- The two controls: the same bundle with one glyph, or one colour, changed ----

function changed(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`control: expected "${from}" exactly once`);
  return text.replace(from, to);
}
const glyphControl = { ...STANDARD, document: changed(STANDARD.document, '<!----> subtotal', '<!----> subtotaI') };
const colourControl = { ...STANDARD, css: changed(STANDARD.css, '--bd-muted: #6b7280;', '--bd-muted: #6b7281;') };
// keep wrong: the totals and closing kept on one page where they should not be, and the reverse.
if (STANDARD.document.split('{{#keep}}').length !== 3) throw new Error('control: expected {{#keep}} twice');
const keepControl = { ...STANDARD, document: STANDARD.document.replaceAll('{{#keep}}', '{{^keep}}') };
const hasSubtotal = (m) => m.body?.kind === 'table' && m.body.sections.flat().some((r) => r.kind === 'subtotal');

// ---- The reference: the frozen React renderer with the app's own CSS ----

// The frozen copy imports from src/components/'s point of view, so resolve its imports from there.
const fromComponents = {
  name: 'reference-imports',
  setup(b) {
    b.onResolve({ filter: /^\.\.?\// }, (a) =>
      a.importer.endsWith(path.join('scripts', 'reference', 'DocumentView.tsx')) ? b.resolve(a.path, { kind: a.kind, resolveDir: path.join(ROOT, 'src/components') }) : undefined,
    );
  },
};
fs.rmSync(CACHE, { recursive: true, force: true });
fs.mkdirSync(DIFFS, { recursive: true });
await esbuild({
  stdin: {
    contents: `import { createElement } from 'react'; import { flushSync } from 'react-dom'; import { createRoot } from 'react-dom/client';
      import { DocumentView } from './scripts/reference/DocumentView';
      window.renderReact = (doc, el) => flushSync(() => createRoot(el).render(createElement(DocumentView, { doc })));`,
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile: path.join(CACHE, 'reference.js'),
  bundle: true, format: 'iife', minify: true, jsx: 'automatic', logLevel: 'warning', plugins: [fromComponents],
  define: { 'process.env.NODE_ENV': '"production"' },
});
phase('reference bundle');
// The app's CSS exactly as it ships: a fresh build of the app, so it can't be stale.
const APP = path.join(CACHE, 'app');
await viteBuild({ root: ROOT, logLevel: 'error', build: { outDir: APP, emptyOutDir: true } });
const appCss = [...fs.readFileSync(path.join(APP, 'index.html'), 'utf8').matchAll(/<link rel="stylesheet"[^>]*href="(\/assets\/[^"]+\.css)"/g)].map((m) => m[1]);
if (!appCss.length) throw new Error('no stylesheet in the app build');
phase('app build');
const referencePage = `<!doctype html><html lang="en"><head><meta charset="utf-8">${appCss.map((h) => `<link rel="stylesheet" href="${h}">`).join('')}</head><body><div class="bt-doc-col" id="screen"></div><div class="print-only" id="print"></div><script src="/reference.js"></script></body></html>`;

// ---- One server for both: the reference page, the app's assets, and the bundle's pages and fonts ----

const pages = new Map(); // "/standard/<name>.html" -> HTML
const FONTS = path.join(ROOT, 'node_modules/@fontsource-variable/inter/files');
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.woff': 'font/woff', '.html': 'text/html' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const send = (body, file) => res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  if (url === '/reference.html') return send(referencePage, url);
  if (pages.has(url)) return send(pages.get(url), url);
  const file = url === '/reference.js' ? path.join(CACHE, 'reference.js') : url.startsWith('/assets/') ? path.join(APP, url) : url.startsWith('/standard/fonts/') ? path.join(FONTS, path.basename(url)) : null;
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  send(fs.readFileSync(file), file);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
function serve(name, bundle, model) {
  const url = `/standard/${name}.html`;
  pages.set(url, renderDocument(model, bundle));
  return url;
}

// ---- Captures and comparing them ----

const MODES = [
  { id: 'screen 1280', viewport: { width: 1280, height: 900 }, scale: 2 },
  { id: 'phone 390', viewport: { width: 390, height: 800 }, scale: 2 },
  { id: 'print media', viewport: { width: 816, height: 1056 }, scale: 2, media: 'print' },
  { id: 'pdf 150 dpi', pdf: true },
];

function differingPixels(a, b) {
  if (a.equals(b)) return 0;
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) return Infinity;
  let n = 0;
  for (let i = 0; i < A.data.length; i += 4) if (A.data.readUInt32LE(i) !== B.data.readUInt32LE(i)) n++;
  return n;
}
/** The same PDF bytes, dates aside, rasterize to the same pixels; otherwise rasterize both. */
const withoutDates = (b) => b.toString('latin1').replace(/\/(CreationDate|ModDate) \([^)]*\)/g, '');
function differingPdfPixels(a, b, tmp) {
  if (withoutDates(a) === withoutDates(b)) return 0;
  const raster = (pdf, tag) => {
    for (const f of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, f));
    fs.writeFileSync(path.join(tmp, `${tag}.pdf`), pdf);
    execFileSync('pdftoppm', ['-r', '150', '-png', path.join(tmp, `${tag}.pdf`), path.join(tmp, tag)], { stdio: 'ignore' });
    return fs.readdirSync(tmp).filter((f) => f.endsWith('.png')).sort().map((f) => fs.readFileSync(path.join(tmp, f)));
  };
  const t0 = performance.now();
  const pa = raster(a, 'a'), pb = raster(b, 'b');
  steps.pdftoppm = (steps.pdftoppm ?? 0) + performance.now() - t0;
  return pa.length !== pb.length ? Infinity : pa.reduce((s, p, i) => s + differingPixels(p, pb[i]), 0);
}

async function capture(page, mode, url, model) {
  await page.goto(ORIGIN + url, { waitUntil: 'load' });
  // The same <title> as renderDocument's page, since a PDF carries it.
  if (model) await page.evaluate((m) => { document.title = m.name; window.renderReact(m, document.getElementById('screen')); window.renderReact(m, document.getElementById('print')); }, model);
  const inter = await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('13px "Inter Variable"') && [...document.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded'); });
  if (!inter) throw new Error(`Inter Variable did not load on ${url}`);
  if (mode.pdf) { await page.emulateMedia({ media: 'print' }); return page.pdf({ preferCSSPageSize: true, printBackground: true }); }
  await page.emulateMedia({ media: mode.media ?? 'screen' });
  return page.screenshot({ fullPage: true });
}

function chrome() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', chromium.executablePath()];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Chrome or Chromium found. Set CHROME_PATH.');
  return found;
}

phase('server');
const browser = await chromium.launch({ executablePath: chrome() });
console.log(`  ${browser.version()}`);
const contexts = await Promise.all(MODES.map((m) => browser.newContext({ deviceScaleFactor: m.scale ?? 1, viewport: m.viewport })));
phase('browser launch');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'documents-parity-'));
const results = Object.fromEntries(MODES.map((m) => [m.id, { differing: [], identicalPdfs: 0 }]));
const glyphFailed = new Set();
const keepFailed = [];
const colourFailed = [];

/** Differing pixels between the reference capture and the page's. Screenshots that differ are saved. */
async function compare(page, mode, ref, name, url, tmp) {
  const got = await capture(page, mode, url);
  if (mode.pdf) return { px: differingPdfPixels(ref, got, tmp), sameBytes: withoutDates(ref) === withoutDates(got) };
  const px = differingPixels(ref, got);
  if (px) {
    const file = `${name}.${mode.id.replace(/\W+/g, '-')}`;
    fs.writeFileSync(path.join(DIFFS, `${file}.reference.png`), ref);
    fs.writeFileSync(path.join(DIFFS, `${file}.standard.png`), got);
  }
  return { px };
}

// Captures wait on Chrome more than they use a core, so even a 4-core runner keeps 8 busy.
let next = 0;
await Promise.all(Array.from({ length: 8 }, async (_, w) => {
  const tmp = fs.mkdtempSync(path.join(tmpRoot, `w${w}-`));
  const tabs = await Promise.all(contexts.map((c) => c.newPage()));
  while (next < docs.length) {
    const doc = docs[next++];
    const main = serve(doc.id, STANDARD, doc.model);
    const glyph = pages.get(main) === renderDocument(doc.model, glyphControl) ? null : serve(`${doc.id}.glyph`, glyphControl, doc.model);
    for (const [m, mode] of MODES.entries()) {
      const page = tabs[m];
      const ref = await step(`reference ${mode.id}`, () => capture(page, mode, '/reference.html', doc.model));
      const { px, sameBytes } = await step(`standard ${mode.id}`, () => compare(page, mode, ref, doc.id, main, tmp));
      if (px) results[mode.id].differing.push(`${doc.id} (${px} px)`);
      if (sameBytes) results[mode.id].identicalPdfs++;
      // keep only matters where a page breaks, so its control is the PDF.
      if (mode.pdf && (await step('control keep', () => compare(page, mode, ref, `${doc.id}.keep`, serve(`${doc.id}.keep`, keepControl, doc.model), tmp))).px) keepFailed.push(doc.id);
      // The controls need one capture to fail, so they use the phone's, the smallest image. A
      // document the glyph control draws identically needs no capture: its HTML is the passing one's.
      if (mode.id !== 'phone 390') continue;
      if (glyph && (await step('control glyph', () => compare(page, mode, ref, `${doc.id}.glyph`, glyph, tmp))).px) glyphFailed.add(doc.id);
      if ((await step('control colour', () => compare(page, mode, ref, `${doc.id}.colour`, serve(`${doc.id}.colour`, colourControl, doc.model), tmp))).px) colourFailed.push(doc.id);
    }
  }
}));
phase('captures');
await browser.close();
server.close();
fs.rmSync(tmpRoot, { recursive: true, force: true });

for (const [id, r] of Object.entries(results)) {
  check(`${id}: ${docs.length - r.differing.length} of ${docs.length} documents at 0 differing pixels${id.startsWith('pdf') ? `, ${r.identicalPdfs} PDFs byte-identical apart from dates` : ''}`, !r.differing.length, r.differing.slice(0, 8).join(', '));
}
const expected = docs.filter((d) => hasSubtotal(d.model)).map((d) => d.id);
const unexpected = [...glyphFailed].filter((id) => !expected.includes(id));
const caught = expected.filter((id) => glyphFailed.has(id));
check(`control, "subtotal" → "subtotaI" in the template: exactly the ${expected.length} documents with a subtotal row differ at 390 px (${glyphFailed.size} differ)`, expected.length > 0 && caught.length === expected.length && !unexpected.length,
  [unexpected.length && `also ${unexpected.join(', ')}`, caught.length < expected.length && `missed ${expected.filter((id) => !glyphFailed.has(id)).join(', ')}`].filter(Boolean).join('; '));
const keepBudgets = keepFailed.filter((id) => id.startsWith('budget-')).length;
check(`control, keep inverted in the template: the PDFs of ${keepBudgets} budgets and ${keepFailed.length - keepBudgets} other documents differ`, keepBudgets > 0);
check(`control, --bd-muted one unit off in style.css: the run fails (${colourFailed.length} of ${docs.length} documents differ at 390 px)`, colourFailed.length > 0);
phase('results');
console.log(`  phases: ${phases.join(', ')}`);
console.log(`  worker time: ${Object.entries(steps).map(([k, ms]) => `${k} ${(ms / 1000).toFixed(1)} s`).join(', ')}`);
console.log(`  ${((performance.now() - started) / 1000).toFixed(1)} s${failed ? `; differing captures saved in ${path.relative(ROOT, DIFFS)}` : ''}`);
if (failed) {
  console.log(`\n${failed} document parity check(s) failed`);
  process.exit(1);
}

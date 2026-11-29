// Tests the document kit a company downloads from Settings → Document templates
// (src/documents/kit/): built as the browser builds it, then unzipped and checked file by file.
// Its preview.html is opened from file:// in Chromium, with no network and its own no-eval
// policy, and must draw every sample exactly as renderDocument does in Node; a folder of edits
// chosen in it must be drawn too. Its GUIDE.md must name every key of the view and no other.
//
// Run with `npm run test:documents` (bundled by scripts/agent-test.mjs). It needs a Chrome or
// Chromium (CHROME_PATH, else the usual places).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { renderDocument } from '../src/documents/render';
import { STANDARD } from '../src/documents/standard';
import { STANDARD_PAGES } from '../src/documents/standard/pages';
import { dataSources } from '../src/core/documents/data';
import { documentView, VIEW_SCHEMA } from '../src/documents/view';
import { kitName, kitZip } from '../src/documents/kit';
import { fieldRows } from '../src/documents/kit/guide';
import { STANDARD_LAYOUT_FILES } from '../src/documents/standard/layouts';
import { layoutJson, standardLayouts } from '../src/core/documents/package';
import { MERGE_FIELDS } from '../src/core/documents/merge';
import { checkBundle } from '../src/core/documents/check';
import { leftOut, partOf } from '../src/core/documents/bundle-check';
import { fontFiles, KIT, samplePath } from '../src/documents/kit/layout';
import { PREVIEW_POLICY } from '../src/documents/kit/preview';
import { allSamples } from '../src/documents/kit/samples';
import { packZip, unpackZip } from '../src/documents/kit/zip';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
}
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;

// ---- Build it, as the browser does ----

const db = seed();
const kinds = PLUGIN_BASES.flatMap((p) => p.documentKinds ?? []);
const samples = allSamples(db, kinds);
const FONTS = path.join(process.cwd(), 'node_modules/@fontsource-variable/inter/files');
const fonts = Object.fromEntries(fontFiles(STANDARD).map((f) => [f, new Uint8Array(fs.readFileSync(path.join(FONTS, f)))]));
const sources = dataSources(PLUGIN_BASES);
const input = { company: db.companyName, kinds, sources, samples, bundle: { ...STANDARD, pages: STANDARD_PAGES, layouts: standardLayouts() }, fonts };
for (let i = 0; i < 2; i++) kitZip(input); // warm
const times: number[] = [];
let zip!: ReturnType<typeof kitZip>;
for (let i = 0; i < 5; i++) {
  const t0 = performance.now();
  zip = kitZip(input);
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const folder = kitName(db.companyName);
check(`the zip is named after the company: ${zip.name}`, zip.name === `${folder}.zip` && folder === 'acme-design-build-co-documents', zip.name);
check(`the zip is ${kb(zip.bytes.length)}, under 1 MB`, zip.bytes.length < 1024 * 1024);
console.log(`  built in Node in median ${times[2].toFixed(0)} ms (range ${times[0].toFixed(0)}–${times[4].toFixed(0)} ms over 5)`);

// ---- The zip ----

const zipped = unpackZip(zip.bytes);
const outside = Object.keys(zipped).filter((p) => !p.startsWith(`${folder}/`));
check(`everything is inside one folder, ${folder}/`, !outside.length, outside.join(', '));
const files = Object.fromEntries(Object.entries(zipped).map(([p, b]) => [p.slice(folder.length + 1), b]));
const text = (p: string) => new TextDecoder().decode(files[p]);
const top = [...new Set(Object.keys(files).map((p) => p.split('/')[0] + (p.includes('/') ? '/' : '')))].sort();
check(`it unpacks to the layout in the brief, with pages and package layouts: ${top.join(', ')}`, JSON.stringify(top) === JSON.stringify(['GUIDE.md', 'blocks/', 'data-pages/', 'documents/', 'layouts/', 'pages/', 'preview.html', 'samples/', 'theme/']));
console.log('  files:');
for (const [p, b] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) if (!p.startsWith(KIT.samples)) console.log(`    ${p.padEnd(52)} ${kb(b.length)}`);
const sampleBytes = Object.entries(files).filter(([p]) => p.startsWith(KIT.samples));
console.log(`    ${`${KIT.samples} (${sampleBytes.length} files)`.padEnd(52)} ${kb(sampleBytes.reduce((s, [, b]) => s + b.length, 0))}`);

const again = unpackZip(packZip(zipped));
const same = Object.keys(zipped).length === Object.keys(again).length && Object.entries(zipped).every(([p, b]) => again[p] && Buffer.from(again[p]).equals(Buffer.from(b)));
check(`unpacking the zip and packing it again gives the same ${Object.keys(zipped).length} files`, same);

check('documents/ holds Standard\'s templates, each with its last newline', text('documents/document.mustache') === `${STANDARD.document}\n` && Object.entries(STANDARD.partials).every(([n, t]) => text(`documents/${n}.mustache`) === `${t}\n`)
  && Object.keys(files).filter((p) => p.startsWith('documents/')).length === 1 + Object.keys(STANDARD.partials).length);
check('theme/style.css is Standard\'s stylesheet with its fonts in assets/', text(KIT.css) === STANDARD.css.replace(/url\(fonts\//g, 'url(assets/') && !/url\(fonts\//.test(text(KIT.css)));
const fontsOk = fontFiles(STANDARD).every((f) => files[`${KIT.assets}${f}`] && Buffer.from(files[`${KIT.assets}${f}`]).equals(fs.readFileSync(path.join(FONTS, f))));
check(`theme/assets/ holds the ${fontFiles(STANDARD).length} font files the stylesheet names, byte for byte`, fontsOk && Object.keys(files).filter((p) => p.startsWith(KIT.assets)).length === fontFiles(STANDARD).length);
const sampleFiles = Object.keys(files).filter((p) => p.startsWith(KIT.samples));
const kindsWithSamples = new Set(sampleFiles.map((p) => p.split('/')[1]));
check(`samples/ holds all ${samples.length} samples (${samples.filter((s) => s.about).length} made up), with a folder for each of the ${kinds.length} kinds`, sampleFiles.length === samples.length && kinds.every((k) => kindsWithSamples.has(k.id)));
const wrongViews = samples.filter((s) => {
  const f = samplePath(s);
  return !f.startsWith(`${KIT.samples}${s.kind}/`) || !files[f] || text(f) !== `${JSON.stringify(documentView(s.model), null, 2)}\n`;
});
check('each sample file is the view its template is given', !wrongViews.length, wrongViews.slice(0, 3).map((s) => s.id).join(', '));

// A kit for a company with Bids off: no bid packages, and the made-up samples still there.
{
  const on = kinds.filter((k) => k.id !== 'bid-package');
  const partial = unpackZip(kitZip({ ...input, kinds: on }).bytes);
  const paths = Object.keys(partial);
  const guide = new TextDecoder().decode(partial[`${folder}/${KIT.guide}`]);
  check('with a plugin off, its kind is left out of the samples, the guide and the preview', !paths.some((p) => p.includes('/samples/bid-package/')) && paths.some((p) => p.includes('/made-up-')) && !guide.includes('`bid-package`'));
}

// ---- GUIDE.md ----

const guide = text(KIT.guide);
/** Every key of the view as a path: dots between keys, [] for each item of a list. */
function schemaPaths(schema: unknown, at = ''): string[] {
  return Object.entries(schema as Record<string, unknown>).flatMap(([k, node]) => {
    const p = `${at}${k}`;
    const child = Array.isArray(node) ? node[0] : node;
    return [p, ...(child === true ? [] : schemaPaths(child, `${p}${Array.isArray(node) ? '[]' : ''}.`))];
  });
}
/** The keys a guide lists under "Every key". */
const guidePaths = (g: string) => [...g.slice(g.indexOf('\n## Every key\n')).matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
function keyProblems(g: string) {
  const want = schemaPaths(VIEW_SCHEMA);
  const have = guidePaths(g);
  return [...want.filter((p) => !have.includes(p)).map((p) => `misses ${p}`), ...have.filter((p) => !want.includes(p)).map((p) => `names ${p}, not a key of the view`), ...have.filter((p, i) => have.indexOf(p) !== i).map((p) => `lists ${p} twice`)];
}
const problems = keyProblems(guide);
check(`GUIDE.md names every one of the view's ${schemaPaths(VIEW_SCHEMA).length} keys, at every depth, and no other`, !problems.length, problems.slice(0, 5).join('; '));
const row = guide.slice(guide.indexOf('\n## Every key\n')).match(/^\| `[^`]+` \|.*$/m)![0];
check('the key check fails for a guide with a key missing or one too many (controls)', keyProblems(guide.replace(row + '\n', '')).length === 1 && keyProblems(guide.replace(row, `${row}\n| \`nonsense\` | text | x |`)).length === 1);
// "One key per kind": wherever the guide says a value is one of several kinds, every sample sets exactly one.
const choices = [...guide.slice(guide.indexOf('\n## Every key\n')).matchAll(/^\| `([^`]+)` \| (list of )?choice/gm)].map((m) => m[1] + (m[2] ? '[]' : ''));
function at(value: unknown, p: string): unknown[] {
  return p.split('.').reduce<unknown[]>((vs, part) => vs.flatMap((v) => {
    if (v == null) return [];
    const list = part.endsWith('[]');
    const got = (v as Record<string, unknown>)[list ? part.slice(0, -2) : part];
    return list ? ((got as unknown[] | null) ?? []) : [got];
  }), [value]);
}
const notOne = samples.flatMap((s) => choices.flatMap((c) => at(documentView(s.model), c).filter((v) => v != null && Object.values(v as object).filter((x) => x !== null).length !== 1).map(() => `${s.id} ${c}`)));
check(`its ${choices.length} choices (${choices.join(', ')}) have exactly one key set in every sample`, choices.length === 6 && !notOne.length, notOne.slice(0, 3).join(', '));
check('GUIDE.md has a worked example for every kind', kinds.every((k) => guide.includes(`### ${k.label}: \`${k.id}\``) && guide.includes(`\`samples/${k.id}/`)));
check('GUIDE.md says what a kind with no layout of its own draws with', guide.includes('when the folder has one, and with `documents/document.mustache` when it doesn\'t'));
{
  const layoutFiles = Object.keys(files).filter((p) => p.startsWith('layouts/'));
  check(`layouts/ holds Standard's ${Object.keys(STANDARD_LAYOUT_FILES).length} package layouts, each file as Standard keeps it`, layoutFiles.length === Object.keys(STANDARD_LAYOUT_FILES).length && Object.entries(STANDARD_LAYOUT_FILES).every(([n, t]) => text(`layouts/${n}.json`) === t && layoutJson(standardLayouts()[n]) === t), layoutFiles.join(', '));
  const part = guide.slice(guide.indexOf('\n## Package layouts\n'), guide.indexOf('\n## Every key\n'));
  check('GUIDE.md describes package layouts and names each layout file in the kit', part.length > 500 && layoutFiles.every((p) => part.includes(`\`${p}\``)) && part.includes('"numbering"'));
}

// ---- Pages in the kit, and in its guide ----
{
  const expect = { ...Object.fromEntries(Object.entries(STANDARD_PAGES.written).map(([n, t]) => [`pages/${n}.md`, t])), 'pages/page.mustache': `${STANDARD_PAGES.frame}\n`, 'theme/pages.css': STANDARD_PAGES.css,
    ...Object.fromEntries(sources.flatMap((src) => [[`data-pages/${src.id}.mustache`, `${STANDARD_PAGES.data[src.id]}\n`], [`blocks/${src.id}.mustache`, `${STANDARD_PAGES.blocks[src.id]}\n`]])) };
  const off = Object.entries(expect).filter(([p, t]) => !files[p] || text(p) !== t).map(([p]) => p);
  const extra = Object.keys(files).filter((p) => /^(pages|data-pages|blocks)\//.test(p) && !(p in expect));
  check(`pages/, data-pages/ and blocks/ hold Standard's ${Object.keys(STANDARD_PAGES.written).length} pages, its frame and a data page and block for each of the ${sources.length} sources, and theme/pages.css its page stylesheet`, !off.length && !extra.length, [...off, ...extra].join(', '));
  // the guide's fields come from the schemas: every merge field and every field of every source, by path
  const rows = (fields: Parameters<typeof fieldRows>[0]) => fieldRows(fields).map((r) => r.path);
  const pagesPart = guide.slice(guide.indexOf('\n## Pages and data pages\n'), guide.indexOf('\n## Package layouts\n'));
  const missing = [
    ...rows(MERGE_FIELDS).filter((p) => !pagesPart.slice(pagesPart.indexOf('### Merge fields'), pagesPart.indexOf('### Data sources')).includes(`| \`${p}\` |`)).map((p) => `merge field ${p}`),
    ...sources.flatMap((src) => {
      const part = pagesPart.slice(pagesPart.indexOf(`#### ${src.label}: \`${src.id}\``));
      const own = part.slice(0, part.indexOf('\n#### ', 5) < 0 ? undefined : part.indexOf('\n#### ', 5));
      return pagesPart.includes(`#### ${src.label}: \`${src.id}\`\n\n${src.about}`) ? rows(src.fields).filter((p) => !own.includes(`| \`${p}\` |`)).map((p) => `${src.id}.${p}`) : [`source ${src.id}`];
    }),
  ];
  check(`GUIDE.md lists every merge field (${rows(MERGE_FIELDS).length}) and every source (${sources.length}) with each of its fields, from their schemas`, !missing.length, missing.slice(0, 5).join(', '));
  check('GUIDE.md names every page in the kit and says how blocks and sections are written', Object.keys(STANDARD_PAGES.written).every((n) => pagesPart.includes(`\`pages/${n}.md\``)) && pagesPart.includes('{{block contract_summary}}') && pagesPart.includes('{{#job.start}}'));
  // with Schedule off, its data page and block are left out, and the guide doesn't offer it
  const noSchedule = sources.filter((src) => src.id !== 'schedule_milestones');
  const partial = unpackZip(kitZip({ ...input, sources: noSchedule }).bytes);
  const partialGuide = new TextDecoder().decode(partial[`${folder}/${KIT.guide}`]);
  check('with Schedule off, schedule_milestones has no data page or block in the kit, and the guide leaves it out', !Object.keys(partial).some((p) => p.includes('schedule_milestones')) && !partialGuide.includes('schedule_milestones'));
  // the kit as downloaded passes the check, pages and all
  const kitInput = Object.fromEntries(Object.entries(files).filter(([p]) => !leftOut(p)).map(([p, b]) => [p, partOf(p) === 'asset' ? { size: b.length } : text(p)]));
  const problems = checkBundle(kitInput, { offered: sources });
  check('the kit as downloaded passes the check with its pages, against the sources that are on, with no problems at all', !problems.length, problems.map((p) => `${p.path}:${p.line ?? ''} ${p.what}`).slice(0, 3).join(' | '));
}

// ---- preview.html, from file:// ----

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildtrack-kit-'));
for (const [p, b] of Object.entries(zipped)) {
  fs.mkdirSync(path.join(dir, path.dirname(p)), { recursive: true });
  fs.writeFileSync(path.join(dir, p), b);
}
const root = path.join(dir, folder);
const previewFile = path.join(root, KIT.preview);
check('preview.html carries the no-eval policy', text(KIT.preview).includes(`<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}">`) && !PREVIEW_POLICY.includes('unsafe-eval'));
console.log(`  preview.html: ${kb(files[KIT.preview].length)}`);

function chrome() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', chromium.executablePath()];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Chrome or Chromium found. Set CHROME_PATH.');
  return found;
}
const browser = await chromium.launch({ executablePath: chrome() });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const trouble: string[] = [];
async function open(file: string): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (e) => trouble.push(`uncaught: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && trouble.push(`console: ${m.text()}`));
  page.on('request', (r) => !/^(file|data|about):/.test(r.url()) && trouble.push(`request: ${r.url()}`));
  await page.goto(pathToFileURL(file).href);
  return page;
}
/** Shows a sample the way a person does, by its address, and returns what the page drew. Drawing runs in the page's own script, under its policy. */
async function show(page: Page, id: string) {
  await page.evaluate((x) => { location.hash = encodeURIComponent(x); }, id);
  await page.waitForFunction((x) => document.getElementById('doc')?.dataset.sample === x, id);
  return page.evaluate(() => (document.getElementById('doc') as HTMLIFrameElement).srcdoc);
}

// The policy is real: in a copy with a probe, eval is refused.
{
  const probe = path.join(root, 'probe.html');
  fs.writeFileSync(probe, text(KIT.preview).replace('<title>', "<script>try { new Function('return 1')(); window.EVAL = true; } catch { window.EVAL = false; }</script><title>"));
  const page = await open(probe);
  check('eval is refused in preview.html (a probe in a copy)', (await page.evaluate(() => (window as unknown as { EVAL: boolean }).EVAL)) === false);
  await page.close();
  fs.rmSync(probe);
  trouble.splice(0); // the probe's own refusal
}

const page = await open(previewFile);
const inlined = text(KIT.css).replace(/url\(assets\/([^)]+)\)/g, (_, f) => `url(data:font/woff2;base64,${Buffer.from(files[`${KIT.assets}${f}`]).toString('base64')})`);
const differ: string[] = [];
// drawn as BuildTrack draws a company's own bundle once it's uploaded: its files written in, its page's policy allowing data: images and fonts
const asUploaded = { ...STANDARD, css: inlined, version: { id: 'kit', number: 0 } };
for (const s of samples) if ((await show(page, s.id)) !== renderDocument(s.model, asUploaded)) differ.push(s.id);
check(`preview.html from file://, under its no-eval policy, draws all ${samples.length} samples exactly as renderDocument does in Node`, !differ.length, differ.slice(0, 5).join(', '));
const listed = await page.locator('#list a').count();
check(`its list shows every sample, by kind (${listed})`, listed === samples.length && (await page.locator('#list h2').count()) === kinds.length);

const invoice = samples.find((s) => s.kind === 'invoice' && !s.about)!;
await show(page, invoice.id);
await page.waitForFunction(() => (document.getElementById('frame') as HTMLElement).style.height !== '');
const drawnInvoice = await page.frameLocator('#doc').locator('.bd-page .bd-kind').innerText();
const inter = await page.frameLocator('#doc').locator('body').evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => f.family.includes('Inter') && f.status === 'loaded'); });
check(`it shows "${drawnInvoice}" in Inter, from the fonts inside it`, drawnInvoice === 'Invoice' && inter);
await page.screenshot({ path: path.join(process.cwd(), 'node_modules/.cache/documents-kit-preview.png') });

// Print size: the print rules apply on screen, on a sheet with page marks.
const long = samples.find((s) => s.id === 'made-up-long')!;
await show(page, long.id);
await page.getByRole('button', { name: 'Print size' }).click();
await page.waitForFunction(() => document.getElementById('doc')?.dataset.view === 'print' && (document.getElementById('breaks')?.children.length ?? 0) > 0);
const print = await page.frameLocator('#doc').locator('body').evaluate(() => {
  const paper = getComputedStyle(document.querySelector('.bd-page .budget-doc')!);
  return { size: paper.fontSize, padding: paper.padding, shadow: paper.boxShadow };
});
const marks = await page.locator('#breaks div').count();
const width = await page.evaluate(() => document.getElementById('frame')!.style.width);
check(`Print size shows the paper as the page (11pt, no padding or edge) on an 8.5in page, with ${marks} page marks on a long bill`, Math.abs(parseFloat(print.size) - (11 * 96) / 72) < 0.01 && print.padding === '0px' && print.shadow === 'none' && width === '816px' && marks >= 1, JSON.stringify({ ...print, width, marks }));
await page.screenshot({ path: path.join(process.cwd(), 'node_modules/.cache/documents-kit-print.png') });
await page.getByRole('button', { name: 'Screen' }).click();

// A folder of edits: a layout of the invoice's own, and a broken bill layout.
const edits = path.join(dir, 'edits', folder);
fs.cpSync(root, edits, { recursive: true });
fs.writeFileSync(path.join(edits, 'documents/invoice.mustache'), text('documents/document.mustache').replace('<div class="bd-kind">{{type}}</div>', '<div class="bd-kind">{{type}} (own layout)</div><img class="own-logo" alt="" src="../theme/assets/logo.png">'));
fs.writeFileSync(path.join(edits, 'theme/assets/logo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
await page.setInputFiles('#pick', path.join(dir, 'edits'));
await page.waitForFunction(() => document.getElementById('source')!.textContent!.startsWith('Your folder'));
const ownInvoice = await show(page, invoice.id);
const bill = samples.find((s) => s.kind === 'bill' && !s.about)!;
const plainBill = await show(page, bill.id);
check('a folder chosen in preview.html is drawn: documents/invoice.mustache draws invoices, and other kinds keep document.mustache',
  ownInvoice.includes('Invoice (own layout)') && plainBill === renderDocument(bill.model, asUploaded));
check('a logo a template names (../theme/assets/logo.png) is drawn from the folder, written in as data:, as BuildTrack draws it', /<img class="own-logo" alt="" src="data:image\/png;base64,/.test(ownInvoice));
fs.writeFileSync(path.join(edits, 'documents/bill.mustache'), '{{#body}}unclosed');
await page.setInputFiles('#pick', path.join(dir, 'edits'));
await page.waitForFunction(() => !document.getElementById('problems')!.hidden);
const said = await page.locator('#problems').innerText();
check(`a broken template is named above the document: "${said.split('\n')[0]}"`, said.includes('documents/bill.mustache') && /unclosed/i.test(said));

// Chrome and Edge: Use my folder… watches the folder. The person's own folder picker can't be
// driven, so the page is handed a folder that behaves like one (a directory handle over these
// files), and a file in it is then saved again with a change.
const secure = await page.evaluate(() => window.isSecureContext && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function');
check('from file://, Chromium offers the folder picker preview.html watches with', secure);
await page.getByRole('button', { name: 'Back to the kit as downloaded' }).click();
const kitText = Object.fromEntries(Object.keys(files).filter((p) => p.startsWith(KIT.templates) || p === KIT.css).map((p) => [p, text(p)]));
const kitFonts = Object.fromEntries(Object.keys(files).filter((p) => p.startsWith(KIT.assets)).map((p) => [p, Buffer.from(files[p]).toString('base64')]));
await page.evaluate(({ folder, kitText, kitFonts }) => {
  type Node = { name: string; kind: 'file' | 'directory'; file?: File; children?: Map<string, Node> };
  const root: Node = { name: folder, kind: 'directory', children: new Map() };
  const put = (path: string, file: File) => {
    const parts = path.split('/');
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.children!.has(part)) dir.children!.set(part, { name: part, kind: 'directory', children: new Map() });
      dir = dir.children!.get(part)!;
    }
    dir.children!.set(parts[parts.length - 1], { name: parts[parts.length - 1], kind: 'file', file });
  };
  for (const [p, t] of Object.entries(kitText)) put(p, new File([t], p.split('/').pop()!, { lastModified: 1 }));
  for (const [p, b] of Object.entries(kitFonts)) put(p, new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], p.split('/').pop()!, { lastModified: 1 }));
  const handle = (n: Node): unknown => n.kind === 'file'
    ? { kind: 'file', name: n.name, getFile: async () => n.file }
    : { kind: 'directory', name: n.name, async *entries() { for (const [k, c] of n.children!) yield [k, handle(c)]; } };
  const w = window as unknown as { showDirectoryPicker: () => Promise<unknown>; saveKitFile: (p: string, t: string) => void };
  w.showDirectoryPicker = async () => handle(root);
  w.saveKitFile = (p, t) => put(p, new File([t], p.split('/').pop()!, { lastModified: Date.now() }));
}, { folder, kitText, kitFonts });
await show(page, invoice.id);
await page.getByRole('button', { name: 'Use my folder…' }).click();
await page.waitForFunction(() => document.getElementById('source')!.textContent!.includes('redrawn when you save'));
const before = await show(page, invoice.id);
await page.evaluate((t) => (window as unknown as { saveKitFile: (p: string, t: string) => void }).saveKitFile('documents/document.mustache', t), text('documents/document.mustache').replace('<div class="bd-kind">{{type}}</div>', '<div class="bd-kind">{{type}}, saved again</div>'));
const t0 = Date.now();
await page.waitForFunction(() => (document.getElementById('doc') as HTMLIFrameElement).srcdoc.includes('Invoice, saved again'), undefined, { timeout: 5000 }).catch(() => {});
const redrawn = (await page.evaluate(() => (document.getElementById('doc') as HTMLIFrameElement).srcdoc)).includes('Invoice, saved again');
check(`a watched folder is redrawn when a file in it is saved (${((Date.now() - t0) / 1000).toFixed(1)} s)`, before === renderDocument(invoice.model, asUploaded) && redrawn);

check('preview.html made no request outside its file and no errors', !trouble.length, trouble.slice(0, 5).join(' | '));
await browser.close();
fs.rmSync(dir, { recursive: true, force: true });

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);

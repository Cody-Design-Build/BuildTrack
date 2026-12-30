// Pages (src/documents/pages.ts) and their checks (src/core/documents/check.ts): Markdown first,
// then merge, so a value prints as the words it is; blocks drawn outside any paragraph; links,
// images and unknown names refused by the check and left out by the drawing; a source whose
// feature is off noted at upload and warned about when drawn; the sample agreement's total equal to
// contract_summary on every sample job; a company's pages drawn from its version (and Standard's for
// any it lacks, so a version made before pages draws them too); and how fast the agreement draws.
//
// Run with `npm run test:documents` (bundled by scripts/agent-test.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { dataAt, dataSources, type DataSource } from '../src/core/documents/data';
import { mergeFields } from '../src/core/documents/merge';
import { documentRefs } from '../src/core/documents/kinds';
import { jobBilling } from '../src/core/money-in/invoices';
import { budgetDocument } from '../src/core/documents/budget';
import { amount } from '../src/core/documents/data';
import { checkBundle } from '../src/core/documents/check';
import { addBundleVersion, activateBundle, activeBundle, activeBundleState, bundleOf, type BundleProblem } from '../src/core/documents/bundle';
import { type BundleInput } from '../src/core/documents/bundle-check';
import { bundleFiles as kitText, fontFiles, KIT } from '../src/documents/kit/layout';
import { bundleFilesOf } from '../src/documents/kit/upload';
import { STANDARD } from '../src/documents/standard';
import { STANDARD_PAGES } from '../src/documents/standard/pages';
import Mustache from 'mustache';
import { markdownHtml, pageFiles, pageHtml, pageTemplate, renderDataPage, renderPage, type PageSources } from '../src/documents/pages';
import { documentPolicy } from '../src/documents/render';
import { withFiles } from '../src/documents/inline';
import type { Db } from '../src/data';

let failed = 0;
function check(what: string, ok: unknown, detail: unknown = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const show = (ps: BundleProblem[]) => ps.map((p) => `${p.path}${p.line ? `:${p.line}` : ''} ${p.stops ? '' : '(note) '}${p.what}`).join(' | ');

const db = seed();
const kinds = PLUGIN_BASES.flatMap((p) => p.documentKinds ?? []);
const sources = dataSources(PLUGIN_BASES);
const offered = { offered: sources };
/** Everything a page is drawn with on a job, with one of its documents. */
function at(jobId: string, docId?: string, list: DataSource[] = sources, data: Db = db) {
  const ref = docId ? documentRefs(data, kinds, { jobId }).find((r) => r.id === docId) : undefined;
  const where = dataAt(data, kinds, jobId, ref);
  return { fields: mergeFields(data, where), sources: Object.fromEntries(list.map((s) => [s.id, s.build(data, where)])) as PageSources };
}
const job = db.jobs.find((j) => documentRefs(db, kinds, { jobId: j.id }).some((r) => r.kind === 'proposal' && r.status === 'Approved'))!;
const approved = documentRefs(db, kinds, { jobId: job.id }).find((r) => r.kind === 'proposal' && r.status === 'Approved')!;

// ---- Markdown first, then merge ----
{
  const hostile = '**bold** # x <img src=x onerror=alert(1)> {{x}} {{{y}}}\n\n# Injected heading\n\n- injected item';
  const { fields, sources: data } = at(job.id, approved.id);
  const page = 'Dear {{customer.name}},\n\n# {{job.name}}\n\n- {{party.name}}\n';
  const out = renderPage(page, { ...fields, customer: { ...fields.customer, name: hostile }, job: { ...fields.job, name: hostile }, party: { ...fields.party, name: hostile } }, data).body;
  const words = out.replace(/<[^>]*>/g, '').replace(/&#x3D;/g, '=');
  const tags = [...out.matchAll(/<(\w+)/g)].map((m) => m[1]);
  check('a merge value with **, # x, <img onerror> and {{x}} prints literally: no new element, heading, list or field',
    !out.includes('<img') && !out.includes('<strong>') && tags.filter((t) => t === 'h1').length === 1 && tags.filter((t) => t === 'li').length === 1 && !tags.includes('script')
      && (words.match(/\*\*bold\*\* # x &lt;img src=x onerror=alert\(1\)&gt; \{\{x\}\} \{\{\{y\}\}\}/g) ?? []).length === 4, out.slice(out.indexOf('bd-written'), out.indexOf('bd-written') + 600));
  const otherOrder = markdownHtml(Mustache.render(page, { ...fields, customer: { ...fields.customer, name: hostile } }));
  check('control: merged first and Markdown second, the same value would add a heading and a list item', (otherOrder.match(/<h1>/g) ?? []).length === 2 && otherOrder.includes('<li>injected item') && otherOrder.includes('<strong>bold</strong>'));
  const raw = renderPage('Hello <script>alert(1)</script> and <b>bold</b>\n', fields, data).body;
  check('raw HTML in a page prints as written: <script> and <b> are escaped by the Markdown step', !/<script|<b>/.test(raw) && raw.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  const sneaky = renderPage('{{{customer.name}}} {{& customer.name}} {{> content}} {{=<% %>=}}\n', { ...fields, customer: { ...fields.customer, name: '<b>x</b>' } }, data).body;
  check('unescaped output, a partial and new delimiters in a page print as written when drawn, whatever the check said', !sneaky.includes('<b>x</b>') && sneaky.includes('&#123;&#123;{customer.name}}}') && sneaky.includes('&#123;&#123;&amp; customer.name}}') && sneaky.includes('&#123;&#123;&gt; content}}') && sneaky.includes('&#123;&#123;=&lt;% %&gt;=}}'), sneaky.slice(sneaky.indexOf('bd-written'), sneaky.indexOf('bd-written') + 200));
}

// ---- Blocks ----
{
  const { template } = pageTemplate('Before.\n\n{{block contract_summary}}\n\nAfter.\n');
  check('a block alone on a line becomes the section and partial, with no paragraph around it', template.includes('\n{{#contract_summary}}{{> contract_summary}}{{/contract_summary}}\n') && !/<p>[^<]*\{\{#contract_summary/.test(template), template);
  const { fields, sources: data } = at(job.id, approved.id);
  const body = renderPage('Before.\n\n{{block contract_summary}}\n\nAfter.\n', fields, data).body;
  check('drawn, the block\'s table is not inside a <p>', /<p>Before\.<\/p>\n<table class="bd-lines bd-block">/.test(body) && !/<p>\s*<table/.test(body), body.slice(body.indexOf('Before'), body.indexOf('Before') + 120));
  const inline = checkBundle({ ...standardKit(), 'pages/x.md': 'See {{block contract_summary}} here.\n' }, offered);
  check('a block that isn\'t alone on its line is refused, naming the file and line', inline.some((p) => p.stops && p.path === 'pages/x.md' && p.line === 1 && /alone on its line/.test(p.what)), show(inline));
  const hidden = checkBundle({ ...standardKit(), 'pages/x.md': '{{#payment_schedule}}\n\n## Payments\n\n{{/payment_schedule}}\n' }, offered);
  check('a section on lines of its own around a heading is fine', !hidden.length, show(hidden));
}

// ---- The check: links, names and sources ----
function standardKit(): BundleInput {
  const text = kitText({ ...STANDARD, pages: STANDARD_PAGES });
  const fonts = Object.fromEntries(fontFiles(STANDARD).map((f) => [`${KIT.assets}${f}`, { size: 1000 }]));
  return { ...text, ...fonts };
}
{
  const kit = standardKit();
  check("Standard's kit, pages and all, passes the check with no problems", !checkBundle(kit, offered).length, show(checkBundle(kit, offered)));
  const link = checkBundle({ ...kit, 'pages/x.md': '# Hi\n\nPay [here]({{customer.email}}) or [there](https://pay.example/{{document.number}}).\n\n[r]: mailto:{{customer.email}}\n\nSee [r].\n' }, offered);
  const fieldLinks = link.filter((p) => p.stops && p.path === 'pages/x.md' && /merge field \{\{(customer\.email|document\.number)\}\} in a link's address/.test(p.what));
  check('a merge field inside a link address is reported, naming the field, file and line (inline and reference links)', fieldLinks.length === 3 && fieldLinks.every((p) => p.line === 3 || p.line === 5), show(link));
  const plain = checkBundle({ ...kit, 'pages/x.md': 'Visit [us](https://example.com), or ![logo](../theme/assets/logo.png), or [top](#top).\n' }, offered);
  check('a link out and an image are refused too; a link within the page is not', plain.filter((p) => p.stops).length === 2 && plain.some((p) => /links to https:\/\/example\.com/.test(p.what)) && plain.some((p) => /shows the image/.test(p.what)), show(plain));
  const drawnLinks = renderPage('Visit [us](https://example.com) ![logo](https://example.com/x.png) [top](#top)\n', at(job.id).fields, at(job.id).sources);
  check('drawn anyway, a link out goes nowhere and an image is left out, and the warnings say so', !drawnLinks.body.includes('example.com') && drawnLinks.body.includes('<a href="#top">') && drawnLinks.warnings.length === 2, drawnLinks.warnings);

  const unknown = checkBundle({ ...kit, 'pages/x.md': 'Hi {{customer.nmae}}.\n\n{{block payment_schdule}}\n\n{{contract_summary.totl}}\n' }, offered);
  check('an unknown merge field, an unknown block and an unknown source field each stop, by line',
    unknown.filter((p) => p.stops && p.path === 'pages/x.md').map((p) => p.line).join() === '1,3,5' && /customer has no field nmae/.test(show(unknown)) && /payment_schdule\}\} isn't a merge field or a data source/.test(show(unknown)), show(unknown));
  const row = checkBundle({ ...kit, 'blocks/contract_summary.mustache': '{{#proposals}}{{total}}{{/proposals}}\n' }, offered);
  check("a block's name missing on a list's row is reported even though Mustache would print the source's outer total", row.some((p) => p.stops && p.path === 'blocks/contract_summary.mustache' && /isn't a field of each item of \{\{#proposals\}\}; Mustache would quietly print the outer total/.test(p.what)), show(row));
  const noSource = checkBundle({ ...kit, 'data-pages/weather.mustache': '<h1>Weather</h1>\n' }, offered);
  check('a data page for a source no plugin has stops', noSource.some((p) => p.stops && p.path === 'data-pages/weather.mustache' && /weather, which BuildTrack doesn't have/.test(p.what)), show(noSource));
  const scheduleOff = { offered: sources.filter((s) => s.id !== 'schedule_milestones'), known: sources };
  const off = checkBundle({ ...kit, 'pages/x.md': '{{block schedule_milestones}}\n' }, scheduleOff);
  check("a page using a source whose feature is off is noted, not refused (and so is the kit's own data page and block for it)", !off.some((p) => p.stops) && ['pages/x.md', 'data-pages/schedule_milestones.mustache', 'blocks/schedule_milestones.mustache'].every((f) => off.some((p) => p.path === f && /schedule_milestones, which no feature that's on offers/.test(p.what))), show(off));
  const script = checkBundle({ ...kit, 'data-pages/job_summary.mustache': '<script>alert(1)</script>{{#job_summary}}{{name}}{{/job_summary}}\n', 'pages/page.mustache': '<article>{{{company.name}}}</article>\n' }, offered);
  check('data pages, blocks and the frame pass the documents\' rules: <script> refused, unescaped output refused, the frame must place {{> content}}',
    script.some((p) => p.stops && p.path === 'data-pages/job_summary.mustache' && /<script>/.test(p.what)) && script.some((p) => p.stops && p.path === 'pages/page.mustache' && /unescaped/.test(p.what)) && script.some((p) => p.stops && p.path === 'pages/page.mustache' && /\{\{> content\}\}/.test(p.what)), show(script));
  const triple = checkBundle({ ...kit, 'pages/x.md': 'Hi {{{customer.name}}} {{> content}}\n' }, offered);
  check('a page can\'t print unescaped or use a partial', triple.filter((p) => p.stops && p.path === 'pages/x.md').length === 2, show(triple));
  const names = checkBundle({ ...kit, 'pages/Terms Final.md': 'x' }, offered);
  check('a page whose file name isn\'t lowercase words isn\'t used, and says so', names.some((p) => !p.stops && p.path === 'pages/Terms Final.md'), show(names));
}

// ---- Empty merge fields, and sources that are off, when drawn ----
{
  const { fields, sources: data } = at(job.id, approved.id);
  const review = '{{! review-payment-schedule }}\n\nContract';
  const missing = renderPage(review, fields, { ...data, payment_schedule: undefined });
  const scheduled = renderPage(review, fields, { ...data, payment_schedule: {} });
  check('schedule review stays outside the contract and distinguishes missing schedules',
    missing.warnings[0]?.includes('Complete the phase') && scheduled.warnings[0]?.includes('Review the job') &&
    missing.body === scheduled.body && !scheduled.body.includes('review-payment-schedule'), scheduled.warnings);
  const empty = renderPage('Call {{customer.phone}} or {{sender.email}}.\n\n{{#customer.phone}}Hidden when empty: {{customer.phone}}{{/customer.phone}}\n', { ...fields, customer: { ...fields.customer, phone: '' }, sender: { ...fields.sender, email: '' } }, data);
  check('a page with an empty merge field renders, and reports a warning that names it (not for one inside a section)',
    empty.body.includes('<p>Call  or .</p>') && empty.warnings.length === 2 && empty.warnings.some((w) => w.startsWith('{{customer.phone}} is empty')) && empty.warnings.some((w) => w.startsWith('{{sender.email}} is empty')), empty.warnings);
  const withoutSchedule = at(job.id, approved.id, sources.filter((s) => s.id !== 'schedule_milestones'));
  const page = renderPage('Our plan:\n\n{{block schedule_milestones}}\n\nThanks.\n', withoutSchedule.fields, withoutSchedule.sources);
  check('with Schedule off, a page using its block still draws, showing nothing there and warning', page.body.includes('<p>Thanks.</p>') && !page.body.includes('bd-lines') && page.warnings.some((w) => /schedule_milestones/.test(w)), page.warnings);
  const dataPage = renderDataPage({ id: 'schedule_milestones', label: 'Schedule milestones' }, withoutSchedule.fields, withoutSchedule.sources);
  check('with Schedule off, its data page draws the frame alone and warns', dataPage.body.includes('bd-sheet') && !dataPage.body.includes('<h1>') && /is off/.test(dataPage.warnings[0]), dataPage.warnings);
  const on = renderDataPage({ id: 'schedule_milestones', label: 'Schedule milestones' }, fields, data);
  check('with Schedule on, its data page draws its entries', on.body.includes('<h1>Schedule</h1>') && !on.warnings.length);
  const every = sources.map((s) => ({ s, page: renderDataPage(s, fields, data) })).filter(({ page }) => page.warnings.length && !/nothing to show/.test(page.warnings[0]));
  check(`every source's data page draws on a sample job (${sources.length})`, !every.length, every.map(({ s }) => s.id).join(', '));
}

// ---- The sample agreement ----
{
  const agreement = STANDARD_PAGES.written['construction-agreement'];
  const wrong: string[] = [];
  let withSchedule = 0;
  let unsigned = 0;
  let withAllowances = 0;
  for (const j of db.jobs) {
    const refs = documentRefs(db, kinds, { jobId: j.id }).filter((r) => r.kind === 'proposal');
    for (const docId of [undefined, ...refs.map((r) => r.id)]) {
      const { fields, sources: data } = at(j.id, docId);
      const { body } = renderPage(agreement, fields, data);
      const summary = data.contract_summary as { total: string };
      const said = /The contract price is ([^ ]+)\. /.exec(body)?.[1];
      const row = /<tr class="bd-grand"><th>Contract (?:total|price)<\/th><td>([^<]+)<\/td>/.exec(body)?.[1];
      if ((body.match(/The contract price is/g) ?? []).length !== 1 || (body.match(/<tr class="bd-grand"><th>Contract (?:total|price)</g) ?? []).length !== 1) wrong.push(`${j.name}${docId ? ` with ${docId}` : ''}: says the price more than once, or not at all`);
      // with a proposal, signed or not: the total its own document prints; with none: the job's signed contract
      const proposal = docId ? db.budgets.find((b) => b.id === docId)! : undefined;
      const expected = proposal ? amount(budgetDocument(db, proposal).totals.find((t) => t.grand)!.amount) : amount(jobBilling(db, j.id).contract);
      if (proposal && proposal.status !== 'Approved') unsigned++;
      if (!proposal && summary.total !== expected) wrong.push(`${j.name}: says contract_summary is ${summary.total}, the job's contract is ${expected}`);
      if (said !== expected || row !== expected) wrong.push(`${j.name}${docId ? ` with ${docId}` : ''}: says ${said}, row ${row}, should be ${expected}`);
      const schedule = data.payment_schedule as { total: string } | undefined;
      if (schedule) withSchedule++;
      if (!!schedule !== body.includes('<h2>Payments</h2>') || (schedule && !body.includes(`<th>Total</th><td>${schedule.total}</td>`))) wrong.push(`${j.name} ${docId}: payment schedule shown ${body.includes('<h2>Payments</h2>')}, has one ${!!schedule}`);
      const allowances = data.allowances as { items: unknown[]; total: string } | undefined;
      if (allowances?.items.length) withAllowances++;
      if (!!allowances?.items.length !== body.includes('<h2>Allowances</h2>') || (allowances?.items.length && !body.includes(`<th>Allowances in all</th><td>${allowances.total}</td>`))) wrong.push(`${j.name} ${docId}: allowances shown ${body.includes('<h2>Allowances</h2>')}`);
      if (!!docId !== body.includes('bd-sign-grid') || !!docId === body.includes('Owner: ')) wrong.push(`${j.name} ${docId}: signature lines`);
    }
  }
  check(`the agreement's price on every sample job (${db.jobs.length}): with a proposal it is the total that proposal prints, signed or not (${unsigned} unsigned); with none it is contract_summary's, the job's contract; said once`, unsigned > 0 && !wrong.some((w) => w.includes('says')), wrong.filter((w) => w.includes('says')).slice(0, 3).join(' | '));
  check(`the payment schedule (${withSchedule} times) and allowances (${withAllowances} times) show only when the proposal has them, and signature lines come from the proposal, else blank ones`, withSchedule > 0 && withAllowances > 0 && !wrong.length, wrong.slice(0, 3).join(' | '));
  const { fields, sources: data } = at(job.id, approved.id);
  for (let i = 0; i < 50; i++) renderPage(agreement, fields, data);
  const times: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    renderPage(agreement, fields, data);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[times.length >> 1];
  check(`renderPage on the agreement, warm: median ${(median * 1000).toFixed(0)} µs (p95 ${(times[Math.floor(times.length * 0.95)] * 1000).toFixed(0)} µs), under 5 ms`, median < 5);
  const cold: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    renderPage(`${agreement}\n<!-- ${i} -->\n`, fields, data); // a new text each time: the Markdown step runs too
    cold.push(performance.now() - t0);
  }
  cold.sort((a, b) => a - b);
  console.log(`  with the Markdown step each time (an edited page): median ${(cold[10] * 1000).toFixed(0)} µs`);
  const words = Object.values(STANDARD_PAGES.written).join('\n');
  check('the sample pages are generic: no real names, licence numbers, domains or addresses', !/@|https?:|www\.|\.com\b|\b\d{5,}\b|Cody|Acme/i.test(words));
  check('the agreement and the terms say at the top that they are samples to replace', ['construction-agreement', 'terms'].every((n) => /^# [^\n]+\n\n\*[^*]*sample wording[^*]*Replace/i.test(STANDARD_PAGES.written[n])));
}

// ---- A company's pages: kept, hashed, drawn, with Standard's for the rest ----
{
  const own = { ...kitText({ ...STANDARD, pages: STANDARD_PAGES }), ...Object.fromEntries(fontFiles(STANDARD).map((f) => [`${KIT.assets}${f}`, new Uint8Array(fs.readFileSync(path.join(process.cwd(), 'node_modules/@fontsource-variable/inter/files', f)))])) } as Record<string, string | Uint8Array>;
  own['pages/terms.md'] = (own['pages/terms.md'] as string).replace('## Changes', 'Work is done between 8 am and 5 pm on weekdays.\n\n## Changes');
  delete own['blocks/agreement_price.mustache'];
  own['pages/page.mustache'] = (own['pages/page.mustache'] as string).replace('<div class="bd-company">', '<img class="logo" alt="" src="../theme/assets/logo.png"><div class="bd-company">');
  own['theme/assets/logo.png'] = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const input = Object.fromEntries(Object.entries(own).map(([p, c]) => [p, typeof c === 'string' ? c : { size: c.length }]));
  const problems = checkBundle(input, offered);
  check('a kit with a page changed, a block left out and a logo in the frame passes the check', !problems.some((p) => p.stops), show(problems));
  const { files } = bundleFilesOf(own, new Set(), '2026-11-29T00:00:00Z');
  const made = addBundleVersion(db, files, { note: 'terms', createdBy: 'u1', created: '2026-11-29T00:00:00Z', problems });
  const state = bundleOf(made.db, made.version);
  check('its version draws, holding its own pages', !state.problems.length && state.bundle.pages?.written?.terms?.includes('8 am') && !state.bundle.pages?.blocks?.agreement_price, show(state.problems));
  const { fields, sources: data } = at(job.id, approved.id);
  const drawnBundle = withFiles(state.bundle, { ...Object.fromEntries(fontFiles(STANDARD).map((f) => [`fonts/${f}`, 'data:font/woff2;base64,AA'])), ...Object.fromEntries(Object.keys(state.bundle.stored ?? {}).map((k) => [k, 'data:image/png;base64,iVBO'])) }).bundle;
  const terms = renderPage(pageFiles(drawnBundle).written.terms, fields, data, drawnBundle);
  check('its terms page shows the added sentence, its frame its logo (written in as data:)', terms.body.includes('<p>Work is done between 8 am and 5 pm on weekdays.</p>') && terms.body.includes('<img class="logo" alt="" src="data:image/png;base64,iVBO">'), terms.body.slice(0, 400));
  const agreement = renderPage(pageFiles(drawnBundle).written['construction-agreement'], fields, data, drawnBundle);
  check("the block it left out is Standard's", agreement.body.includes('<th>Contract price</th>'));
  const html = pageHtml(terms.body, 'Terms', drawnBundle);
  check("a page's HTML has the company bundle's policy first in <head>, then both stylesheets", html.startsWith(`<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${documentPolicy('data:', true)}">`) && html.includes(`<style>${STANDARD_PAGES.css}</style>`));
  const changed = addBundleVersion(db, { ...files, 'pages/terms.md': { id: files['pages/terms.md'].id, text: 'changed' } }, { note: 'x', createdBy: 'u1', created: '2026-11-29T00:00:00Z', problems: [] });
  check("a page's text is part of what a version pins: a page record that no longer matches its id stops the version", bundleOf(changed.db, changed.version).problems.some((p) => p.path === 'pages/terms.md' && /has changed/.test(p.what)));
  const other = addBundleVersion(db, { ...files, 'pages/terms.md': { id: 'x', text: 'y' } }, { note: 'x', createdBy: 'u1', created: '2026-11-29T00:00:00Z', problems: [] });
  check('two versions that differ only in a page have different ids', other.version.id !== made.version.id);

  const sample = db.documentBundles[0];
  const sampleState = activeBundleState(activateBundle(db, sample.id));
  const before = renderPage(STANDARD_PAGES.written.terms, fields, data);
  const old = renderPage(pageFiles(sampleState.bundle).written.terms, fields, data, sampleState.bundle);
  check('a version made before pages (the sample version) draws every page with Standard\'s files', !sampleState.problems.length && !sampleState.bundle.pages && old.body === before.body && pageHtml(old.body, 't', sampleState.bundle).includes(STANDARD_PAGES.css));
  check('documents with no company bundle draw as before: Standard carries no pages', activeBundle(db) === STANDARD && STANDARD.pages === undefined);
}

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);

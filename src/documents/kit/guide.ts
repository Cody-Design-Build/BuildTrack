// Writes the kit's GUIDE.md. Its list of keys walks VIEW_SCHEMA with the words in about.ts, and
// its examples are drawn from the kit's own samples with Mustache, so the guide says what the
// templates are really given and cannot fall behind the view.
import Mustache from 'mustache';
import type { DocumentKind } from '../../core/documents/kinds';
import type { DataSource, FieldSchema } from '../../core/documents/data';
import { MERGE_FIELDS } from '../../core/documents/merge';
import { renderDocument } from '../render';
import { documentView, VIEW_SCHEMA, type DocumentViewData } from '../view';
import { VIEW_ABOUT } from './about';
import { blockPath, dataPagePath, KIT, layoutPath, samplePath, templatePath } from './layout';
import type { SampleDocument } from './samples';

export interface GuideInput {
  company: string;
  kinds: Pick<DocumentKind, 'id' | 'label' | 'plural'>[];
  /** The data sources the features that are on offer. */
  sources: Pick<DataSource, 'id' | 'label' | 'about' | 'fields'>[];
  samples: SampleDocument[];
  /** Every path in the kit. */
  files: string[];
}


/** One row per field of a source or of the merge fields, at every depth: its path (dots between names, [] for each row of a list), its kind and what it holds. */
export function fieldRows(fields: FieldSchema, at = ''): { path: string; type: string; about: string }[] {
  return Object.entries(fields).flatMap(([name, f]) => {
    const path = `${at}${name}`;
    const row = { path, type: f.type, about: f.about };
    return f.type === 'text' ? [row] : [row, ...fieldRows(f.fields, `${path}${f.type === 'list' ? '[]' : ''}.`)];
  });
}
const fieldTable = (fields: FieldSchema) => `| Field | Type | What it holds |
|---|---|---|
${fieldRows(fields).map((r) => `| \`${r.path}\` | ${r.type} | ${r.about.replace(/\|/g, '\\|')} |`).join('\n')}`;

/** Pages, data pages and blocks: how to write them, and every merge field and source, from their schemas. */
function pagesSection(files: string[], sources: GuideInput['sources']): string {
  const pages = files.filter((f) => f.startsWith(KIT.pages) && f.endsWith('.md'));
  return `## Pages and data pages

Besides documents, a kit draws **pages**: written pages in Markdown, and a **data page** for each kind of data BuildTrack offers (a contract summary, a payment schedule…). Preview them in Settings → Document templates on any real job: **Show** lists the documents, pages and data pages, and **With document** picks the document a page goes with (a payment schedule needs its proposal). \`${KIT.preview}\` shows documents only.

| Path | What it is |
|---|---|
| \`${KIT.frame}\` | The frame every page, written or data, is drawn in: the letterhead around it. It places the page with \`{{> content}}\`. |
| \`${KIT.pageCss}\` | Added to \`${KIT.css}\` on every page. Standard styles the page's words in \`.bd-written\` and each block as \`.bd-block\`. |
${pages.map((f) => `| \`${f}\` | A written page. |`).join('\n')}
| \`${KIT.dataPages}<source>.mustache\` | A data page: how a source is laid out on a page of its own. ${sources.length} here, one per source below. |
| \`${KIT.blocks}<source>.mustache\` | A block: how a source is laid out inside a written page, where it says \`{{block <source>}}\`. |

A kit without one of these files uses Standard's in its place, so a kit made before pages existed still draws every page. To add a page, add \`${KIT.pages}<name>.md\` (its name in lowercase words joined by hyphens).

### Writing a page

A written page is [Markdown](https://commonmark.org/help/): \`# Heading\`, \`## Heading\`, paragraphs, \`**bold**\`, \`*italic*\`, lists (\`-\` or \`1.\`), \`> quotes\` and \`---\`. End a line with \`\\\` to break it without starting a paragraph. HTML isn't drawn: \`<b>\` prints as written. Links and images can't be used (documents are sealed and printed): write an address as words, and put a logo in \`${KIT.frame}\`.

- \`{{customer.name}}\` prints a merge field, and \`{{contract_summary.total}}\` a source's field: every merge field and source is listed below, every value already formatted. A value prints as the words it is: a name typed with \`**\`, \`# \` or \`<b>\` in it can't change the page.
- \`{{block contract_summary}}\` on a line of its own draws that source's block (\`${blockPath('contract_summary')}\`) there. When the source has nothing to show (a proposal with no payment schedule), the block shows nothing.
- \`{{#job.start}}…{{/job.start}}\` shows what's between only when the field isn't empty, \`{{^…}}…{{/…}}\` only when it is. On a line of its own, with a blank line before and after, a section tag shows or hides whole paragraphs and headings. \`{{#allowances.items.length}}\` asks whether a list has rows.
- \`{{! a note }}\` is a note to whoever edits the page; it never prints.
- The preview warns about every merge field that is empty on the job you're looking at, and about a source whose feature is off.

Upload refuses a page with an unknown merge field or source, a block that isn't alone on its line, a merge field in a link's address, a link or an image, and \`{{{…}}}\`, \`{{&…}}\`, \`{{> …}}\` or \`{{=…=}}\`. A source whose feature is off is only noted: it shows nothing until that feature is on.

### Data pages and blocks

\`${dataPagePath('<source>')}\` and \`${blockPath('<source>')}\` are templates like the documents', with the same rules, and the frame too. They're given the merge fields and every source by its id. A data page opens its source as a section, \`{{#contract_summary}}…{{/contract_summary}}\`, and often uses the block inside, \`{{> contract_summary}}\`. A block is always drawn inside its source's section, so its names are the source's fields: \`{{total}}\` in \`${blockPath('contract_summary')}\` is the contract total. As in documents, inside a list only that list's row's fields can be used.

### Merge fields

${fieldTable(MERGE_FIELDS)}

### Data sources

${sources.map((src) => `#### ${src.label}: \`${src.id}\`

${src.about}

${fieldTable(src.fields)}
`).join('\n')}`;
}

function layoutsSection(files: string[]): string {
  const layouts = files.filter((f) => f.startsWith(KIT.packageLayouts) && f.endsWith('.json'));
  return `## Package layouts

A **package layout** sends a document with pages around it as one PDF: a cover letter, the proposal, the Home Improvement Contract. Download PDF on a document's page offers one entry per layout for its kind (\`Proposal + contract\`), under \`Proposal only\`. The PDF numbers its pages through, "Page 3 of 9" at the bottom right of each, unless the layout says not to.

| Path | What it is |
|---|---|
${layouts.map((f) => `| \`${f}\` | A package layout. |`).join('\n')}

Each is \`${layoutPath('<name>')}\` (its name in lowercase words joined by hyphens), a JSON object:

\`\`\`json
{
  "label": "Proposal + contract",
  "for": ["proposal"],
  "numbering": true,
  "parts": [
    { "page": "cover-letter" },
    { "document": "this" },
    { "page": "construction-agreement" }
  ]
}
\`\`\`

- \`label\` is how Download PDF names it (at most 60 characters).
- \`for\` lists the kinds of document it is for, by the ids under Kinds of document above.
- \`numbering\` stamps "Page N of M" on every page when true (the default); false leaves pages unnumbered.
- \`parts\` are its parts in order: \`{"document": "this"}\` is the document it's downloaded from, drawn exactly as on its own; \`{"page": "<name>"}\` a written page from \`${KIT.pages}\`; \`{"data": "<source>"}\` a source's data page from \`${KIT.dataPages}\`. Each part starts on a new sheet.

Pages and data pages are drawn for the document's job and with the document, so \`{{document.name}}\` in a cover letter names it. A data page with nothing to show (a payment schedule on a proposal without one) is left out, and Download PDF says so.

A kit with no \`${KIT.packageLayouts}\` folder uses Standard's layouts; one with any uses only its own, so deleting a layout's file takes it out of the menu. Upload refuses a layout that isn't JSON of this shape, names a kind BuildTrack doesn't have, a page that isn't in \`${KIT.pages}\` (yours or Standard's) or a source BuildTrack doesn't have. A source whose feature is off is only noted: its page is left out until that feature is on. \`${KIT.preview}\` doesn't show packages; Download PDF does.
`;
}

type Entry = { [k: string]: unknown; empty?: string; each?: Entry; keys?: Record<string, Entry> };
/** Each kind of value: the key about.ts words it with, and its name in the guide, one and many. */
const TYPES: [string, string, string][] = [['text', 'text', 'text'], ['number', 'number', 'numbers'], ['yes', 'yes/no', 'yes/no'], ['group', 'group', 'groups'], ['oneOf', 'choice', 'choices'], ['list', 'list', 'lists']];
export interface KeyRow { path: string; type: string; words: string; choice: boolean; keys: string[] }

/** One row per key, at every depth, in the schema's order: its path, what kind of value it is, and what it holds. */
export function keyRows(schema: unknown = VIEW_SCHEMA, about: Record<string, Entry> = VIEW_ABOUT as Record<string, Entry>, at = ''): KeyRow[] {
  return Object.entries(schema as Record<string, unknown>).flatMap(([key, node]) => {
    const entry = about[key];
    if (!entry) throw new Error(`GUIDE: no words for ${at}${key} in about.ts`);
    const path = `${at}${key}`;
    const [kind, one] = TYPES.find(([k]) => k in entry)!;
    const item = entry.each && TYPES.find(([k]) => k in entry.each!)!;
    const choice = (item ?? [kind])[0] === 'oneOf';
    const words = [entry[kind] as string, choice && item ? `Each is ${(entry.each!.oneOf as string).replace(/^./, (c) => c.toLowerCase())}` : '', entry.empty ? `Null when ${entry.empty}.` : '']
      .filter(Boolean).join(' ');
    const child = Array.isArray(node) ? node[0] : node;
    const childAbout = entry.each ?? entry;
    const row = { path, type: `${item ? `list of ${item[2]}` : one}${entry.empty ? ' or null' : ''}`, words, choice, keys: child === true ? [] : Object.keys(child as object) };
    if (child === true || !childAbout.keys) return [row];
    return [row, ...keyRows(child, childAbout.keys, `${path}${Array.isArray(node) ? '[]' : ''}.`)];
  });
}

/** JSON with short parts kept on one line. */
function compact(value: unknown, indent = ''): string {
  const flat = JSON.stringify(value);
  if (flat.length + indent.length <= 132 || value === null || typeof value !== 'object') return flat;
  const inner = `${indent}  `;
  if (Array.isArray(value)) return `[\n${value.map((v) => inner + compact(v, inner)).join(',\n')}\n${indent}]`;
  return `{\n${Object.entries(value).map(([k, v]) => `${inner}${JSON.stringify(k)}: ${compact(v, inner)}`).join(',\n')}\n${indent}}`;
}

const HEAD = `{{type}}: {{name}}
{{#meta}}
{{label}}: {{text}}
{{/meta}}
`;
const BODY: Record<string, string> = {
  table: `{{#body.table}}
{{#sections}}
{{#rows}}
{{#heading}}
== {{text}} ==
{{/heading}}
{{#subheading}}
-- {{text}} --
{{/subheading}}
{{#line}}
{{#cells}}| {{#text}}{{value}}{{/text}}{{#note}}{{value}}{{/note}}{{#money}}{{value}}{{/money}}{{#percent}}{{value}}{{/percent}}{{#quantity}}{{value}}{{/quantity}} {{/cells}}|
{{/line}}
{{#group}}
{{name}} ({{items}}) {{#cells}}| {{#money}}{{value}}{{/money}} {{/cells}}|
{{/group}}
{{#subtotal}}
{{of}} subtotal {{#cells}}| {{#money}}{{value}}{{/money}} {{/cells}}|
{{/subtotal}}
{{#total}}
{{label}} {{#cells}}| {{#money}}{{value}}{{/money}} {{/cells}}|
{{/total}}
{{/rows}}
{{/sections}}
{{/body.table}}
`,
  scope: `{{#body.scope}}
{{#groups}}
{{name}}
{{#items}}
  - {{name}}{{#has_quantity}} · {{quantity}}{{/has_quantity}}
{{/items}}
{{/groups}}
{{/body.scope}}
`,
  empty: `{{#body.empty}}
{{text}}
{{/body.empty}}
`,
};
const TOTALS = `{{#totals}}
{{label}}: {{#payment}}-{{/payment}}{{amount}}
{{/totals}}
`;

/** A view cut down to what an example prints: the head, the start of the body, and the totals. */
function excerpt(view: DocumentViewData) {
  const b = view.body;
  const body = !b ? null
    : b.table ? { ...b, table: { ...b.table, sections: b.table.sections.slice(0, 1).map((s) => ({ rows: s.rows.slice(0, 3) })) } }
    : b.scope ? { ...b, scope: { groups: b.scope.groups.slice(0, 2).map((g) => ({ ...g, items: g.items.slice(0, 3) })) } }
    : b;
  return { type: view.type, name: view.name, meta: view.meta.slice(0, 2), body, totals: view.totals };
}

function example(kind: GuideInput['kinds'][number], sample: SampleDocument): string {
  const view = excerpt(documentView(sample.model));
  const branch = view.body && (Object.keys(BODY).find((k) => (view.body as Record<string, unknown>)[k]) ?? '');
  const template = HEAD + (branch ? BODY[branch] : '') + (view.totals ? TOTALS : '');
  const rows = branch === 'table' ? ' Only the first rows are shown.' : '';
  return `### ${kind.label}: \`${kind.id}\`

\`${samplePath(sample)}\`, cut down to what the template below prints.${rows} ${branch ? `Its body is a ${branch}: \`body.${branch}\` is set and the other body keys are null.` : 'It has no body.'}

\`\`\`json
${compact(view)}
\`\`\`

\`\`\`mustache
${template.trimEnd()}
\`\`\`

prints

\`\`\`html
${Mustache.render(template, view).trimEnd()}
\`\`\`
`;
}

/** The choices, one row per set of kinds: the cells of the four kinds of row that have cells share one. */
function choiceRows(keys: KeyRow[]): string {
  const rows = new Map<string, string[]>();
  for (const r of keys.filter((k) => k.choice)) rows.set(r.keys.join(), [...(rows.get(r.keys.join()) ?? []), `\`${r.path}${r.type.startsWith('list') ? '[]' : ''}\``]);
  return [...rows].map(([kinds, paths]) => `| ${paths.join('<br>')} | ${kinds.split(',').map((k) => `\`${k}\``).join(', ')} |`).join('\n');
}

export function guide({ company, kinds, sources, samples, files }: GuideInput): string {
  const own = (kind: string) => files.includes(templatePath(kind));
  const fonts = files.filter((f) => f.startsWith(KIT.assets));
  const partials = files.filter((f) => f.startsWith(KIT.templates) && f !== templatePath(KIT.layout) && !kinds.some((k) => f === templatePath(k.id)));
  const first = (kind: string) => samples.find((s) => s.kind === kind && !s.about) ?? samples.find((s) => s.kind === kind);
  const trap = samples.find((s) => s.model.totals.length && !s.about);
  const wrapper = trap && renderDocument(trap.model, { document: '…your layout…', partials: {}, css: '…theme/style.css…' }).replace(/<title>[^<]*<\/title>/, '<title>…name…</title>');
  const keys = keyRows();
  return `# ${company} documents

This kit is how ${company}'s documents look: ${kinds.map((k) => k.plural.toLowerCase()).join(', ')}. Change its templates and its stylesheet, by hand or with an AI agent, and check every change in \`${KIT.preview}\`.

When it looks right, zip the folder and upload it in Settings → Document templates. BuildTrack checks it (the rules below), keeps it as a new version, and shows it on your real documents before an owner or admin activates it. \`${KIT.guide}\`, \`${KIT.samples}\` and \`${KIT.preview}\` are left out of an upload: BuildTrack writes them fresh for every kit.

## What's in it

| Path | What it is |
|---|---|
| \`${KIT.guide}\` | This guide. |
| \`${KIT.css}\` | The stylesheet every document uses. |
| \`${KIT.assets}\` | Files the stylesheet uses, named relative to it: \`url(assets/<file>)\`. Now ${fonts.length} font files (Inter). Put a logo or other fonts here too (PNG, JPEG, GIF, WebP or SVG images; WOFF2, WOFF, TTF or OTF fonts; at most 2 MB a file and 10 MB in all). |
| \`${templatePath(KIT.layout)}\` | The layout every kind of document uses, unless it has its own (below). |
${partials.map((f) => `| \`${f}\` | A partial, used as \`{{> ${f.slice(KIT.templates.length, -'.mustache'.length)}}}\`. |`).join('\n')}
| \`${KIT.samples}<kind>/*.json\` | Sample documents for every kind, exactly as a template sees them: ${samples.filter((x) => !x.about).length} from the sample data and ${samples.filter((x) => x.about).length} made up to reach awkward cases. |
| \`${KIT.preview}\` | Shows every sample with these templates. Open it from disk: it works offline. |

## Previewing

Open \`${KIT.preview}\` in a browser. Pick a document on the left; **Screen** shows it as BuildTrack shows it on screen, at a desktop, tablet or phone width, and **Print size** shows it on a Letter page with the print rules applied. **Data** shows the sample it was drawn from. **Print…** opens the browser's print preview, which shows the exact page breaks.

As downloaded it shows the templates inside it. To see your edits, press **Use my folder…** and choose this kit's folder. In Chrome and Edge it then redraws every time you save a file; in other browsers choose the folder again after a change. It also reads \`${KIT.samples}\` from your folder, so you can add a sample of your own. An error in a template shows above the document, naming the file.

Keys: ↑ and ↓ (or k and j) move between documents, p switches Screen and Print size, d shows the data.

## Kinds of document

| Kind | Name | Drawn with | Samples |
|---|---|---|---|
${kinds.map((k) => `| \`${k.id}\` | ${k.label} | \`${own(k.id) ? templatePath(k.id) : templatePath(KIT.layout)}\` | ${samples.filter((s) => s.kind === k.id).length} |`).join('\n')}

A kind draws with \`${templatePath('<kind>')}\` when the folder has one, and with \`${templatePath(KIT.layout)}\` when it doesn't. ${kinds.some((k) => own(k.id)) ? '' : `This kit has none of its own, so every kind uses \`${templatePath(KIT.layout)}\` and tells kinds apart with \`{{kind}}\` where it must. `}To give invoices a layout of their own, copy \`${templatePath(KIT.layout)}\` to \`${templatePath('invoice')}\` and change the copy. Every \`.mustache\` file in \`${KIT.templates}\` can also be used as a partial, by its file name.

## How templates work

Templates are [Mustache](https://mustache.github.io/mustache.5.html), which has no logic. BuildTrack hands each one a **view**: the document with every figure already worked out and formatted (money as $1,250.00, dates as March 3, 2027). A template lays the document out; it cannot compute or format a number, so no design can print a wrong figure.

- \`{{name}}\` prints a value. Mustache escapes HTML, so \`&\` prints as \`&amp;\`. Unescaped output (\`{{{name}}}\` or \`{{& name}}\`) is not allowed.
- \`{{#key}}…{{/key}}\` is a section. It shows nothing when the key is null, false or an empty list. For a list it repeats once per item; for a group it shows once. Inside it, names are looked up on that item or group first.
- \`{{^key}}…{{/key}}\` shows only when the key is null, false or an empty list.
- \`{{.}}\` is the current item of a list of words, such as \`{{#files}}<li>{{.}}</li>{{/files}}\`.
- \`{{#files.length}}…{{/files.length}}\` shows once when a list has items, where \`{{#files}}\` would repeat.
- \`{{> cell}}\` draws the partial \`${templatePath('cell')}\` in place, with the same names.
- Text printed in parts (\`closing\`, a party's \`note\`) is a list: print each part and put \`<!---->\` between parts, as \`{{#closing}}{{.}}<!---->{{/closing}}\`. The empty comment keeps the parts apart, so the words land exactly where BuildTrack's on-screen document puts them.

### Every key is always there

When Mustache can't find a name, it looks in the sections around it, out to the whole document. So the view always holds every key, set to null when it's empty: a key you use where the list below says it is never picks up a value from further out. A name that isn't a key where you use it does.${trap ? ` In this example, \`name\` is not a key of a total, so inside \`{{#totals}}\` it prints the document's name:

\`\`\`mustache
{{#totals}}{{label}}, {{name}}; {{/totals}}
\`\`\`

prints \`${Mustache.render('{{#totals}}{{label}}, {{name}}; {{/totals}}', documentView(trap.model)).trim()}\`.` : ''}

### One key per kind

Where something is one of several kinds (a **choice** in the list of keys), it is a group with one key per kind, and only the key of its kind is set; the others are null. A section on a kind's key then draws only that kind, and inside it the names are that kind's:

| What | Its kinds |
|---|---|
${choiceRows(keys)}

For example, \`"body": { "table": {…}, "scope": null, "empty": null }\` is a table, and \`{{#body.table}}…{{/body.table}}\` draws it. A table row is \`{ "line": null, "heading": null, "subtotal": { "of": "Framing", … }, … }\`, and a cell \`{ "money": { "value": "$1,250.00" }, "text": null, … }\`. The examples below show each kind of document.

## Worked examples

${kinds.map((k) => (first(k.id) ? example(k, first(k.id)!) : '')).filter(Boolean).join('\n')}
## Printing

- BuildTrack puts your layout in a page of its own: the same page on screen, in Print / PDF and in the PDFs it makes:

\`\`\`html
${wrapper ?? ''}
\`\`\`

- Standard's stylesheet sets the printed page with \`@page { size: letter; margin: 0.5in; }\` and, under \`@media print\`, makes the paper the page: no padding, edge or shadow, and 11pt text. **Print size** in the preview applies those rules on screen.
- \`break-inside: avoid\` keeps a block on one page. \`keep\` is yes for kinds whose totals and closing should stay together; Standard wraps them in \`.bd-keep\` for that.
- Documents are customer documents, printed and sent: Standard is black on white. Your own colours are yours to choose; keep text dark on a light page so it prints and reads well.

## Rules

- No scripts: documents are drawn with scripts turned off. An upload with a \`<script>\`, an \`on…\` attribute (\`onclick\`, \`onerror\`…), an \`<iframe>\`, \`<object>\`, \`<embed>\`, \`<form>\`, \`<meta>\`, \`<base>\` or \`<link>\` is refused, naming the file and line.
- Nothing from outside: fonts, logos and images come from \`${KIT.assets}\`, never from a web address, and links go nowhere. Name a file relative to the file naming it: \`url(assets/logo.png)\` in the stylesheet, \`<img src="../theme/assets/logo.png" alt="">\` in a template. BuildTrack writes each one into the page, so an address must be written out, never taken from a field. \`@import\` and \`image-set()\` are refused.
- Styles are written out: a field inside \`<style>\` or a \`style\` attribute is refused. Turn a class on with a section instead: \`<div class="total{{#grand}} big{{/grand}}">\`.
- Print fields with \`{{name}}\`, never unescaped (\`{{{name}}}\` or \`{{&name}}\`), and keep Mustache's \`{{ }}\` delimiters.
- On screen BuildTrack shows the page in a frame a little narrower than the window. Write a length that grows with the window as \`calc(5 * var(--bd-vw, 1vw))\`, as Standard's padding is, not \`5vw\`: in the frame, \`--bd-vw\` is the window's 1vw.
- Use only the keys below, where the list says they are. Inside a list's section only that list's item's keys can be used (and those of groups opened inside it): \`{{#meta}}{{name}}{{/meta}}\` is refused, because Mustache would quietly print the document's name on every row.

${pagesSection(files, sources)}
${layoutsSection(files)}
## Every key

Paths join keys with dots; \`[]\` is each item of a list. Every key is present in every view.

| Key | Type | What it holds |
|---|---|---|
${keys.map((r) => `| \`${r.path}\` | ${r.type} | ${r.words.replace(/\|/g, '\\|')} |`).join('\n')}
`;
}

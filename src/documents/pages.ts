// Draws pages: written pages (Markdown with merge fields and blocks) and data pages (a data
// source laid out by the bundle), each in the bundle's page frame. No React and no browser APIs,
// so it runs in the app and on the server alike; micromark loads only where this module does.
//
// A written page is Markdown first, then merge: micromark draws the Markdown with raw HTML
// escaped, and only then does Mustache fill in the merge fields, escaping every value. In that
// order a value (a customer's name typed by someone outside the company) can't add a heading, a
// list, markup or another merge field: it prints as the words it is. A block on its own line,
// {{block contract_summary}}, becomes {{#contract_summary}}{{> contract_summary}}{{/contract_summary}}
// with the paragraph Markdown put around it removed, so a table never sits inside a <p>. Numbers
// come only from the sources, already formatted: a page can't compute.
import { micromark } from 'micromark';
import Mustache from 'mustache';
import { documentPolicy, type Bundle, type PageFiles } from './render';
import { STANDARD_PAGES } from './standard/pages';

/** A page drawn: what goes in its `<body>`, and what the person drawing it should know (an empty merge field, a source that's off). */
export interface DrawnPage {
  body: string;
  warnings: string[];
}

/** The data a page is drawn with: each source's data by its id, for the sources a plugin that's on offers (undefined when it has nothing to say here). */
export type PageSources = Record<string, object | undefined>;

/** The bundle's page files, with Standard's for any it doesn't have. */
export function pageFiles(bundle?: Bundle): PageFiles {
  const own = bundle?.pages ?? {};
  return {
    frame: own.frame ?? STANDARD_PAGES.frame,
    css: own.css ?? STANDARD_PAGES.css,
    written: { ...STANDARD_PAGES.written, ...own.written },
    data: { ...STANDARD_PAGES.data, ...own.data },
    blocks: { ...STANDARD_PAGES.blocks, ...own.blocks },
  };
}

export { pageTitle } from '../core/documents/pageTitle';

/** A block alone on its line, as Markdown draws it: in a paragraph of its own (the check refuses one anywhere else). */
const BLOCK = /<p>\{\{block ([a-z0-9_]+)\}\}<\/p>/g;
/** A section or comment tag alone in a paragraph: the paragraph goes, so a hidden section leaves no empty one. */
const ALONE = /<p>(\{\{[#^/!][^{}]*\}\})<\/p>/g;
/** Tags a page can't use, whatever the check said: unescaped output, a partial, new delimiters. Printed as written instead. */
const REFUSED_TAG = /\{\{(?=[{&>=])/g;
const LINK = /<a href="([^"]*)"(?: title="[^"]*")?>/g;
const IMAGE = /<img src="([^"]*)" alt="[^"]*"(?: title="[^"]*")? \/>/g;

/** Markdown as micromark draws it: raw HTML escaped, addresses percent-encoded. */
export const markdownHtml = (markdown: string) => micromark(markdown);

const made = new Map<string, { template: string; dropped: string[] }>();

/**
 * A written page as the template Mustache fills: its Markdown drawn, each block line made a
 * partial call and each tag alone in a paragraph unwrapped. A link that goes anywhere but this
 * page, and any image, can't be drawn (the check refuses them; this keeps them out regardless) and
 * is named in `dropped`.
 */
export function pageTemplate(markdown: string): { template: string; dropped: string[] } {
  const known = made.get(markdown);
  if (known) return known;
  const dropped: string[] = [];
  const template = markdownHtml(markdown)
    .replace(REFUSED_TAG, '&#123;&#123;')
    .replace(BLOCK, (_, id: string) => `{{#${id}}}{{> ${id}}}{{/${id}}}`)
    .replace(ALONE, '$1')
    .replace(LINK, (whole, href: string) => {
      if (href.startsWith('#')) return whole;
      dropped.push(`A link to ${decodeURI(href)} isn't drawn: documents can't link anywhere. Write the address as words.`);
      return '<a>';
    })
    .replace(IMAGE, (_, src: string) => {
      dropped.push(`The image ${decodeURI(src)} isn't drawn: pages can't show images. Put a logo in pages/page.mustache.`);
      return '';
    });
  if (made.size > 100) made.clear();
  const out = { template, dropped };
  made.set(markdown, out);
  return out;
}

type Token = [string, string, number, number, Token[]?, number?];

/** A dotted name's value in the view, as Mustache would find it at the top level. */
function valueAt(view: Record<string, unknown>, name: string): unknown {
  return name.split('.').reduce<unknown>((v, k) => (v == null || typeof v !== 'object' ? undefined : (v as Record<string, unknown>)[k]), view);
}

/** What a page's own tags would leave blank: each merge field outside any section that is empty here. */
function blanks(template: string, view: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const [type, name] of Mustache.parse(template) as Token[]) {
    if (type !== 'name') continue;
    const value = valueAt(view, name);
    if (value === undefined || value === null) out.add(`{{${name}}} isn't a merge field or source here, so nothing prints in its place.`);
    else if (value === '') out.add(`{{${name}}} is empty here, so nothing prints in its place.`);
  }
  return [...out];
}

/** The blocks a page places, by source id. */
const blocksIn = (template: string) => [...new Set([...template.matchAll(/\{\{> ([a-z0-9_]+)\}\}/g)].map((m) => m[1]))];

/** Draws `content` (a page's template) in the bundle's frame. */
function drawn(files: PageFiles, content: string, fields: object, sources: PageSources): string {
  const view = { ...sources, ...fields };
  return `<div class="bd-page">${Mustache.render(files.frame, view, { ...files.blocks, content })}</div>`;
}

/**
 * A written page drawn here: `markdown` with the merge fields (mergeFields in
 * src/core/documents/merge.ts) and the sources' data filled in. A block or name whose source isn't
 * offered here (its plugin is off) shows nothing, and says so in `warnings`, as does every merge
 * field that is empty.
 */
export function renderPage(markdown: string, fields: object, sources: PageSources, bundle?: Bundle): DrawnPage {
  const files = pageFiles(bundle);
  const issues: string[] = [];
  const marker = '{{! attach-cancellation }}';
  if (markdown.includes(marker)) {
    const period = valueAt({ ...fields }, 'contract.period');
    const problem = valueAt({ ...fields }, 'contract.problem');
    if (typeof problem === 'string' && problem) issues.push(problem);
    const notice = typeof period === 'string' && ['Three','Five','Seven'].includes(period)
      ? files.written[period.toLowerCase() + '-day-cancellation'] : undefined;
    if (!notice) issues.push('The required cancellation notice is missing. Choose a period and check the template library.');
    markdown = markdown.replace(marker, () => notice ?? '');
  }
  const { template, dropped } = pageTemplate(markdown);
  const off = blocksIn(template).filter((id) => !(id in sources));
  const warnings = [
    ...issues,
    ...(markdown.includes('{{! review-payment-schedule }}') ? [sources.payment_schedule
      ? 'Review the job payment schedule against the contract terms before sending. Resolve any differences in amounts or due dates.'
      : 'Complete the phase amounts and due dates before sending this contract.'] : []),
    ...off.map((id) => `{{block ${id}}} shows nothing: no feature that's on offers the source ${id}.`),
    ...blanks(template, { ...sources, ...fields }).filter((w) => !off.some((id) => w.startsWith(`{{${id}.`))),
    ...dropped,
  ];
  return { body: drawn(files, template, fields, sources), warnings };
}

/**
 * A data page drawn here: the bundle's layout for the source, in its frame. With the source not
 * offered (its plugin is off) or nothing to show here, it says so in `warnings`.
 */
export function renderDataPage(source: { id: string; label: string }, fields: object, sources: PageSources, bundle?: Bundle): DrawnPage {
  const files = pageFiles(bundle);
  const layout = files.data[source.id];
  if (layout === undefined) return { body: drawn(files, '', fields, sources), warnings: [`There's no data page for ${source.label} (data-pages/${source.id}.mustache).`] };
  if (!(source.id in sources)) return { body: drawn(files, '', fields, sources), warnings: [`${source.label} shows nothing: the feature that offers it is off.`] };
  const warnings = sources[source.id] === undefined ? [`${source.label} has nothing to show here.`] : [];
  return { body: drawn(files, layout, fields, sources), warnings };
}

/**
 * A whole HTML page holding a drawn page, as renderDocument makes one for a document: the same
 * policy, the bundle's stylesheet and then its pages' stylesheet. `fonts` is where its policy lets
 * fonts load from (documentPolicy in ./render).
 */
export function pageHtml(body: string, title: string, bundle: Bundle, fonts = 'data:'): string {
  return `<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="${documentPolicy(fonts, !!bundle.version)}"><meta charset="utf-8"><title>${Mustache.escape(title)}</title><style>${bundle.css}</style><style>${pageFiles(bundle).css}</style></head><body>${body}</body></html>`;
}

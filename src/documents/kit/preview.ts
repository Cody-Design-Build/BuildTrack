// Writes the kit's preview.html: one file that draws every sample with the kit's templates, opened
// straight from disk. It holds the Mustache engine, the templates, the stylesheet with its fonts as
// data: addresses, and the samples, under a policy that allows no eval and no requests. Its script
// (preview-page.js) can also read a folder the person picks, so it draws their edits.
import engine from 'mustache/mustache.min.js?raw';
import page from './preview-page.js?raw';
import style from './preview.css?raw';
import type { DocumentKind } from '../../core/documents/kinds';
import { documentView } from '../view';
import { documentPolicy } from '../render';
import { KIT, samplePath } from './layout';
import type { SampleDocument } from './samples';

/** No eval, no requests: inline scripts and styles, and data: fonts and images only. Its srcdoc frame inherits it. */
export const PREVIEW_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:";

export interface PreviewInput {
  company: string;
  kinds: Pick<DocumentKind, 'id' | 'label' | 'plural'>[];
  samples: SampleDocument[];
  /** The kit's text files (templates and stylesheet) by path. */
  text: Record<string, string>;
  /** The stylesheet's files by path in the kit, as data: addresses. */
  assets: Record<string, string>;
}

/** JSON that sits safely inside a <script> element: with no "<" at all, nothing in it can end or escape the element. */
const jsonInScript = (s: string) => s.replace(/</g, '\\u003c');
/** Code that sits safely inside a <script> element (it never ends a script inside a string). */
const codeInScript = (s: string) => {
  if (/<\/script/i.test(s)) throw new Error('preview: a script would end early');
  return s;
};
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function previewHtml({ company, kinds, samples, text, assets }: PreviewInput): string {
  const data = {
    company,
    paths: KIT,
    policy: documentPolicy('data:', true), // a company's own bundle's: its images and fonts written in as data:
    kinds,
    text,
    assets,
    samples: samples.map((s) => ({ id: s.id, kind: s.kind, about: s.about, file: samplePath(s), view: documentView(s.model) })),
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(company)} documents</title>
<style>${style}</style>
</head>
<body>
<div class="app">
<aside class="side">
<header class="brand"><h1>${escape(company)}</h1><p>Document preview</p></header>
<nav id="list" class="list" aria-label="Documents"></nav>
</aside>
<main class="main">
<div class="bar">
<div class="what"><strong id="doc-name"></strong><span id="doc-about"></span></div>
<div class="tools">
<div class="seg" role="group" aria-label="View"><button type="button" data-view="screen">Screen</button><button type="button" data-view="print">Print size</button></div>
<div class="seg" role="group" aria-label="Width" id="widths"><button type="button" data-width="1280">Desktop</button><button type="button" data-width="768">Tablet</button><button type="button" data-width="390">Phone</button></div>
<button type="button" id="data" aria-pressed="false">Data</button>
<button type="button" id="print">Print…</button>
<button type="button" id="folder" class="strong">Use my folder…</button>
</div>
</div>
<div class="source"><span id="source"></span><button type="button" id="back" hidden>Back to the kit as downloaded</button></div>
<div id="problems" class="problems" role="alert" hidden></div>
<div class="stage" id="stage">
<div class="paper" id="paper"><div class="frame" id="frame"><iframe id="doc" title="Document" sandbox="allow-same-origin allow-modals"></iframe><div id="breaks" class="breaks"></div></div></div>
<pre id="json" class="json" hidden></pre>
</div>
</main>
</div>
<input type="file" id="pick" webkitdirectory multiple hidden>
<script type="application/json" id="kit">${jsonInScript(JSON.stringify(data))}</script>
<script>${codeInScript(engine)}</script>
<script>${codeInScript(page)}</script>
</body>
</html>
`;
}

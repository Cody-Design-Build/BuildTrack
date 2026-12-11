// A document drawn from its template bundle (Standard unless given), sealed in a frame: the page
// renderDocument() makes, in an <iframe srcdoc> sandboxed without scripts, under the page's own
// policy (documentPolicy: nothing loads but fonts, and those only from the directory of the app's
// own origin that holds Inter's files). What a template holds can't run, navigate, reach the app's
// styles or session, or load anything but a font from there, which no script could read. The app
// reaches in (same origin, so it can) to fit the frame to the document, patch edits in place, match
// the app's light or dark mode, and tell the document the window's width. Printing prints a frame
// of its own (printDocument), so Print / PDF gives the same pages from any view. Allowing scripts
// here would hand a company's template the app's origin and session. The browser's own Print (its
// menu, the share sheet) prints the app's page instead, which holds a copy of the document only when
// its bundle may be drawn in the app (PrintCopy, drawableInApp). A company's own bundle
// (useDocumentBundle) has its images and fonts written in as data:, which its page's policy allows
// and nothing else.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DocumentModel } from '../core/documents/model';
import { documentBody, renderDocument, type Bundle } from '../documents/render';
import { withFiles } from '../documents/inline';
import { STANDARD } from '../documents/standard';
import { useLookState } from '../appearance';

/** The whole guard: same origin so the app can reach in, modals so the frame can print, nothing else. */
export const DOCUMENT_SANDBOX = 'allow-same-origin allow-modals';

/**
 * Inter's files, the very ones the app's own stylesheet loads (so the browser has the ones the app
 * uses already), by the path Standard's stylesheet names (fonts/<file>), as full URLs.
 */
export const INTER: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob('/node_modules/@fontsource-variable/inter/files/inter-*-wght-normal.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>)
    .map(([path, url]) => [`fonts/${path.split('/').pop()}`, new URL(url, location.href).href]),
);

/** The one directory they're all in: the only place a document's page may load anything from. */
export const FONTS = (() => {
  const dirs = [...new Set(Object.values(INTER).map((url) => url.slice(0, url.lastIndexOf('/') + 1)))];
  if (dirs.length !== 1) throw new Error(`Inter's files should be in one directory, not ${dirs.join(', ')}`);
  return dirs[0];
})();

/** Standard, its fonts the app's own: each subset loads only when a document uses it (its unicode-range). */
export const SCREEN = withFiles(STANDARD, INTER).bundle;

/**
 * Puts `to`'s children into `from`, changing only what differs, so an edit restyles and repaints
 * only the text it touched and the frame never goes blank.
 */
function patch(from: Node, to: Node) {
  const old = [...from.childNodes];
  const next = [...to.childNodes];
  next.forEach((n, i) => {
    const o = old[i];
    if (!o) from.appendChild(n);
    else if (o.nodeName !== n.nodeName) from.replaceChild(n, o);
    else if (n.nodeType !== Node.ELEMENT_NODE) {
      if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
    } else {
      const [oe, ne] = [o as Element, n as Element];
      for (const { name } of [...oe.attributes]) if (!ne.hasAttribute(name)) oe.removeAttribute(name);
      for (const { name, value } of [...ne.attributes]) if (oe.getAttribute(name) !== value) oe.setAttribute(name, value);
      patch(oe, ne);
    }
  });
  for (const o of old.slice(next.length)) o.remove();
}

/** Links in a template go nowhere on screen: the frame never navigates away from its document. */
function stayPut(doc: Document) {
  const stop = (e: Event) => (e.target as Element).closest?.('a[href]') && e.preventDefault();
  doc.addEventListener('click', stop);
  doc.addEventListener('auxclick', stop);
}

/**
 * The frame's colour scheme matches the app's, or Chrome paints an opaque backdrop behind the
 * paper; data-mode lets the template give the paper its edge in dark mode.
 */
function matchApp(frame: HTMLIFrameElement, doc: Document) {
  doc.documentElement.style.colorScheme = getComputedStyle(frame).colorScheme;
  doc.documentElement.dataset.mode = document.documentElement.dataset.mode ?? 'light';
}

let probe: HTMLElement | undefined;
/**
 * Tells the document the window's width: --bd-vw is the window's 1vw, which Standard's padding
 * scales with, as it did laid out in the page around it. The frame is narrower than the window
 * (from 641 px on, where the page has gutters), so its own 1vw would make the paper's padding
 * thinner. Up to 640 px the frame is as wide as the window, so Standard's phone layout
 * (max-width: 560px) needs nothing.
 */
function matchWindow(doc: Document) {
  if (!probe) {
    probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position: fixed; left: 0; top: 0; width: 100vw; height: 0; visibility: hidden; pointer-events: none';
    document.body.append(probe);
  }
  doc.documentElement.style.setProperty('--bd-vw', `${probe.getBoundingClientRect().width / 100}px`);
}

/** A page drawn already (src/documents/pages.ts): its body, and the whole HTML page for it given where fonts load from. */
export interface FramedPage {
  body: string;
  html(fonts: string): string;
}

/**
 * A document on a page, or a page (`page`, drawn with the bundle already). `title` names the frame
 * for assistive technology and proofs; `onKeyDown` hears keys pressed inside it (the page's own
 * shortcuts, like Print).
 */
export function DocumentFrame({ model, page, title, bundle, onKeyDown }: { model?: DocumentModel; page?: FramedPage; title: string; bundle?: Bundle; onKeyDown?: (e: KeyboardEvent) => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const base = bundle ?? SCREEN;
  const drawn = useRef('');
  const drawnTitle = useRef('');
  const latest = useRef({ model, page, title });
  latest.current = { model, page, title };
  /** The body for what's shown now, and the whole page for it. */
  const bodyOf = (now: Pick<typeof latest.current, 'model' | 'page'>) => (now.page ? now.page.body : documentBody(now.model!, base));
  const htmlOf = (now: Pick<typeof latest.current, 'model' | 'page'>) => (now.page ? now.page.html(FONTS) : renderDocument(now.model!, base, FONTS));
  const [doc, setDoc] = useState<Document>();
  const look = useLookState();
  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  // A page brings its own stylesheet, so a page that becomes a document (or the reverse) writes the frame anew.
  const kind = page ? 'page' : 'document';

  // A new bundle writes the frame anew; everything after patches it.
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    setDoc(undefined);
    let fit: ResizeObserver | undefined;
    frame.style.visibility = 'hidden'; // until it matches the app, so it never flashes white
    const loaded = () => {
      const d = frame.contentDocument;
      if (!d) return;
      matchApp(frame, d);
      matchWindow(d);
      // Room for the paper's shadow, into the page's gutters (the frame's negative margins give it
      // back), and never a scrollbar: the frame is as tall as its document.
      Object.assign(d.documentElement.style, { padding: '20px 8px 16px', overflow: 'hidden' });
      stayPut(d);
      d.addEventListener('keydown', (e) => keys.current?.(e));
      fit = new ResizeObserver(() => (frame.style.height = `${d.documentElement.getBoundingClientRect().height}px`));
      fit.observe(d.documentElement);
      frame.style.visibility = '';
      setDoc(d);
    };
    frame.addEventListener('load', loaded);
    frame.srcdoc = htmlOf(latest.current);
    drawn.current = bodyOf(latest.current);
    drawnTitle.current = latest.current.title;
    return () => {
      frame.removeEventListener('load', loaded);
      fit?.disconnect();
    };
  }, [base, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Before the browser paints, so an edit shows in the same frame as the rest of the page.
  // Switching to a different document replaces the body whole so Chromium repaints the entire
  // paper box (including subpixel glyph edges along the left margin) cleanly.
  useLayoutEffect(() => {
    if (!doc) return;
    const body = bodyOf({ model, page });
    if (body === drawn.current) return;
    drawn.current = body;
    const next = doc.createElement('body');
    next.innerHTML = body;
    if (drawnTitle.current !== title) {
      drawnTitle.current = title;
      doc.body.replaceChildren(...next.childNodes);
    } else {
      patch(doc.body, next);
    }
  }, [doc, base, model, page, title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (doc && ref.current) matchApp(ref.current, doc);
  }, [doc, look]);

  useEffect(() => {
    if (!doc) return;
    const resized = () => matchWindow(doc);
    addEventListener('resize', resized);
    return () => removeEventListener('resize', resized);
  }, [doc]);

  // Drawn under whatever sits above it (inside an `isolate` parent), so the band its shadow
  // reaches into stays clickable.
  return <iframe ref={ref} title={title} sandbox={DOCUMENT_SANDBOX} className="relative -z-10 -mx-2 -mt-5 -mb-4 block w-[calc(100%+16px)] border-0" />;
}

/**
 * Whether a bundle's HTML may be put in the app's own page, outside any frame: only the built-in
 * Standard, code shipped with the app. Any other bundle is a company's template, untrusted: in the
 * app's page its inline handlers would run with the app's origin and session, so it stays in its
 * sandboxed frame and the browser's own Print can't print it (PrintCopy).
 */
export function drawableInApp(bundle: Bundle): boolean {
  return bundle === SCREEN;
}

/**
 * The copy of a document that the browser's own Print prints (from its menu or the share sheet,
 * where no key handler runs; the app's CSS shows it alone in print and hides it on screen): the
 * page Print / PDF prints, in a shadow root so the bundle's styles and the app's never meet. Kept
 * on the page and up to date while hidden, as the printed copy always was, rather than made on
 * `beforeprint`: a print can't wait for it, and not every way to print (the iOS share sheet) is
 * known to send it first. A bundle not drawableInApp prints a page that says to use Print / PDF.
 */
export function PrintCopy({ model, bundle = SCREEN }: { model: DocumentModel; bundle?: Bundle }) {
  const ref = useRef<HTMLDivElement>(null);
  const drawn = useRef('');
  const allowed = drawableInApp(bundle);

  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || !allowed) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    // The host stands for the page's <html> (Standard's reset styles :host as it does html), a
    // <body> inside it for its body, and nothing of the app's page is inherited. A page's body
    // background fills the page rather than its box, so here the app's print CSS paints it.
    style.textContent = `@layer bt-host { :host { all: initial; } }\n${bundle.css}\nbody { background: none !important; }`;
    root.replaceChildren(style, document.createElement('body'));
    drawn.current = '';
  }, [bundle, allowed]);

  // No one sees this copy until they print, so an edit redraws it when the browser is idle, never
  // in the edit's own frame, and at once if printing starts first.
  useEffect(() => {
    const body = ref.current?.shadowRoot?.querySelector('body');
    if (!body || !allowed) return;
    const draw = () => {
      const html = documentBody(model, bundle);
      if (html === drawn.current) return;
      drawn.current = html;
      body.innerHTML = html;
    };
    const idle = 'requestIdleCallback' in window; // not in Safari
    const later = idle ? requestIdleCallback(draw, { timeout: 1000 }) : window.setTimeout(draw, 50);
    addEventListener('beforeprint', draw);
    return () => {
      if (idle) cancelIdleCallback(later);
      else window.clearTimeout(later);
      removeEventListener('beforeprint', draw);
    };
  }, [model, bundle, allowed]);

  // Keyed, so the note never reuses a host that holds a copy.
  return createPortal(
    allowed
      ? <div key="copy" ref={ref} className="doc-print" />
      : <div key="note" className="doc-print doc-print-note"><p>To print this document, use Download PDF or Print on its page.</p></div>,
    document.body,
  );
}

let printing: HTMLIFrameElement | undefined;
/**
 * Prints a document: its page in a frame of its own, off screen, which prints itself once its fonts
 * have loaded. `title` becomes the PDF's suggested file name. If a font it needs doesn't load, it
 * doesn't print and says so: in another font its lines and pages would break differently.
 */
export const printDocument = (model: DocumentModel, title: string, bundle: Bundle = SCREEN) => printPage(renderDocument(model, bundle, FONTS), title);

/**
 * Prints a whole page drawn from a bundle (renderDocument's, or a package's: packageHtml in
 * src/documents/assemble.ts), its fonts loading from FONTS, in the same sealed frame. The frame is
 * named after `title` too, and stays until the next print or until printing ends.
 */
export async function printPage(html: string, title: string) {
  printing?.remove();
  const frame = (printing = document.createElement('iframe'));
  frame.setAttribute('sandbox', DOCUMENT_SANDBOX);
  frame.setAttribute('aria-hidden', 'true');
  frame.title = title;
  frame.tabIndex = -1;
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '816px', height: '1056px', border: '0' });
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  await loaded;
  const doc = frame.contentDocument!;
  doc.title = title;
  void doc.body.offsetHeight; // lay it out, so the fonts it uses start loading
  await doc.fonts.ready;
  if ([...doc.fonts].some((f) => f.status === 'error')) {
    frame.remove();
    throw new Error("The document's font didn't load, so it wasn't printed: in another font its lines and pages would break differently. Check your connection (or reload, if BuildTrack was just updated) and try again.");
  }
  frame.contentWindow!.addEventListener('afterprint', () => frame.remove(), { once: true });
  frame.contentWindow!.print();
}

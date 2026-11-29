// A document drawn from its template bundle (Standard unless given), sealed in a frame: the page
// renderDocument() makes, in an <iframe srcdoc> sandboxed without scripts, under the page's own
// policy (DOCUMENT_POLICY: nothing loads from any address). What a template holds can't run, load,
// navigate, or reach the app's styles or session. The app reaches in (same origin, so it can) to
// fit the frame to the document, patch edits in place, and match the app's light or dark mode.
// Printing prints a frame of its own (printDocument), so Print / PDF gives the same pages from any
// view. Allowing scripts here would hand a company's template the app's origin and session.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DocumentModel } from '../core/documents/model';
import { documentBody, renderDocument, type Bundle } from '../documents/render';
import { inlineBundle } from '../documents/inline';
import { STANDARD } from '../documents/standard';
import { useLookState } from '../appearance';

/** The whole guard: same origin so the app can reach in, modals so the frame can print, nothing else. */
export const DOCUMENT_SANDBOX = 'allow-same-origin allow-modals';

/** Inter's files as the app ships them, by the path Standard's stylesheet names (fonts/<file>). */
const INTER = Object.fromEntries(
  Object.entries(import.meta.glob('/node_modules/@fontsource-variable/inter/files/inter-*-wght-normal.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>)
    .map(([path, url]) => [`fonts/${path.split('/').pop()}`, url]),
);

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

let standard: Promise<Bundle> | undefined;
/**
 * Standard with Inter written in as data: URLs, read once from the files the app already ships
 * (so from the browser's cache). Without them it still draws, in a fallback font, and tries again
 * next time.
 */
function standardBundle(): Promise<Bundle> {
  standard ??= inlineBundle(STANDARD, async (path) => INTER[path] && dataUrl(await (await fetch(INTER[path])).blob())).then(
    ({ bundle }) => bundle,
    () => {
      standard = undefined;
      return STANDARD;
    },
  );
  return standard;
}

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

/**
 * A document on a page. `title` names the frame for assistive technology and proofs; `onKeyDown`
 * hears keys pressed inside it (the page's own shortcuts, like Print).
 */
export function DocumentFrame({ model, title, bundle, onKeyDown }: { model: DocumentModel; title: string; bundle?: Bundle; onKeyDown?: (e: KeyboardEvent) => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [base, setBase] = useState<Bundle | undefined>(bundle);
  const [doc, setDoc] = useState<Document>();
  const look = useLookState();
  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  const latest = useRef(model);
  latest.current = model;
  const drawn = useRef('');

  useEffect(() => {
    let live = true;
    if (bundle) setBase(bundle);
    else void standardBundle().then((b) => live && setBase(b));
    return () => {
      live = false;
    };
  }, [bundle]);

  // A new bundle writes the frame anew; everything after patches it.
  useEffect(() => {
    const frame = ref.current;
    if (!base || !frame) return;
    setDoc(undefined);
    let fit: ResizeObserver | undefined;
    frame.style.visibility = 'hidden'; // until it matches the app, so it never flashes white
    const loaded = () => {
      const d = frame.contentDocument;
      if (!d) return;
      matchApp(frame, d);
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
    frame.srcdoc = renderDocument(latest.current, base);
    drawn.current = documentBody(latest.current, base);
    return () => {
      frame.removeEventListener('load', loaded);
      fit?.disconnect();
    };
  }, [base]);

  // Before the browser paints, so an edit shows in the same frame as the rest of the page.
  useLayoutEffect(() => {
    if (!doc || !base) return;
    const body = documentBody(model, base);
    if (body === drawn.current) return;
    drawn.current = body;
    const next = doc.createElement('body');
    next.innerHTML = body;
    patch(doc.body, next);
  }, [doc, base, model]);

  useEffect(() => {
    if (doc && ref.current) matchApp(ref.current, doc);
  }, [doc, look]);

  // Drawn under whatever sits above it (inside an `isolate` parent), so the band its shadow
  // reaches into stays clickable.
  return <iframe ref={ref} title={title} sandbox={DOCUMENT_SANDBOX} className="relative -z-10 -mx-2 -mt-5 -mb-4 block w-[calc(100%+16px)] border-0" />;
}

let printing: HTMLIFrameElement | undefined;
/**
 * Prints a document: its page in a frame of its own, off screen, which prints itself. `title`
 * becomes the PDF's suggested file name.
 */
export async function printDocument(model: DocumentModel, title: string) {
  const base = await standardBundle();
  printing?.remove();
  const frame = (printing = document.createElement('iframe'));
  frame.setAttribute('sandbox', DOCUMENT_SANDBOX);
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '816px', height: '1056px', border: '0' });
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = renderDocument(model, base);
  document.body.append(frame);
  await loaded;
  const doc = frame.contentDocument!;
  doc.title = title;
  void doc.body.offsetHeight; // lay it out, so the fonts it uses start loading
  await doc.fonts.ready;
  frame.contentWindow!.addEventListener('afterprint', () => frame.remove(), { once: true });
  frame.contentWindow!.print();
}

// Download PDF on a document's page (`recordActions`): the file the server makes, the same one an
// agent's download_pdf gets, saved under the document's name. Its menu lists the ways to download
// this kind of document (the document alone, then a package from each of its kind's layouts: the
// company's document templates', else Standard's, src/core/documents/package.ts) and Print. With no
// server (local, a preview, the demo) there is no PDF function and nothing for one to read, so the
// button is Print / PDF: the browser's own print dialog, which can save a PDF. A layout there prints
// the package's documents and pages in one sealed frame (./printLayout.ts), without job files or
// page numbers, and the menu says so. Customize… makes a draft package from the kind's first layout
// (or of the document alone when its kind has none) and opens its package page (./PackagePage.tsx).
//
// `npm run dev:pdf` is the exception, for development only: the browser keeps its sample data, and
// /api/pdf is the real function on a fake database holding the same (scripts/dev-pdf.ts, served by
// vite.config.ts). The switch also needs Vite's dev server (import.meta.env.DEV), so no build has it.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, Download, ListPlus, Printer } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Modal } from '../../components/Layout';
import { useDocumentOnPage, usePrintDocument } from '../../components/DocPage';
import { useStoreOf } from '../../store';
import { uid } from '../../model';
import { cloud, currentCompany, savedOrWhyNot } from '../../cloud';
import { documentOf, documentRefs, pdfChoices, type PdfChoice } from '../../core/documents/kinds';
import { dataSources } from '../../core/documents/data';
import { layoutsFor, type Layout } from '../../core/documents/package';
import { askPdf, PdfFailure, type PdfAsk } from '../../documents/pdf-client';
import type { PdfReply } from '../../agent/sdk';
import { sendable } from '../../core/documents/sent';
import { documentKinds, fileUses, usePlugins } from '../registry';
import { SentBar, type Offer } from './SentBar';
import type { DocumentsDb } from './types';

/** Development against the fake database (`vite --mode pdf`), only in the dev server. */
const DEV_PDF = import.meta.env.DEV && import.meta.env.MODE === 'pdf';
/** Whether there's a PDF function to ask: connected, or developing against the fake database. */
export const hasPdfServer = () => !!cloud || DEV_PDF;

/** Who is asking: the session's token (the harness signs in whoever asks). */
async function token(): Promise<string> {
  if (!cloud) return 'dev';
  const { data } = await cloud.auth.getSession();
  if (!data.session) throw new PdfFailure('Sign in again to download a PDF.');
  return data.session.access_token;
}

/**
 * Asks the PDF function for the PDF, which it stores in the company's files, and returns its reply
 * (a link and the stored file's id). Edits still waiting to be saved go first, and if they can't be
 * saved no PDF is asked for: the server draws what the database holds.
 */
export async function makePdf(ask: PdfAsk): Promise<PdfReply> {
  // (developing against the fake database there's no database to save to: it holds the sample data)
  const unsaved = cloud ? await savedOrWhyNot() : '';
  if (unsaved) throw new PdfFailure(`Your latest changes aren't saved yet, so the PDF would be missing them. ${unsaved}`);
  return askPdf(ask, { authorization: `Bearer ${await token()}`, 'x-buildtrack-company': currentCompany() ?? '' });
}

/**
 * Asks for the PDF (makePdf) and hands its link to the browser, which saves it (the link says to, and under
 * which name) without leaving the page.
 */
export async function download(ask: PdfAsk): Promise<PdfReply> {
  const reply = await makePdf(ask);
  const link = window.document.createElement('a');
  link.href = reply.url;
  link.rel = 'noopener';
  link.hidden = true;
  window.document.body.append(link); // some browsers follow only a link that is on the page
  link.click();
  link.remove();
  return reply;
}

type Problem = { title: string; text: string };
type Notes = { title: string; warnings: string[] };

export function DownloadPdf({ collection, id }: { collection: string; id: string }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const navigate = useNavigate();
  const plugins = usePlugins();
  const kinds = documentKinds(plugins);
  const print = usePrintDocument();
  const onPage = useDocumentOnPage();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [notes, setNotes] = useState<Notes>();
  const [offer, setOffer] = useState<Offer>();
  const found = documentOf(db, kinds, collection, id);
  if (!found || !print) return null;
  /** After a download or print, offer to mark what was sent as sent, for kinds that change when sent (not bills). */
  const offerSent = (layout?: Layout, reply?: PdfReply) => {
    if (!sendable(found.kind)) return;
    const doc = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id);
    if (doc) setOffer({ doc, layout, reply });
  };
  const printDoc = () => {
    print();
    offerSent();
  };
  const server = hasPdfServer();
  // a company's own layouts once its templates have loaded (Standard's at once when none is active)
  const layouts = onPage?.bundle ? layoutsFor(onPage.bundle, found.kind.id) : [];
  const choices = pdfChoices(found.kind, layouts);
  const packages = choices.filter((c) => c.layout);

  /** Downloads a choice from the server, or with none prints it here. */
  const take = (choice: PdfChoice) => {
    const layout = layouts.find((l) => l.name === choice.layout);
    if (!server && !layout) return printDoc();
    setBusy(true);
    const done = server
      ? download({ document: { kind: found.kind.id, id }, ...(layout ? { layout: layout.name } : {}) }).then((reply) => {
        if (reply.warnings?.length) setNotes({ title: `${reply.name.replace(/\.pdf$/, '')}: notes`, warnings: reply.warnings });
        offerSent(layout, reply);
      })
      : import('./printLayout').then(async ({ printLayout }) => {
        const ref = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id)!;
        const warnings = await printLayout(db, kinds, dataSources(plugins), ref, layout!, onPage!.bundle!);
        if (warnings.length) setNotes({ title: `${ref.name} - ${layout!.label}: notes`, warnings });
        offerSent(layout);
      });
    done
      .catch((e: unknown) => setProblem({ title: server ? "The PDF couldn't be made" : "It couldn't be printed", text: e instanceof Error ? e.message : String(e) }))
      .finally(() => setBusy(false));
  };

  /** A draft package about this document, from its kind's first layout, opened on its page. */
  const customize = () => {
    setBusy(true);
    import('./packages')
      .then(({ customize: make }) => {
        const ref = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id)!;
        const pkg = uid('pk');
        const at = new Date().toISOString();
        update((d) => make(d, { kinds, sources: dataSources(plugins), files: fileUses(d) }, ref, layouts[0], pkg, at));
        navigate(`/packages/${pkg}`);
      })
      .catch((e: unknown) => setProblem({ title: "The package couldn't be made", text: e instanceof Error ? e.message : String(e) }))
      .finally(() => setBusy(false));
  };

  const dialogs = (
    <>
      {problem && (
        <Modal title={problem.title} onClose={() => setProblem(undefined)}>
          <p role="alert" className="text-sm">{problem.text}</p>
          {server && <p className="text-sm text-muted-foreground">You can print the document instead, and save it as a PDF from the print dialog.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setProblem(undefined)}>Close</button>
            {server && <button type="button" className="btn primary" onClick={() => { setProblem(undefined); print(); }}><Printer size={14} /> Print instead</button>}
          </div>
        </Modal>
      )}
      {notes && (
        <Modal title={notes.title} onClose={() => setNotes(undefined)}>
          <ul aria-label="Notes" className="list-disc space-y-1 pl-5 text-sm">
            {notes.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
          <div className="flex justify-end">
            <button type="button" className="btn" onClick={() => setNotes(undefined)}>Close</button>
          </div>
        </Modal>
      )}
    </>
  );

  const Icon = server ? Download : Printer;
  return (
    <>
      <span className="btn-split">
        {server
          ? <button type="button" className="btn" disabled={busy} onClick={() => take(choices[0])}><Download size={14} /> {busy ? 'Making PDF…' : 'Download PDF'}</button>
          : <button type="button" className="btn" onClick={printDoc}><Printer size={14} /> Print / PDF</button>}
        {/* In the phone's actions menu, which is a list already, the other ways are rows of it. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="btn icon-only not-in-menu" aria-label={server ? 'More ways to download or print' : 'More ways to print'}><ChevronDown size={14} /></button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {(server || packages.length > 0) && choices.map((c) => (
              <DropdownMenuItem key={c.id} disabled={busy} onSelect={() => take(c)}><Icon /> {c.label}</DropdownMenuItem>
            ))}
            <DropdownMenuItem disabled={busy || !onPage?.bundle} onSelect={customize}><ListPlus /> Customize…</DropdownMenuItem>
            {server ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={print}><Printer /> Print</DropdownMenuItem>
              </>
            ) : packages.length > 0 && <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">Printed here, a package leaves out job files and page numbers. A downloaded PDF has them.</DropdownMenuLabel>}
          </DropdownMenuContent>
        </DropdownMenu>
        {packages.map((c) => <button key={c.id} type="button" className="btn only-in-menu" disabled={busy} onClick={() => take(c)}><Icon size={14} /> {c.label}</button>)}
        {server && <button type="button" className="btn only-in-menu" onClick={print}><Printer size={14} /> Print</button>}
        <button type="button" className="btn only-in-menu" disabled={busy || !onPage?.bundle} onClick={customize}><ListPlus size={14} /> Customize…</button>
      </span>
      {dialogs}
      {offer && <SentBar key={`${offer.doc.id}:${offer.layout?.name ?? ''}`} offer={offer} bundle={onPage?.bundle} onClose={() => setOffer(undefined)} />}
    </>
  );
}

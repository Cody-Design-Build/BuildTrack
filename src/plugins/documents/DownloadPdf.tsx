// Header PDF entry point (`recordActions`) + shared PDF download helpers (`makePdf`, `download`,
// `hasPdfServer`). When the user is already on the Document tab, DocumentWorkspace owns Download
// PDF, Print, and inline Packet customization in one unified interface so the header doesn't
// duplicate those controls. On other tabs, production shows a single "PDF / Customize" button that
// jumps straight to the Document workspace; local mode keeps "Print / PDF" for instant browser print.
import { useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { useDocumentOnPage, usePrintDocument } from '../../components/DocPage';
import { useStoreOf } from '../../store';
import { cloud, currentCompany, savedOrWhyNot } from '../../cloud';
import { documentOf, documentRefs } from '../../core/documents/kinds';
import { askPdf, PdfFailure, type PdfAsk } from '../../documents/pdf-client';
import type { PdfReply } from '../../agent/sdk';
import { sendable } from '../../core/documents/sent';
import { documentKinds, usePlugins } from '../registry';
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

export function DownloadPdf({ collection, id }: { collection: string; id: string }) {
  const { db } = useStoreOf<DocumentsDb>();
  const plugins = usePlugins();
  const kinds = documentKinds(plugins);
  const print = usePrintDocument();
  const onPage = useDocumentOnPage();
  const [offer, setOffer] = useState<Offer>();
  const found = documentOf(db, kinds, collection, id);
  if (!found || !print || !onPage) return null;

  // Inside the Document tab, DocumentWorkspace owns Download PDF, Print, and Customize packet.
  if (onPage.view === 'document') return null;

  const server = hasPdfServer();
  if (server) {
    return (
      <button type="button" className="btn" onClick={onPage.openDocument}>
        <Download size={14} /> PDF / Customize
      </button>
    );
  }

  const printDoc = () => {
    print();
    if (!sendable(found.kind)) return;
    const doc = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id);
    if (doc) setOffer({ doc });
  };

  return (
    <>
      <button type="button" className="btn" onClick={printDoc}>
        <Printer size={14} /> Print / PDF
      </button>
      {offer && <SentBar key={offer.doc.id} offer={offer} bundle={onPage.bundle} onClose={() => setOffer(undefined)} />}
    </>
  );
}

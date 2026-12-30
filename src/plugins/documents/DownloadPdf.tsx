// Header PDF entry point (`recordActions`) + shared PDF download helpers (`makePdf`, `download`,
// `hasPdfServer`). When the user is already on the Document tab, DocumentWorkspace owns Download
// PDF, Print, and inline Packet customization in one unified interface so the header doesn't
// duplicate those controls. On other tabs, production shows a single "PDF / Customize" button that
// jumps straight to the Document workspace; local mode keeps "Print / PDF" for instant browser print.
import { Download, Printer } from 'lucide-react';
import { useDocumentOnPage, usePrintDocument } from '../../components/DocPage';
import { useStoreOf } from '../../store';
import { cloud, currentCompany, savedOrWhyNot } from '../../cloud';
import { documentOf } from '../../core/documents/kinds';
import { askPdf, PdfFailure, type PdfAsk } from '../../documents/pdf-client';
import type { PdfReply } from '../../agent/sdk';
import { documentKinds, usePlugins } from '../registry';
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

const previews = new WeakMap<DocumentsDb, { key: string; expires: number; request: Promise<PdfReply> }>();

// One request per immutable workspace revision. Signed links expire after ten minutes.
export function workspacePdf(ask: PdfAsk, db: DocumentsDb) {
  const key = JSON.stringify([currentCompany(), ask]);
  const cached = previews.get(db);
  if (cached?.key === key && cached.expires > Date.now()) return cached.request;
  const request = makePdf(ask).catch(error => {
    if (previews.get(db)?.request === request) previews.delete(db);
    throw error;
  });
  previews.set(db, { key, expires: Date.now() + 9 * 60_000, request });
  return request;
}

/**
 * Asks for the PDF (makePdf) and hands its link to the browser, which saves it (the link says to, and under
 * which name) without leaving the page.
 */
export async function download(ask: PdfAsk, db?: DocumentsDb): Promise<PdfReply> {
  const reply = await (db ? workspacePdf(ask, db) : makePdf(ask));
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
  const found = documentOf(db, kinds, collection, id);
  if (!found || !print || !onPage) return null;

  // Inside the Document tab, DocumentWorkspace owns Download PDF, Print, and Customize packet.
  if (onPage.view === 'document') return null;

  const server = hasPdfServer();
  if (server && ['budgets', 'invoices', 'bills'].includes(collection)) return null;
  if (server) {
    return (
      <button type="button" className="btn" onClick={onPage.openDocument}>
        <Download size={14} /> PDF / Customize
      </button>
    );
  }

  return (
    <button type="button" className="btn" onClick={print}>
      <Printer size={14} /> Print / PDF
    </button>
  );
}

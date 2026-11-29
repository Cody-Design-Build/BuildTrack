// Download PDF on a document's page (`recordActions`): the file the server makes, the same one an
// agent's download_pdf gets, saved under the document's name. Its menu lists the ways to download
// this kind of document and Print. With no server (local, a preview, the demo) there is no PDF
// function and nothing for one to read, so the button is Print / PDF: the browser's own print
// dialog, which can save a PDF.
//
// `npm run dev:pdf` is the exception, for development only: the browser keeps its sample data, and
// /api/pdf is the real function on a fake database holding the same (scripts/dev-pdf.ts, served by
// vite.config.ts). The switch also needs Vite's dev server (import.meta.env.DEV), so no build has it.
import { useState } from 'react';
import { ChevronDown, Download, Printer } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Modal } from '../../components/Layout';
import { usePrintDocument } from '../../components/DocPage';
import { useStore } from '../../store';
import { cloud, currentCompany, savedOrWhyNot } from '../../cloud';
import { documentOf, pdfChoices } from '../../core/documents/kinds';
import { askPdf, PdfFailure } from '../../documents/pdf-client';
import { documentKinds, usePlugins } from '../registry';

/** Development against the fake database (`vite --mode pdf`), only in the dev server. */
const DEV_PDF = import.meta.env.DEV && import.meta.env.MODE === 'pdf';

/** Who is asking: the session's token (the harness signs in whoever asks). */
async function token(): Promise<string> {
  if (!cloud) return 'dev';
  const { data } = await cloud.auth.getSession();
  if (!data.session) throw new PdfFailure('Sign in again to download a PDF.');
  return data.session.access_token;
}

/**
 * Asks for the PDF and hands its link to the browser, which saves it (the link says to, and under
 * which name) without leaving the page. Edits still waiting to be saved go first, and if they
 * can't be saved no PDF is asked for: the server draws what the database holds.
 */
async function download(document: { kind: string; id: string }) {
  const unsaved = await savedOrWhyNot();
  if (unsaved) throw new PdfFailure(`Your latest changes aren't saved yet, so the PDF would be missing them. ${unsaved}`);
  const reply = await askPdf(document, { authorization: `Bearer ${await token()}`, 'x-buildtrack-company': currentCompany() ?? '' });
  const link = window.document.createElement('a');
  link.href = reply.url;
  link.rel = 'noopener';
  link.hidden = true;
  window.document.body.append(link); // some browsers follow only a link that is on the page
  link.click();
  link.remove();
}

export function DownloadPdf({ collection, id }: { collection: string; id: string }) {
  const { db } = useStore();
  const kinds = documentKinds(usePlugins());
  const print = usePrintDocument();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const found = documentOf(db, kinds, collection, id);
  if (!found || !print) return null;
  if (!cloud && !DEV_PDF) return <button type="button" className="btn" onClick={print}><Printer size={14} /> Print / PDF</button>;

  const start = () => {
    setBusy(true);
    download({ kind: found.kind.id, id })
      .catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <span className="btn-split">
        <button type="button" className="btn" disabled={busy} onClick={start}><Download size={14} /> {busy ? 'Making PDF…' : 'Download PDF'}</button>
        {/* In the phone's actions menu, which is a list already, the other ways are rows of it. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="btn icon-only not-in-menu" aria-label="More ways to download or print"><ChevronDown size={14} /></button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {pdfChoices(found.kind).map((c) => (
              <DropdownMenuItem key={c.id} disabled={busy} onSelect={start}><Download /> {c.label}</DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={print}><Printer /> Print</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button type="button" className="btn only-in-menu" onClick={print}><Printer size={14} /> Print</button>
      </span>
      {problem && (
        <Modal title="The PDF couldn't be made" onClose={() => setProblem('')}>
          <p role="alert" className="text-sm">{problem}</p>
          <p className="text-sm text-muted-foreground">You can print the document instead, and save it as a PDF from the print dialog.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setProblem('')}>Close</button>
            <button type="button" className="btn primary" onClick={() => { setProblem(''); print(); }}><Printer size={14} /> Print instead</button>
          </div>
        </Modal>
      )}
    </>
  );
}

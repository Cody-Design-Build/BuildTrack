// Unified Document & Packet workspace rendered inside a document page's Document view.
// Shows the single US Letter document preview with document options, Download PDF / Print,
// and an inline "Customize packet" toggle that opens the full packet builder (parts, cover
// letters, written pages, job files/plans, recipients, Mark as sent, Share link, Download PDF)
// right in place without navigating away or spawning duplicate drafts.
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Download, Layers, Printer } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Modal } from '../../components/Layout';
import { useDocumentOnPage, usePrintDocument } from '../../components/DocPage';
import { useStoreOf } from '../../store';
import { plural, uid } from '../../model';
import { documentOf, documentRefs, pdfChoices, type PdfChoice } from '../../core/documents/kinds';
import { dataSources } from '../../core/documents/data';
import { layoutsFor, type Layout } from '../../core/documents/package';
import type { PdfReply } from '../../agent/sdk';
import { sendable } from '../../core/documents/sent';
import { documentKinds, fileUses, usePlugins } from '../registry';
import { download, hasPdfServer } from './DownloadPdf';
import { SentBar, type Offer } from './SentBar';
import type { DocumentsDb } from './types';

const PackageWorkbench = lazy(() => import('./PackagePage').then((m) => ({ default: m.PackageWorkbench })));

type Problem = { title: string; text: string };
type Notes = { title: string; warnings: string[] };

export function DocumentWorkspace({
  collection,
  id,
  documentOptions,
  paper,
}: {
  collection: string;
  id: string;
  documentOptions?: ReactNode;
  paper: ReactNode;
}) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const plugins = usePlugins();
  const kinds = documentKinds(plugins);
  const print = usePrintDocument();
  const onPage = useDocumentOnPage();
  const [customizing, setCustomizing] = useState(false);
  const [activePkgId, setActivePkgId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [notes, setNotes] = useState<Notes>();
  const [offer, setOffer] = useState<Offer>();

  useEffect(() => {
    setCustomizing(false);
    setActivePkgId(undefined);
    setOffer(undefined);
  }, [collection, id]);

  const found = documentOf(db, kinds, collection, id);
  if (!found || !print) {
    return (
      <div className="isolate">
        {documentOptions}
        {paper}
      </div>
    );
  }

  const server = hasPdfServer();
  const layouts = onPage?.bundle ? layoutsFor(onPage.bundle, found.kind.id) : [];
  const choices = pdfChoices(found.kind, layouts);
  const packages = choices.filter((c) => c.layout);

  // Reuse an existing draft packet for this document so customizing never spawns duplicates.
  const existingDraft = db.packages
    .filter((p) => p.status === 'Draft' && p.about?.kind === found.kind.id && p.about?.id === id)
    .sort((a, b) => b.updated.localeCompare(a.updated))[0];
  const activePkg = (activePkgId ? db.packages.find((p) => p.id === activePkgId) : undefined) ?? existingDraft;
  const draftPartsCount = existingDraft ? db.packageParts.filter((p) => p.packageId === existingDraft.id).length : 0;

  const offerSent = (layout?: Layout, reply?: PdfReply) => {
    if (!sendable(found.kind)) return;
    const doc = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id);
    if (doc) setOffer({ doc, layout, reply });
  };

  const printDoc = () => {
    print();
    offerSent();
  };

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

  const openCustomizer = () => {
    if (existingDraft) {
      setActivePkgId(existingDraft.id);
      setCustomizing(true);
      return;
    }
    setBusy(true);
    import('./packages')
      .then(({ customize: make }) => {
        const ref = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id)!;
        const pkgId = uid('pk');
        const at = new Date().toISOString();
        update((d) => make(d, { kinds, sources: dataSources(plugins), files: fileUses(d) }, ref, layouts[0], pkgId, at));
        setActivePkgId(pkgId);
        setCustomizing(true);
      })
      .catch((e: unknown) => setProblem({ title: "The packet couldn't be made", text: e instanceof Error ? e.message : String(e) }))
      .finally(() => setBusy(false));
  };

  if (customizing && activePkg) {
    return (
      <Suspense fallback={<p className="py-4 text-sm text-muted-foreground" role="status">Loading packet customizer…</p>}>
        <PackageWorkbench
          pkg={activePkg}
          embedded={{
            onExit: () => setCustomizing(false),
            documentOptions,
            onDeleted: () => {
              setCustomizing(false);
              setActivePkgId(undefined);
            },
          }}
        />
      </Suspense>
    );
  }

  const Icon = server ? Download : Printer;

  return (
    <div className="isolate">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {documentOptions && <div className="[&>div]:mb-0">{documentOptions}</div>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || !onPage?.bundle}
            onClick={openCustomizer}
          >
            <Layers size={14} />
            {existingDraft ? `Customize packet (${plural(draftPartsCount, 'part')})` : 'Customize packet'}
          </button>

          {server ? (
            <>
              <span className="btn-split">
                <button type="button" className="btn btn-sm primary" disabled={busy} onClick={() => take(choices[0])}>
                  <Download size={14} /> {busy ? 'Making PDF…' : 'Download PDF'}
                </button>
                {packages.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" className="btn btn-sm primary icon-only" aria-label="Download with layout">
                        <ChevronDown size={14} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {choices.map((c) => (
                        <DropdownMenuItem key={c.id} disabled={busy} onSelect={() => take(c)}>
                          <Icon /> {c.label}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={print}>
                        <Printer /> Print
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </span>
              {packages.length === 0 && (
                <button type="button" className="btn btn-sm" onClick={print}>
                  <Printer size={14} /> Print
                </button>
              )}
            </>
          ) : (
            <span className="btn-split">
              <button type="button" className="btn btn-sm primary" onClick={printDoc}>
                <Printer size={14} /> Print / PDF
              </button>
              {packages.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="btn btn-sm primary icon-only" aria-label="More ways to print">
                      <ChevronDown size={14} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {choices.map((c) => (
                      <DropdownMenuItem key={c.id} disabled={busy} onSelect={() => take(c)}>
                        <Icon /> {c.label}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">
                      Printed here, a package leaves out job files and page numbers. A downloaded PDF has them.
                    </DropdownMenuLabel>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </span>
          )}
        </div>
      </div>

      {paper}

      {problem && (
        <Modal title={problem.title} onClose={() => setProblem(undefined)}>
          <p role="alert" className="text-sm">{problem.text}</p>
          {server && <p className="text-sm text-muted-foreground">You can print the document instead, and save it as a PDF from the print dialog.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setProblem(undefined)}>Close</button>
            {server && (
              <button type="button" className="btn primary" onClick={() => { setProblem(undefined); print(); }}>
                <Printer size={14} /> Print instead
              </button>
            )}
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

      {offer && <SentBar key={`${offer.doc.id}:${offer.layout?.name ?? ''}`} offer={offer} bundle={onPage?.bundle} onClose={() => setOffer(undefined)} />}
    </div>
  );
}

import { PdfPreview, reviewPdf } from './PdfPreview';
import { PrepareContract } from './PrepareContract';
// Always-open 2-column Customize + Preview workspace rendered inside every document page's
// Document view (Proposals, Change Orders, Invoices, Vendor Bills, Bid Packages).
//
// When no Draft packet exists yet for this document, renders in virtual single-document mode
// with ZERO database writes on view. Any customization (adding a job
// document / data page / template page / file / written page, or picking a layout) lazily
// creates a Draft packet and applies the edit in one atomic store update, transitioning
// seamlessly into PackageWorkbench inline.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Printer } from 'lucide-react';
import { Modal } from '../../components/Layout';
import { useDocumentOnPage, usePrintDocument } from '../../components/DocPage';
import { isLinked, type StoredFile } from '../../data';
import { useStoreOf } from '../../store';
import { plural, uid } from '../../model';
import { describedAs } from '../../core/history/described';
import { documentOf, documentRefs } from '../../core/documents/kinds';
import { dataSources } from '../../core/documents/data';
import { layoutsFor, type PartSpec } from '../../core/documents/package';
import { documentKinds, fileUses, usePlugins, useSlot } from '../registry';
import { download, hasPdfServer } from './DownloadPdf';
import {
  buildPartOptions, ProposalChoice, proposalDefaults, proposalIndex,
  DisplayOptionsCard,
  PartsAddControls,
  PdfControls,
  validateWrittenPage,
  WrittenPageModal,
  type WrittenPageDraft,
} from './workspaceParts';
import type { PackageContext } from './packages';
import type { DocPackage, DocumentsDb } from './types';

const PackageWorkbench = lazy(() => import('./PackagePage').then((m) => ({ default: m.PackageWorkbench })));

type Problem = { title: string; text: string; canPrint?: boolean };
type Notes = { title: string; warnings: string[] };

export function DocumentWorkspace({
  status,
  onShare, signatureControls,
  collection,
  id,
  documentOptions,
  paper,
}: {
  onShare?: import('../sdk').PacketActions['onShare'];
  signatureControls?: import('../sdk').PacketActions['signatureControls'];
  status?: ReactNode;
  collection: string;
  id: string;
  documentOptions?: ReactNode;
  paper: ReactNode;
}) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const docKeyRef = useRef(`${collection}:${id}`);
  docKeyRef.current = `${collection}:${id}`;
  const plugins = usePlugins();
  const attachmentSources = useSlot('attachmentSources');
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const sources = useMemo(() => dataSources(plugins), [plugins]);
  const files = useMemo(() => fileUses(db), [db, plugins]); // eslint-disable-line react-hooks/exhaustive-deps
  const print = usePrintDocument();
  const onPage = useDocumentOnPage();

  const [activePkgId, setActivePkgId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [writtenModal, setWrittenModal] = useState<WrittenPageDraft | null>(null);
  const [problem, setProblem] = useState<Problem>();
  const [notes, setNotes] = useState<Notes>();

  useEffect(() => {
    setActivePkgId(undefined);
    setBusy(false);
    setWrittenModal(null);
    setProblem(undefined);
    setNotes(undefined);
  }, [collection, id]);

  const found = documentOf(db, kinds, collection, id);
  if (!found || !print) {
    return (
      <div className="isolate">
        {status}
        {documentOptions}
        {paper}
      </div>
    );
  }

  // Reuse an existing draft packet for this document, or keep a packet sent during this session visible.
  const existingDraft = db.packages
    .filter((p) => p.status === 'Draft' && p.about?.kind === found.kind.id && p.about?.id === id)
    .sort((a, b) => b.updated.localeCompare(a.updated))[0];
  const activePkg =
    (activePkgId
      ? db.packages.find((p) => p.id === activePkgId && p.about?.kind === found.kind.id && p.about?.id === id)
      : undefined) ?? existingDraft;

  if (activePkg) {
    return (
      <Suspense fallback={<p className="py-4 text-sm text-muted-foreground" role="status">Loading packet customizer…</p>}>
        <PackageWorkbench
          key={activePkg.id}
          pkg={activePkg}
          embedded={{
            status,
            onShare, signatureControls,
            documentOptions,
            onReset: () => setActivePkgId(undefined),
            onSent: (pkgId) => setActivePkgId(pkgId),
          }}
        />
      </Suspense>
    );
  }

  const server = hasPdfServer();
  const bundle = onPage?.bundle;
  const layouts = bundle ? layoutsFor(bundle, found.kind.id) : [];
  const ref = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id);

  const proposal = found.kind.id === 'proposal';
  const options = buildPartOptions({
    db,
    kinds,
    sources,
    files,
    bundle,
    jobId: found.record.jobId,
    attachmentSources,
    allow: (part: PartSpec) => {
      if (found.kind.id==='change-order' && 'page' in part && ['cover-letter','construction-agreement'].includes(part.page)) return false;
      if (proposal && proposalIndex(part, id) >= 0) return false;
      if ('document' in part && part.document !== 'this' && part.document.kind === found.kind.id && part.document.id === id) {
        return false;
      }
      if ('file' in part && isLinked(part.file.fileId)) return false;
      return true;
    },
  });

  const take = () => {
    if (!server) return print();
    const originKey = docKeyRef.current;
    setBusy(true);
    download({ document: { kind: found.kind.id, id } }, db)
      .then(reply => {
        if (docKeyRef.current === originKey && reply.warnings?.length) {
          setNotes({ title: reply.name, warnings: reply.warnings });
        }
      })
      .catch((e: unknown) => {
        if (docKeyRef.current === originKey) {
          setProblem({
            title: server ? "The PDF couldn't be made" : "It couldn't be printed",
            text: e instanceof Error ? e.message : String(e),
            canPrint: server,
          });
        }
      })
      .finally(() => {
        if (docKeyRef.current === originKey) setBusy(false);
      });
  };

  /** Lazily creates (or reuses an existing) Draft packet and applies a customization in ONE atomic store update. */
  const materializeAnd = (
    fn: (
      d: DocumentsDb,
      mod: typeof import('./packages'),
      ctx: PackageContext,
      pkgId: string,
      at: string,
      existing?: DocPackage,
    ) => DocumentsDb,
    errorTitle = "The packet couldn't be updated",
  ) => {
    if (!ref) return;
    const originKey = docKeyRef.current;
    setBusy(true);
    import('./packages')
      .then((mod) => {
        const fallbackPkgId = uid('pk');
        const at = new Date().toISOString();
        let resolvedId = fallbackPkgId;
        update((d) => {
          const docDb = d as DocumentsDb;
          const ctx: PackageContext = { kinds, sources, files: fileUses(docDb) };
          const existing = docDb.packages
            .filter((p) => p.status === 'Draft' && p.about?.kind === ref.kind && p.about?.id === ref.id)
            .sort((a, b) => b.updated.localeCompare(a.updated))[0];
          resolvedId = existing?.id ?? fallbackPkgId;
          return fn(docDb, mod, ctx, resolvedId, at, existing);
        });
        if (docKeyRef.current === originKey) setActivePkgId(resolvedId);
      })
      .catch((e: unknown) => {
        if (docKeyRef.current === originKey) {
          setProblem({ title: errorTitle, text: e instanceof Error ? e.message : String(e) });
        }
      })
      .finally(() => {
        if (docKeyRef.current === originKey) setBusy(false);
      });
  };

  const toggleDefault = (choice: number) => {
    materializeAnd((d, { customize, addPart, movePart, partsOf }, ctx, pkgId, at, existing) => {
      const base = existing ? d : customize(d, ctx, ref!, undefined, pkgId, at);
      const parts = partsOf(base, pkgId);
      const present = parts.find(p => proposalIndex(p.part, id) === choice);
      if (present) return base;
      const partId = uid('pp');
      const next = addPart(base, ctx, pkgId, proposalDefaults[choice].part, partId);
      return choice === 0 ? movePart(next, partId, 0) : next;
    });
  };

  const addOption = (key: string) => {
    const item = options.flatMap((g) => g.items).find((i) => i.key === key);
    if (!item) return;
    materializeAnd((d, { customize, addPart }, ctx, pkgId, at, existing) => {
      const base = existing ? d : customize(d, ctx, ref!, undefined, pkgId, at);
      return addPart(base, ctx, pkgId, item.part);
    });
  };

  const addFiles = (picked: StoredFile[]) => {
    if (!picked.length) return;
    materializeAnd((d, { customize, addPart }, ctx, pkgId, at, existing) => {
      const base = existing ? d : customize(d, ctx, ref!, undefined, pkgId, at);
      const next = picked.reduce((acc, f) => addPart(acc, ctx, pkgId, { file: f }), base);
      if (next === base) return base;
      const added = next.packageParts.length - base.packageParts.length;
      const pkg = next.packages.find((p) => p.id === pkgId);
      return added > 1 && pkg ? describedAs(next, `Added ${plural(added, 'file')} to ${pkg.name}`) : next;
    });
  };

  const saveWrittenPage = (title: string, text: string) => {
    setWrittenModal(null);
    materializeAnd((d, { customize, addPart }, ctx, pkgId, at, existing) => {
      const base = existing ? d : customize(d, ctx, ref!, undefined, pkgId, at);
      return addPart(base, ctx, pkgId, { title: title.trim(), text });
    });
  };

  const startFromLayout = (layoutName: string) => {
    const layout = layouts.find((l) => l.name === layoutName);
    if (!layout) return;
    materializeAnd((d, { customize, fromLayout }, ctx, pkgId, at, existing) =>
      existing ? fromLayout(d, ctx, pkgId, layout, at) : customize(d, ctx, ref!, layout, pkgId, at),
    );
  };

  return (
    <>
      <div data-document-workspace className="grid gap-4 xl:grid-cols-[312px_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <PdfControls onShare={server && onShare ? () => onShare(() => reviewPdf({ document: { kind: found.kind.id, id } }, db)) : onShare} status={status} server={server} busy={busy} onDownload={take} />
          {signatureControls?.()}

          {documentOptions && <DisplayOptionsCard>{documentOptions}</DisplayOptionsCard>}

          <section className="card">
            <div className="card-head">
              <h2>Parts</h2>
              <span className="text-xs text-muted-foreground">1</span>
            </div>
            <div className="card-body flex flex-col gap-3">
              <ol aria-label="Parts" className="flex flex-col gap-1.5">
                {proposal ? proposalDefaults.map(({ label }, choice) => (
                  <li key={label} className="flex items-center rounded-md border px-2 py-1 pl-7">
                    {choice === 2 ? <PrepareContract id={id} ctx={{kinds,sources,files}} /> :
                      <ProposalChoice choice={choice} checked={choice === 1} disabled={busy || !bundle} onToggle={() => toggleDefault(choice)} />}
                  </li>
                )) : <>
                {found.kind.id === 'change-order' && <li><ProposalChoice choice={0} checked={false} disabled={busy || !bundle} onToggle={() => toggleDefault(0)} /></li>}
                <li
                  aria-label={ref?.name ?? found.kind.label}
                  className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-sm"
                >
                  <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">1</span>
                  <span className="min-w-0 grow">
                    <span className="block truncate font-medium">{ref?.name ?? found.kind.label}</span>
                    <span className="block text-xs text-muted-foreground">Document</span>
                  </span>
                </li></>}
              </ol>

              <PartsAddControls
                jobId={found.record.jobId}
                bundleReady={!!bundle}
                disabled={busy}
                options={options}
                layouts={proposal ? layouts.filter(l => l.name !== 'proposal-contract' && l.parts.some(part => proposalIndex(part, id) === 1)) : layouts}
                attachmentSources={attachmentSources}
                onAddOption={addOption}
                onAddFiles={addFiles}
                onOpenWrittenPage={() => setWrittenModal({ title: '', text: '' })}
                onStartFromLayout={startFromLayout}
              />
            </div>
          </section>
        </div>

        <section aria-label="Preview" className="min-w-0">
          <div className="isolate">{server ? <PdfPreview db={db} source={{ document: { kind: found.kind.id, id } }} /> : paper}</div>
        </section>
      </div>

      {writtenModal && (
        <WrittenPageModal
          initial={writtenModal}
          validate={validateWrittenPage}
          onSave={saveWrittenPage}
          onClose={() => setWrittenModal(null)}
        />
      )}

      {problem && (
        <Modal title={problem.title} onClose={() => setProblem(undefined)}>
          <p role="alert" className="text-sm">{problem.text}</p>
          {problem.canPrint && <p className="text-sm text-muted-foreground">You can print the document instead, and save it as a PDF from the print dialog.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setProblem(undefined)}>Close</button>
            {problem.canPrint && (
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

    </>
  );
}

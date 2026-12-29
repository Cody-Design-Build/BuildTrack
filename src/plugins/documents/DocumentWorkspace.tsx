// Always-open 2-column Customize + Preview workspace rendered inside every document page's
// Document view (Proposals, Change Orders, Invoices, Vendor Bills, Bid Packages).
//
// When no Draft packet exists yet for this document, renders in virtual single-document mode
// with ZERO database writes on view. Any customization (toggling recipients, adding a job
// document / data page / template page / file / written page, or picking a layout) lazily
// creates a Draft packet and applies the edit in one atomic store update, transitioning
// seamlessly into PackageWorkbench inline.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Download, Printer, Send } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Modal } from '../../components/Layout';
import { useDocumentOnPage, usePrintDocument } from '../../components/DocPage';
import { isLinked, type StoredFile } from '../../data';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { meOf, partyName, plural, uid } from '../../model';
import { describedAs } from '../../core/history/described';
import { documentOf, documentRefs, pdfChoices, type PdfChoice } from '../../core/documents/kinds';
import { dataSources } from '../../core/documents/data';
import { customerOf } from '../../core/documents/merge';
import { layoutsFor, type Layout, type PartSpec } from '../../core/documents/package';
import { sendable, usualRecipients, whyNotSendDocuments } from '../../core/documents/sent';
import type { PdfReply } from '../../agent/sdk';
import { documentKinds, fileUses, usePlugins, useSlot } from '../registry';
import { download, hasPdfServer } from './DownloadPdf';
import { SentBar, type Offer } from './SentBar';
import {
  buildPartOptions,
  DisplayOptionsCard,
  PartsAddControls,
  recipientCandidates,
  RecipientsCard,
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
  const latest = useRef(db);
  latest.current = db;
  const docKeyRef = useRef(`${collection}:${id}`);
  docKeyRef.current = `${collection}:${id}`;
  const L = useLookups();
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
  const [offer, setOffer] = useState<Offer>();

  useEffect(() => {
    setActivePkgId(undefined);
    setBusy(false);
    setWrittenModal(null);
    setProblem(undefined);
    setNotes(undefined);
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
  const choices = pdfChoices(found.kind, layouts);
  const packages = choices.filter((c) => c.layout);
  const ref = documentRefs(db, [found.kind], { jobId: found.record.jobId }).find((r) => r.id === id);

  // Default recipients mirror newPackage() in ./packages.ts without writing to the store.
  const usual = ref ? usualRecipients(db, kinds, ref) : undefined;
  const fallbackParty = ref?.partyId || customerOf(db, found.record.jobId);
  const defaultTo = usual?.length ? usual : fallbackParty ? [fallbackParty] : [];
  const candidates = recipientCandidates(L, found.record.jobId, defaultTo, ref);

  const canSendKind = sendable(found.kind);
  const sendWhy = !ref
    ? ''
    : !defaultTo.length
      ? `Choose who ${ref.name} goes to before marking it as sent.`
      : whyNotSendDocuments(db, kinds, [{ kind: ref.kind, id: ref.id }], defaultTo);

  const options = buildPartOptions({
    db,
    kinds,
    sources,
    files,
    bundle,
    jobId: found.record.jobId,
    attachmentSources,
    allow: (part: PartSpec) => {
      if ('document' in part && part.document !== 'this' && part.document.kind === found.kind.id && part.document.id === id) {
        return false;
      }
      if ('file' in part && isLinked(part.file.fileId)) return false;
      return true;
    },
  });

  const offerSent = (layout?: Layout, reply?: PdfReply) => {
    if (!canSendKind || !ref) return;
    setOffer({ doc: ref, layout, reply });
  };

  const printDoc = () => {
    print();
    offerSent();
  };

  const take = (choice: PdfChoice) => {
    const layout = layouts.find((l) => l.name === choice.layout);
    if (!server && !layout) return printDoc();
    const originKey = docKeyRef.current;
    setBusy(true);
    const done = server
      ? download({ document: { kind: found.kind.id, id }, ...(layout ? { layout: layout.name } : {}) }).then((reply) => {
          if (docKeyRef.current !== originKey) return;
          if (reply.warnings?.length) setNotes({ title: `${reply.name.replace(/\.pdf$/, '')}: notes`, warnings: reply.warnings });
          offerSent(layout, reply);
        })
      : import('./printLayout').then(async ({ printLayout }) => {
          const warnings = await printLayout(db, kinds, sources, ref!, layout!, bundle!);
          if (docKeyRef.current !== originKey) return;
          if (warnings.length) setNotes({ title: `${ref!.name} - ${layout!.label}: notes`, warnings });
          offerSent(layout);
        });
    done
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

  const toggleRecipient = (partyId: string, checked: boolean) => {
    materializeAnd((d, { customize, setRecipients }, ctx, pkgId, at, existing) => {
      const base = existing ? d : customize(d, ctx, ref!, undefined, pkgId, at);
      const currentTo = base.packages.find((p) => p.id === pkgId)?.to ?? [];
      const nextTo = checked ? [...new Set([...currentTo, partyId])] : currentTo.filter((x) => x !== partyId);
      return setRecipients(base, pkgId, nextTo, at);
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

  const markSent = async () => {
    if (!ref || !bundle || sendWhy) return;
    const names = defaultTo.map((pid) => partyName(db, pid) || 'someone deleted');
    const toWords = names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const moves = found.kind.sent ? [ref.name] : [];
    if (!confirm(`Mark ${ref.name} as sent to ${toWords}?${moves.length ? ` ${moves.join(', ')} will be marked as sent.` : ''} The packet can't change afterwards.`)) return;
    const originKey = docKeyRef.current;
    setBusy(true);
    try {
      const [{ customize, sendPackage, whyNotSend }, { freeze }] = await Promise.all([import('./packages'), import('./send')]);
      const ctxOf = (d: DocumentsDb): PackageContext => ({ kinds, sources, files: fileUses(d) });
      const pkgId = uid('pk');
      const at = new Date().toISOString();
      const make = (d: DocumentsDb) => customize(d, ctxOf(d), ref, undefined, pkgId, at, ref.name);
      const current = latest.current;
      const draft = make(current);
      const pkg = draft.packages.find((p) => p.id === pkgId);
      const refused = pkg ? whyNotSend(draft, ctxOf(draft), pkg) : `${ref.name} couldn't be put in a package.`;
      if (refused || !pkg) {
        if (docKeyRef.current === originKey) {
          setProblem({ title: "Couldn't mark as sent", text: refused || `${ref.name} couldn't be put in a package.` });
        }
        return;
      }
      const sent = await freeze({ db: draft, ctx: ctxOf(draft), pkg, bundle, numbering: true, by: meOf(current)?.id ?? '', at });
      const after = latest.current;
      const again = make(after);
      const againPkg = again.packages.find((p) => p.id === pkgId);
      const why = againPkg ? whyNotSend(again, ctxOf(again), againPkg) : `${ref.name} couldn't be put in a package.`;
      if (why) {
        if (docKeyRef.current === originKey) {
          setProblem({ title: "Couldn't mark as sent", text: why });
        }
        return;
      }
      update((d) => sendPackage(make(d as DocumentsDb), ctxOf(d as DocumentsDb), pkgId, sent));
      if (docKeyRef.current === originKey) setActivePkgId(pkgId);
    } catch (e) {
      if (docKeyRef.current === originKey) {
        setProblem({ title: "Couldn't mark as sent", text: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      if (docKeyRef.current === originKey) setBusy(false);
    }
  };

  const Icon = server ? Download : Printer;

  return (
    <>
      <div data-document-workspace className="grid gap-4 xl:grid-cols-[312px_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card">
            <div className="card-body flex flex-wrap items-center gap-2">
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
                        <DropdownMenuContent align="start">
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
                      <DropdownMenuContent align="start">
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

              {canSendKind && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || !bundle || !!sendWhy}
                  title={sendWhy || undefined}
                  onClick={() => void markSent()}
                >
                  <Send size={14} /> Mark as sent
                </button>
              )}
            </div>
          </section>

          {documentOptions && <DisplayOptionsCard>{documentOptions}</DisplayOptionsCard>}

          <RecipientsCard
            parties={candidates.parties}
            rolesOf={candidates.rolesOf}
            selected={defaultTo}
            disabled={busy}
            onToggle={toggleRecipient}
          />

          <section className="card">
            <div className="card-head">
              <h2>Parts</h2>
              <span className="text-xs text-muted-foreground">1</span>
            </div>
            <div className="card-body flex flex-col gap-3">
              <ol aria-label="Parts" className="flex flex-col gap-1.5">
                <li
                  aria-label={ref?.name ?? found.kind.label}
                  className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-sm"
                >
                  <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">1</span>
                  <span className="min-w-0 grow">
                    <span className="block truncate font-medium">{ref?.name ?? found.kind.label}</span>
                    <span className="block text-xs text-muted-foreground">Document</span>
                  </span>
                </li>
              </ol>

              <PartsAddControls
                jobId={found.record.jobId}
                bundleReady={!!bundle}
                disabled={busy}
                options={options}
                layouts={layouts}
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
          <div className="isolate">{paper}</div>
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

      {offer && <SentBar key={`${offer.doc.id}:${offer.layout?.name ?? ''}`} offer={offer} bundle={bundle} onClose={() => setOffer(undefined)} />}
    </>
  );
}

// The packet page, /packages/:id: a draft packet put together from one job. Its parts on the left
// (add a document of the job, a data page, a template page, a job file, a directly uploaded
// PDF/image, or an inline written Markdown page; edit written
// pages; remove; drag or move to reorder; start over from a layout), who it goes to, what to know
// (warnings), and on the right a live preview of every part. Every change goes through the rules
// in ./packages.ts.
//
// The preview draws each part in the sealed frame documents use (DocumentFrame: no scripts, nothing
// loads but the app's fonts), since a company's templates and the words in records are untrusted. A
// file part is a card saying it's added when the PDF is made. The frames stay where they are in the
// page, in a fixed order, and the packet's order only places them (CSS `order`): a frame moved in
// the page would load its document again.
//
// Mark as sent (./send.ts, then sendPackage in ./packages.ts) keeps a snapshot of every part and,
// with a server, each recipient's PDF, and moves each document by its kind's rule in one change.
// After that the page is locked: it says who sent it, to whom and when, offers each copy's PDF,
// lets you attach an optional executed / signed copy, and draws the parts from the snapshot
// (./snapshot.ts) with the templates it was sent with.
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Download,
  FilePlus2,
  FileText,
  GripVertical,
  Loader2,
  Pencil,
  Printer,
  Send,
  Share2,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import { Modal, Page } from '../../components/Layout';
import { Field } from '../../components/Page';
import { ShareLinkDialog } from '../../components/ShareLinkDialog';
import { Breadcrumb, SmartBack, useJobRecordCrumb } from '../../navigation';
import { jobHref } from '../../urls';
import { Pill } from '../../components/Status';
import { useLinkedSource } from '../../components/Attachments';
import { DocumentFrame, FONTS, SCREEN, type FramedPage } from '../../components/DocumentFrame';
import { useDocumentBundle, useScreenBundle } from '../../components/useDocumentBundle';
import { bundleOf, type BundleState } from '../../core/documents/bundle';
import { localYmd } from '../../core/documents/model';
import { describedAs } from '../../core/history/described';
import { isLinked, type StoredFile } from '../../data';
import { fileSize, getFile, MAX_FILE_BYTES, MISSING_FILE, putFile } from '../../files';
import { useStoreOf } from '../../store';
import { useLookups } from '../../lookups';
import { fmtDate, meOf, partyName, plural, uid } from '../../model';
import { documentRefs } from '../../core/documents/kinds';
import { dataSources } from '../../core/documents/data';
import { bundleLayouts, layoutsFor, type PartSpec } from '../../core/documents/package';
import { pageFiles, pageTitle } from '../../documents/pages';
import { documentKinds, fileUses, usePlugins, useSlot } from '../registry';
import {
  aboutRef,
  addPart,
  deletePackage,
  fromLayout,
  movePart,
  packageAsk,
  partName,
  partsOf,
  partType,
  recipientWords,
  removePart,
  sendPackage,
  sentDocuments,
  setPackageSignedCopy,
  setRecipients,
  updateTextPart,
  whyNotAddPart,
  whyNotDeletePackage,
  whyNotEditPackage,
  whyNotSend,
  whyNotUpdateTextPart,
  type PackageContext,
} from './packages';
import { drawPackage, type DrawnPackagePart } from './draw';
import { drawSnapshot, readSnapshot, type DrawnSnapshotPart } from './snapshot';
import { download, hasPdfServer } from './DownloadPdf';
import { PACKAGE_STATUS_COLOR } from './PackageList';
import type { DocPackage, DocumentsDb, PackageSent, PackageSnapshot } from './types';

const now = () => new Date().toISOString();

type WrittenPageDraft = {
  partId?: string;
  title: string;
  text: string;
};

export default function PackagePage() {
  const { id = '' } = useParams();
  const { db } = useStoreOf<DocumentsDb>();
  const pkg = db.packages.find((p) => p.id === id);
  if (!pkg) {
    return (
      <Page title="Packet not found" crumb="Packets">
        <p className="text-sm text-muted-foreground">
          There&apos;s no such packet. It may have been deleted.{' '}
          <Link className="text-primary hover:underline" to="/documents?view=packets">All packets</Link>
        </p>
      </Page>
    );
  }
  return <PackageEditor pkg={pkg} />;
}

export interface EmbeddedPackageOptions {
  onExit: () => void;
  documentOptions?: ReactNode;
  onDeleted?: () => void;
}

export function PackageWorkbench({ pkg, embedded }: { pkg: DocPackage; embedded?: EmbeddedPackageOptions }) {
  return <PackageEditor pkg={pkg} embedded={embedded} />;
}

function PackageEditor({ pkg, embedded }: { pkg: DocPackage; embedded?: EmbeddedPackageOptions }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const latest = useRef(db);
  latest.current = db;
  const navigate = useNavigate();
  const L = useLookups();
  const plugins = usePlugins();
  const attachmentSources = useSlot('attachmentSources');
  const kinds = useMemo(() => documentKinds(plugins), [plugins]);
  const sources = useMemo(() => dataSources(plugins), [plugins]);
  const files = useMemo(() => fileUses(db), [db, plugins]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctx = useMemo<PackageContext>(() => ({ kinds, sources, files }), [kinds, sources, files]);
  const look = useDocumentBundle();
  const bundle = look.bundle;
  const drawn = useMemo(() => (bundle && !pkg.sent ? drawPackage(db, ctx, pkg, bundle, FONTS) : undefined), [db, ctx, pkg, bundle]);
  const [busy, setBusy] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [writtenModal, setWrittenModal] = useState<WrittenPageDraft | null>(null);
  const [problem, setProblem] = useState<string>();
  const [notes, setNotes] = useState<string[]>();
  const [dragging, setDragging] = useState<string>();
  const fileUploadInput = useRef<HTMLInputElement>(null);

  const job = db.jobs.find((j) => j.id === pkg.jobId);
  const about = aboutRef(db, kinds, pkg);
  const parts = partsOf(db, pkg.id);
  const locked = whyNotEditPackage(db, pkg.id);
  const server = hasPdfServer();
  const layout = pkg.layout ? bundleLayouts(bundle)[pkg.layout] : undefined;
  const layouts = about && bundle ? layoutsFor(bundle, about.kind) : [];

  // what can be added: the job's documents, data pages, pages and files, each allowed by the rules
  const allowed = (part: PartSpec) => !whyNotAddPart(db, ctx, pkg.id, part);
  const pages = bundle ? Object.keys(pageFiles(bundle).written).sort() : [];
  const dataPages = bundle ? sources.filter((s) => pageFiles(bundle).data[s.id] !== undefined) : [];
  const docs = documentRefs(db, kinds, { jobId: pkg.jobId });
  const jobFiles = [...new Map(files.filter((u) => u.jobId === pkg.jobId).map((u) => [u.file.fileId, u] as const)).values()];
  const sourceLabel = (fileId: string) => attachmentSources.find((s) => fileId.startsWith(s.prefix))?.label;
  const options: { group: string; items: { key: string; label: string; part: PartSpec }[] }[] = [
    { group: 'Documents of this job', items: docs.map((d) => ({ key: `doc:${d.kind}:${d.id}`, label: `${d.name}${d.title ? ` · ${d.title}` : ''}`, part: { document: { kind: d.kind, id: d.id } } })) },
    { group: 'Data pages', items: dataPages.map((s) => ({ key: `data:${s.id}`, label: s.label, part: { data: s.id } })) },
    { group: 'Template pages', items: pages.map((name) => ({ key: `page:${name}`, label: pageTitle(name), part: { page: name } })) },
    { group: 'Files of this job', items: jobFiles.map((u) => ({ key: `file:${u.file.fileId}`, label: [u.file.name, u.label, isLinked(u.file.fileId) && (sourceLabel(u.file.fileId) ?? 'Dropbox')].filter(Boolean).join(' · '), part: { file: u.file } })) },
  ].map((g) => ({ ...g, items: g.items.filter((i) => allowed(i.part)) })).filter((g) => g.items.length);

  const add = (key: string) => {
    const item = options.flatMap((g) => g.items).find((i) => i.key === key);
    if (item) update((d) => addPart(d, ctx, pkg.id, item.part));
  };

  const addPickedFiles = (picked: StoredFile[]) => {
    if (!picked.length) return;
    update((d) => {
      const next = picked.reduce((acc, f) => addPart(acc, ctx, pkg.id, { file: f }), d);
      if (next === d) return d;
      const added = next.packageParts.length - d.packageParts.length;
      return added > 1 ? describedAs(next, `Added ${plural(added, 'file')} to ${pkg.name}`) : next;
    });
  };

  const handleDirectUpload = async (fileList: FileList | null) => {
    const list = fileList ? [...fileList] : [];
    if (fileUploadInput.current) fileUploadInput.current.value = '';
    if (!list.length) return;
    setUploadingFiles(true);
    setUploadError('');
    try {
      const stored: StoredFile[] = [];
      for (const file of list) {
        if (file.size > MAX_FILE_BYTES) {
          throw new Error(`${file.name} is ${fileSize(file.size)}, which exceeds BuildTrack's ${fileSize(MAX_FILE_BYTES)} limit.`);
        }
        const fileId = uid('file');
        await putFile(fileId, file);
        stored.push({
          fileId,
          name: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size,
          uploaded: now(),
        });
      }
      addPickedFiles(stored);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not upload files.');
    } finally {
      setUploadingFiles(false);
    }
  };

  const move = (partId: string, to: number) => update((d) => movePart(d, partId, to));
  const remove = (partId: string) => update((d) => removePart(d, ctx, partId));
  const startFrom = (name: string) => {
    const l = layouts.find((x) => x.name === name);
    if (!l || (parts.length && !confirm(`Replace the ${parts.length} parts of ${pkg.name} with ${l.label}'s?`))) return;
    update((d) => fromLayout(d, ctx, pkg.id, l, now()));
  };
  const toggleRecipient = (partyId: string, on: boolean) =>
    update((d) => setRecipients(d, pkg.id, on ? [...pkg.to, partyId] : pkg.to.filter((x) => x !== partyId), now()));
  const crumbItems = useJobRecordCrumb(pkg.jobId, pkg.name);
  const sendWhy = whyNotSend(db, ctx, pkg);
  const markSent = async () => {
    if (sendWhy || !bundle) return;
    const moves = sentDocuments(db, ctx, pkg).map((d) => kinds.find((k) => k.id === d.kind)?.sent ? documentRefs(db, kinds, { jobId: pkg.jobId }).find((r) => r.kind === d.kind && r.id === d.id)?.name : undefined).filter(Boolean);
    if (!confirm(`Mark ${pkg.name} as sent to ${recipientWords(db, pkg.to)}?${moves.length ? ` ${moves.join(', ')} will be marked as sent.` : ''} The packet can't change afterwards.`)) return;
    setBusy(true);
    try {
      const { freeze } = await import('./send');
      const sent: PackageSent = await freeze({ db, ctx, pkg, bundle, numbering: layout?.numbering ?? true, by: meOf(db)?.id ?? '', at: now() });
      const current = latest.current;
      const still = current.packages.find((p) => p.id === pkg.id);
      const why = still ? whyNotSend(current, ctx, still) : 'The packet was deleted.';
      if (why) setProblem(why);
      else update((d) => sendPackage(d as DocumentsDb, ctx, pkg.id, sent));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const discard = () => {
    if (!confirm(`Delete ${pkg.name} and its ${parts.length} parts?`)) return;
    update((d) => deletePackage(d, pkg.id));
    if (embedded) {
      embedded.onDeleted?.();
      embedded.onExit();
    } else {
      navigate(job ? jobHref(job.id, 'documents') : '/documents?view=packets', { replace: true });
    }
  };

  const downloadPdf = () => {
    if (!bundle) return;
    setBusy(true);
    const done = server
      ? (() => {
        const ask = packageAsk(db, ctx, pkg, layout?.numbering ?? true);
        if (typeof ask === 'string') return Promise.reject(new Error(ask));
        return download(ask).then((reply) => { if (reply.warnings?.length) setNotes(reply.warnings); });
      })()
      : import('./printLayout').then(async ({ printParts }) => {
        const left = await printParts(db, kinds, sources, drawn!.at, parts.map((p) => p.part), pkg.name, bundle);
        if (left.length) setNotes(left);
      });
    done.catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };

  const saveWrittenPage = (title: string, text: string, partId?: string) => {
    if (partId) {
      update((d) => updateTextPart(d, partId, title, text));
    } else {
      update((d) => addPart(d, ctx, pkg.id, { title: title.trim(), text }));
    }
    setWrittenModal(null);
  };

  // who it can go to: the job's people and companies, the document's party, and whoever it goes to now
  const candidates = [...new Set([...pkg.to, ...(about?.partyId ? [about.partyId] : []), ...(L.linksByJob.get(pkg.jobId) ?? []).map((l) => l.partyId)])]
    .map((pid) => L.party.get(pid)).filter((p): p is NonNullable<typeof p> => !!p);
  const roles = (partyId: string) => [...new Set([
    ...(L.linksByJob.get(pkg.jobId) ?? []).filter((l) => l.partyId === partyId).map((l) => l.role),
    ...(about?.partyId === partyId ? [`on ${about.name}`] : []),
  ])];
  const warnings = drawn ? [...drawn.warnings, ...drawn.parts.flatMap((p) => p.warnings.map((w) => (w.startsWith(`${p.name}:`) ? w : `${p.name}: ${w}`)))] : [];

  const onDrop = (e: DragEvent, to: number) => {
    e.preventDefault();
    const from = e.dataTransfer.getData('text/plain') || dragging;
    setDragging(undefined);
    if (from) move(from, to);
  };

  const actions = pkg.sent ? null : (
    <>
      <button type="button" className="btn" disabled={busy || !bundle} onClick={downloadPdf}>
        {server ? <Download size={14} /> : <Printer size={14} />} {busy ? (server ? 'Making PDF…' : 'Printing…') : server ? 'Download PDF' : 'Print / PDF'}
      </button>
      <button type="button" className="btn primary" disabled={busy || !bundle || !!sendWhy} title={sendWhy || undefined} onClick={() => void markSent()}><Send size={14} /> Mark as sent</button>
      <button type="button" className="btn danger" disabled={!!whyNotDeletePackage(db, pkg.id)} title={whyNotDeletePackage(db, pkg.id) || undefined} onClick={discard}><Trash2 size={14} /> Delete packet</button>
    </>
  );

  const body = (
    <>
      {embedded && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card px-3.5 py-2.5">
          <button type="button" className="btn btn-sm" onClick={embedded.onExit}>
            <ArrowLeft size={14} /> Single document
          </button>
          {embedded.documentOptions && (
            <div className="[&>div]:mb-0">{embedded.documentOptions}</div>
          )}
          <span className="grow" />
          {!pkg.sent && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-sm" disabled={busy || !bundle} onClick={downloadPdf}>
                {server ? <Download size={14} /> : <Printer size={14} />} {busy ? (server ? 'Making PDF…' : 'Printing…') : server ? 'Download PDF' : 'Print / PDF'}
              </button>
              <button type="button" className="btn btn-sm primary" disabled={busy || !bundle || !!sendWhy} title={sendWhy || undefined} onClick={() => void markSent()}>
                <Send size={14} /> Mark as sent
              </button>
              <button type="button" className="btn btn-sm danger" disabled={!!whyNotDeletePackage(db, pkg.id)} title={whyNotDeletePackage(db, pkg.id) || undefined} onClick={discard}>
                <Trash2 size={14} /> Delete draft
              </button>
            </div>
          )}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          {!embedded && (
            <section className="card">
              <div className="card-head"><h2>Packet</h2><Pill label={pkg.status} color={PACKAGE_STATUS_COLOR[pkg.status]} /></div>
              <div className="card-body grid gap-2 text-sm">
                <div><span className="text-muted-foreground">Job: </span>{job ? <Link className="text-primary hover:underline" to={jobHref(job.id, 'documents')}>{job.name}</Link> : <span className="muted">Deleted</span>}</div>
                <div><span className="text-muted-foreground">Goes with: </span>{about ? <Link className="text-primary hover:underline" to={about.href}>{about.name}</Link> : <span className="muted">{pkg.about ? 'A document that is gone' : 'No document in particular'}</span>}</div>
                <div className="text-muted-foreground">{layout ? `Started from ${layout.label}. ` : ''}Updated {fmtDate(pkg.updated.slice(0, 10))}. {layout?.numbering === false ? 'Pages are not numbered.' : 'The PDF is numbered "Page N of M" throughout.'}</div>
              </div>
            </section>
          )}

          {pkg.sent && <SentCard pkg={pkg} sent={pkg.sent} about={about} />}

          <section className="card">
            <div className="card-head"><h2>For</h2></div>
            <div className="card-body grid gap-1.5 text-sm" role="group" aria-label="For">
              {candidates.length ? candidates.map((p) => (
                <label key={p.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={pkg.to.includes(p.id)} disabled={!!locked} onChange={(e) => toggleRecipient(p.id, e.target.checked)} />
                  <span>{p.name}</span>
                  <span className="text-xs text-muted-foreground">{[p.kind === 'account' ? 'Company' : 'Person', ...roles(p.id)].join(' · ')}</span>
                </label>
              )) : <p className="text-muted-foreground">Nobody is linked to this job yet.</p>}
            </div>
          </section>

          <section className="card">
            <div className="card-head"><h2>Parts</h2><span className="text-xs text-muted-foreground">{parts.length}</span></div>
            <div className="card-body flex flex-col gap-3">
              {parts.length === 0 && <p className="text-sm text-muted-foreground">No parts yet. Add the job&apos;s documents, pages, files, or write a custom page below{layouts.length ? ', or start from a layout' : ''}.</p>}
              <ol aria-label="Parts" className="flex flex-col gap-1.5">
                {parts.map((p, i) => {
                  const shown = drawn?.parts.find((x) => x.record.id === p.id);
                  const name = shown?.name ?? (pkg.sent ? partName(db, ctx, pkg, p.part) : '…');
                  const isTextPart = 'text' in p.part;
                  return (
                    <li
                      key={p.id}
                      aria-label={name}
                      draggable={!locked}
                      onDragStart={(e) => { e.dataTransfer.setData('text/plain', p.id); e.dataTransfer.effectAllowed = 'move'; setDragging(p.id); }}
                      onDragOver={(e) => { if (!locked) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
                      onDrop={(e) => onDrop(e, i)}
                      onDragEnd={() => setDragging(undefined)}
                      className={'flex items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-sm ' + (dragging === p.id ? 'opacity-50' : '')}
                    >
                      {!locked && <GripVertical size={14} className="shrink-0 cursor-grab text-muted-foreground" aria-hidden />}
                      <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">{i + 1}</span>
                      <span className="min-w-0 grow">
                        <span className="block truncate font-medium">{name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {shown?.type ?? partType(p.part)}
                          {'file' in p.part && isLinked(p.part.file.fileId) && ` · ${sourceLabel(p.part.file.fileId) ?? 'Dropbox'}`}
                          {shown && shown.warnings.length > 0 && <span className="ml-1.5 inline-flex items-center gap-1 text-[var(--warning)]"><TriangleAlert size={11} aria-hidden /> {shown.drawn ? 'See warnings' : "Can't be drawn"}</span>}
                        </span>
                      </span>
                      {!locked && (
                        <>
                          {isTextPart && (
                            <button
                              type="button"
                              className="btn icon-only"
                              aria-label={`Edit ${name}`}
                              title="Edit written page"
                              onClick={() => {
                                if ('text' in p.part) {
                                  setWrittenModal({ partId: p.id, title: p.part.title, text: p.part.text });
                                }
                              }}
                            >
                              <Pencil size={14} />
                            </button>
                          )}
                          <button type="button" className="btn icon-only" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => move(p.id, i - 1)}><ArrowUp size={14} /></button>
                          <button type="button" className="btn icon-only" aria-label={`Move ${name} down`} disabled={i === parts.length - 1} onClick={() => move(p.id, i + 1)}><ArrowDown size={14} /></button>
                          <button type="button" className="btn icon-only" aria-label={`Remove ${name}`} onClick={() => remove(p.id)}><X size={14} /></button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
              {!locked && (
                <div className="grid gap-2.5">
                  <Field label="Add from job or templates">
                    <select value="" onChange={(e) => add(e.target.value)} disabled={!bundle || !options.length}>
                      <option value="">{options.length ? 'Choose a part to add…' : 'Nothing more to add'}</option>
                      {options.map((g) => (
                        <optgroup key={g.group} label={g.group}>
                          {g.items.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </Field>

                  <input
                    ref={fileUploadInput}
                    type="file"
                    accept=".pdf,image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => void handleDirectUpload(e.target.files)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn"
                      disabled={uploadingFiles}
                      onClick={() => fileUploadInput.current?.click()}
                    >
                      {uploadingFiles ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                      {uploadingFiles ? 'Uploading…' : 'Upload PDF / image…'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setWrittenModal({ title: '', text: '' })}
                    >
                      <FilePlus2 size={14} /> + Add written page
                    </button>
                    {attachmentSources.map(({ id, label, component: Offer }) => (
                      <Offer key={id} jobId={pkg.jobId} buttonLabel={`Add from ${label}`} onPick={addPickedFiles} />
                    ))}
                  </div>
                  {uploadError && <p role="alert" className="text-xs text-destructive">{uploadError}</p>}

                  {layouts.length > 0 && (
                    <Field label="Start from a layout">
                      <select value="" onChange={(e) => startFrom(e.target.value)}>
                        <option value="">Choose a layout…</option>
                        {layouts.map((l) => <option key={l.name} value={l.name}>{l.label}</option>)}
                      </select>
                    </Field>
                  )}
                </div>
              )}
              {locked && <p className="text-sm text-muted-foreground">{locked}</p>}
            </div>
          </section>

          {!pkg.sent && warnings.length > 0 && (
            <section className="card border-[var(--warning)]">
              <div className="card-head"><h2>Warnings</h2></div>
              <ul aria-label="Warnings" className="card-body list-disc space-y-1 pl-8 text-sm">
                {warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </section>
          )}
          {!server && !pkg.sent && <p className="text-xs text-muted-foreground">Printed here, a packet leaves out attached files and page numbers. A downloaded PDF has them.</p>}
        </div>

        <section aria-label="Preview" className="min-w-0">
          {pkg.sent ? <SentPreview pkg={pkg} sent={pkg.sent} /> : (
            <>
              {look.problems.length > 0 && <p role="alert" className="mb-3 rounded-md border border-[var(--warning)] p-3 text-sm">The company&apos;s document templates can&apos;t be drawn, so this is Standard.</p>}
              {!drawn && <p className="text-sm text-muted-foreground" role="status">Loading the document templates…</p>}
              {drawn && <Preview parts={drawn.parts} order={parts.map((p) => p.id)} bundle={bundle!} />}
            </>
          )}
        </section>
      </div>

      {writtenModal && (
        <WrittenPageModal
          db={db}
          ctx={ctx}
          pkgId={pkg.id}
          initial={writtenModal}
          onSave={saveWrittenPage}
          onClose={() => setWrittenModal(null)}
        />
      )}

      {problem && (
        <Modal title={server ? "The PDF couldn't be made" : "It couldn't be printed"} onClose={() => setProblem(undefined)}>
          <p role="alert" className="text-sm">{problem}</p>
          <div className="flex justify-end"><button type="button" className="btn" onClick={() => setProblem(undefined)}>Close</button></div>
        </Modal>
      )}
      {notes && (
        <Modal title={`${pkg.name}: notes`} onClose={() => setNotes(undefined)}>
          <ul aria-label="Notes" className="list-disc space-y-1 pl-5 text-sm">{notes.map((w) => <li key={w}>{w}</li>)}</ul>
          <div className="flex justify-end"><button type="button" className="btn" onClick={() => setNotes(undefined)}>Close</button></div>
        </Modal>
      )}
    </>
  );

  if (embedded) return body;

  return (
    <Page
      className="job-page"
      title={pkg.name}
      crumb={<Breadcrumb items={crumbItems} />}
      actions={actions}
      record={{ collection: 'packages', id: pkg.id }}
      bar={
        <div className="j-bar flex-wrap">
          <SmartBack fallback={{ to: job ? jobHref(job.id, 'documents') : '/documents?view=packets', label: job ? `${job.name} · Documents` : 'Documents · Packets' }} />
          <Pill label={pkg.status} color={PACKAGE_STATUS_COLOR[pkg.status]} />
        </div>
      }
    >
      {body}
    </Page>
  );
}

/** Modal to add or edit a written Markdown page inside a draft packet. */
function WrittenPageModal({
  db,
  ctx,
  pkgId,
  initial,
  onSave,
  onClose,
}: {
  db: DocumentsDb;
  ctx: PackageContext;
  pkgId: string;
  initial: WrittenPageDraft;
  onSave: (title: string, text: string, partId?: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [text, setText] = useState(initial.text);
  const editing = !!initial.partId;
  const why = editing
    ? whyNotUpdateTextPart(db, initial.partId!, title, text)
    : whyNotAddPart(db, ctx, pkgId, { title: title.trim(), text });
  const canSave = !why && !!title.trim();

  return (
    <Modal title={editing ? 'Edit written page' : 'Add written page'} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <Field label="Page title">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Cover letter, Exclusions, Scope clarifications"
            autoFocus
          />
        </Field>
        <Field label="Body (Markdown)">
          <textarea
            rows={10}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Write in Markdown. Merge fields like {{customer.name}}, {{job.name}}, and {{today}} are filled automatically."
            className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
          />
        </Field>
        <p className="text-xs text-muted-foreground">
          Supported merge fields: <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{'{{customer.name}}'}</code>{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{'{{job.name}}'}</code>{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{'{{today}}'}</code>
        </p>
        {why && title.trim() && <p role="alert" className="text-xs text-destructive">{why}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn primary"
            disabled={!canSave}
            onClick={() => onSave(title, text, initial.partId)}
          >
            {editing ? 'Save page' : 'Add page'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Each part drawn, in the packet's order. The frames are kept in the page in a fixed order (by the
 * part's id) and placed by `order`, so moving a part never moves a frame, which would load it again.
 */
function Preview({ parts, order, bundle }: { parts: DrawnPackagePart[]; order: string[]; bundle: NonNullable<ReturnType<typeof useDocumentBundle>['bundle']> }) {
  const fixed = useMemo(() => [...parts].sort((a, b) => (a.record.id < b.record.id ? -1 : 1)), [parts]);
  if (!parts.length) return <p className="text-sm text-muted-foreground">The preview shows each part here as it&apos;s added.</p>;
  return (
    <div className="flex flex-col gap-4">
      {fixed.map((p) => {
        const place = order.indexOf(p.record.id);
        return (
          <div key={p.record.id} style={{ order: place }} data-part={p.record.id}>
            <div className="mb-1 flex items-baseline gap-2 text-xs text-muted-foreground"><span className="font-medium text-foreground">{place + 1}. {p.name}</span> {p.type}</div>
            <PartPreview part={p} bundle={bundle} />
          </div>
        );
      })}
    </div>
  );
}

function PartPreview({ part, bundle, sent }: { part: Pick<DrawnPackagePart, 'name' | 'drawn' | 'warnings'>; bundle: Parameters<typeof DocumentFrame>[0]['bundle']; sent?: boolean }) {
  const d = part.drawn;
  const from = useLinkedSource(d && 'file' in d ? d.file.fileId : '');
  const framed = useMemo<FramedPage | undefined>(() => (d && 'html' in d ? { body: d.body, html: () => d.html } : undefined), [d]);
  if (d && 'file' in d) {
    return (
      <div className="flex items-start gap-3 rounded-md border border-dashed bg-muted/40 p-4 text-sm">
        <FileText size={20} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
        <div>
          <div className="font-medium">{d.file.name}</div>
          <div className="text-muted-foreground">{[from && `From ${from}`, d.file.type || 'File', fileSize(d.file.size)].filter(Boolean).join(' · ')}</div>
          <div className="text-muted-foreground">
            {sent ? 'Included in the sent PDF.' : from ? `Fetched from ${from} and included when the PDF is made.` : 'Added when the PDF is made.'}
          </div>
        </div>
      </div>
    );
  }
  if (!framed) {
    return (
      <div className="flex items-start gap-3 rounded-md border border-[var(--warning)] p-4 text-sm">
        <TriangleAlert size={18} className="mt-0.5 shrink-0 text-[var(--warning)]" aria-hidden />
        <div>{part.warnings.join(' ') || "This part can't be drawn."} Remove it, or it&apos;s left out of the PDF.</div>
      </div>
    );
  }
  return (
    <div className="isolate rounded-md bg-muted/40 px-2">
      <DocumentFrame page={framed} title={`Part: ${part.name}`} bundle={bundle} />
    </div>
  );
}

/** Who sent it, to whom and when, each recipient's PDF copy, live share links, and the optional executed / signed copy. */
function SentCard({ pkg, sent, about }: { pkg: DocPackage; sent: PackageSent; about?: ReturnType<typeof aboutRef> }) {
  const { db, update } = useStoreOf<DocumentsDb>();
  const L = useLookups();
  const look = useSentBundle(sent);
  const [problem, setProblem] = useState('');
  const [uploadingSigned, setUploadingSigned] = useState(false);
  const [sharing, setSharing] = useState(false);
  const signedInput = useRef<HTMLInputElement>(null);
  const by = db.team.find((t) => t.id === sent.by)?.name;
  const firstTo = sent.copies[0]?.to ?? pkg.to[0] ?? '';
  const recipient = firstTo ? L.party.get(firstTo) : undefined;
  const linkedBudgetId = about && (about.kind === 'proposal' || about.kind === 'change-order') ? about.id : undefined;
  const linkedBudget = linkedBudgetId ? db.budgets.find((b) => b.id === linkedBudgetId) : undefined;
  const job = db.jobs.find((j) => j.id === pkg.jobId);

  const buildSharePayload = async () => {
    const blob = await getFile(sent.snapshot.fileId);
    if (!blob) throw new Error(`The sent packet snapshot ${MISSING_FILE}`);
    const parsed = readSnapshot(await blob.text());
    if (typeof parsed === 'string') throw new Error(parsed);
    const drawnParts = drawSnapshot(parsed, firstTo || undefined, look.bundle ?? SCREEN, FONTS);
    const pages = drawnParts
      .map((p) => (p.drawn && 'html' in p.drawn ? { title: p.name, html: p.drawn.html } : null))
      .filter((x): x is { title: string; html: string } => x !== null);
    return {
      companyName: db.companyName,
      companyLicense: db.companyLicense || undefined,
      jobName: job?.name ?? '',
      documentKind: 'Packet',
      pages,
      budgetId: linkedBudgetId,
    };
  };

  const openFile = async (file: StoredFile, forceDownload = false) => {
    setProblem('');
    const blob = await getFile(file.fileId);
    if (!blob) return setProblem(`${file.name} ${MISSING_FILE}`);
    const url = URL.createObjectURL(blob);
    const link = Object.assign(window.document.createElement('a'), {
      href: url,
      ...(forceDownload ? { download: file.name } : { target: '_blank', rel: 'noopener' }),
      hidden: true,
    });
    window.document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const handleSignedUpload = async (file: File | undefined) => {
    if (signedInput.current) signedInput.current.value = '';
    if (!file) return;
    setProblem('');
    if (file.size > MAX_FILE_BYTES) {
      setProblem(`${file.name} is ${fileSize(file.size)}, which exceeds BuildTrack's ${fileSize(MAX_FILE_BYTES)} limit.`);
      return;
    }
    setUploadingSigned(true);
    try {
      const fileId = uid('file');
      await putFile(fileId, file);
      const stored: StoredFile = {
        fileId,
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        uploaded: now(),
      };
      update((d) => setPackageSignedCopy(d, pkg.id, stored));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not upload executed copy.');
    } finally {
      setUploadingSigned(false);
    }
  };

  const removeSignedCopy = () => {
    if (!pkg.signedCopy) return;
    if (!confirm(`Remove executed copy ${pkg.signedCopy.name} from ${pkg.name}?`)) return;
    update((d) => setPackageSignedCopy(d, pkg.id, undefined));
  };

  return (
    <section className="card" aria-label="Sent">
      <div className="card-head">
        <h2>Sent</h2>
        <button type="button" className="btn btn-sm ml-auto" onClick={() => setSharing(true)}>
          <Share2 size={14} /> Share link
        </button>
      </div>
      <div className="card-body grid gap-3 text-sm">
        <p>Sent {fmtDate(localYmd(sent.at))}{by ? ` by ${by}` : ''} to {recipientWords(db, pkg.to) || 'nobody now'}.</p>
        <ul aria-label="Copies" className="grid gap-1.5">
          {sent.copies.map((c) => (
            <li key={c.to} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{partyName(db, c.to) || 'Someone deleted'}</span>
              {c.pdf
                ? <button type="button" className="btn" onClick={() => void openFile(c.pdf!, true)}><Download size={14} /> {c.pdf.name}</button>
                : <span className="text-muted-foreground">No PDF kept</span>}
            </li>
          ))}
        </ul>
        {sent.copies.some((c) => !c.pdf) && (
          <p className="text-xs text-muted-foreground">
            It was marked as sent where there&apos;s no PDF service (on this computer, a preview or the demo), so no PDF was kept. What was sent is drawn here from the copy kept when it was marked.
          </p>
        )}

        <div className="border-t border-border pt-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Executed / signed copy</span>
            {pkg.signedCopy && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--success-strong)]">
                <CheckCircle2 size={13} /> On file
              </span>
            )}
          </div>
          <input
            ref={signedInput}
            type="file"
            accept=".pdf,image/*"
            className="hidden"
            onChange={(e) => void handleSignedUpload(e.target.files?.[0])}
          />
          {pkg.signedCopy ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void openFile(pkg.signedCopy!)}
                  className="inline-flex min-w-0 items-center gap-1.5 text-left font-medium text-primary hover:underline"
                >
                  <FileText size={14} className="shrink-0" />
                  <span className="truncate">{pkg.signedCopy.name}</span>
                </button>
                <span className="shrink-0 text-xs text-muted-foreground">{fileSize(pkg.signedCopy.size)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className="btn" onClick={() => void openFile(pkg.signedCopy!, true)}>
                  <Download size={13} /> Download
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={uploadingSigned}
                  onClick={() => signedInput.current?.click()}
                >
                  <Upload size={13} /> Replace
                </button>
                <button type="button" className="btn danger" onClick={removeSignedCopy}>
                  <Trash2 size={13} /> Remove
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <p className="text-xs text-muted-foreground">
                Upload the countersigned PDF or scan once executed so it stays linked to this packet and job.
              </p>
              <div>
                <button
                  type="button"
                  className="btn"
                  disabled={uploadingSigned}
                  onClick={() => signedInput.current?.click()}
                >
                  {uploadingSigned ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                  {uploadingSigned ? 'Uploading…' : 'Upload executed copy'}
                </button>
              </div>
            </div>
          )}
        </div>

        {problem && <p role="alert" className="text-destructive">{problem}</p>}
        <p className="text-xs text-muted-foreground">Sent packets can&apos;t change. Make a new packet to send something else.</p>
      </div>
      {sharing && (
        <ShareLinkDialog
          targetKind="package"
          targetId={pkg.id}
          jobId={pkg.jobId}
          title={pkg.name}
          recipientName={recipient?.name ?? ''}
          recipientEmail={recipient?.person?.email ?? recipient?.account?.email ?? ''}
          defaultAllowSign={Boolean(linkedBudget && (linkedBudget.status === 'Sent' || linkedBudget.status === 'Draft'))}
          buildPayload={buildSharePayload}
          onClose={() => setSharing(false)}
        />
      )}
    </section>
  );
}

/** The templates a sent packet was drawn with: that version when it's still there, else the active ones (Standard for 'standard'). */
function useSentBundle(sent: PackageSent) {
  const { db } = useStoreOf<DocumentsDb>();
  const version = sent.bundle === 'standard' ? undefined : db.documentBundles.find((v) => v.id === sent.bundle);
  const state = useMemo<BundleState | undefined>(() => (version ? bundleOf(db, version) : sent.bundle === 'standard' ? { bundle: SCREEN, problems: [] } : undefined), [db, version, sent.bundle]);
  const fixed = useScreenBundle(state);
  const active = useDocumentBundle();
  return state ? fixed : active;
}

/** The parts as they were sent, drawn from the snapshot, for one recipient's copy at a time. */
function SentPreview({ pkg, sent }: { pkg: DocPackage; sent: PackageSent }) {
  const { db } = useStoreOf<DocumentsDb>();
  const look = useSentBundle(sent);
  const [snapshot, setSnapshot] = useState<PackageSnapshot | string>();
  const [to, setTo] = useState(sent.copies[0]?.to);
  useEffect(() => {
    let gone = false;
    getFile(sent.snapshot.fileId)
      .then(async (blob) => (blob ? readSnapshot(await blob.text()) : `The copy kept when it was sent ${MISSING_FILE}`))
      .catch((e: unknown) => (e instanceof Error ? e.message : String(e)))
      .then((s) => !gone && setSnapshot(s));
    return () => { gone = true; };
  }, [sent.snapshot.fileId]);
  const parts = useMemo<DrawnSnapshotPart[] | undefined>(
    () => (look.bundle && snapshot && typeof snapshot !== 'string' ? drawSnapshot(snapshot, to, look.bundle, FONTS) : undefined),
    [snapshot, to, look.bundle],
  );
  if (typeof snapshot === 'string') return <p role="alert" className="rounded-md border border-[var(--warning)] p-3 text-sm">{snapshot}</p>;
  if (!parts || !look.bundle) return <p className="text-sm text-muted-foreground" role="status">Loading what was sent…</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">As sent{sent.copies.length > 1 ? ', the copy for' : ` to ${partyName(db, to ?? '') || pkg.name}`}</span>
        {sent.copies.length > 1 && (
          <select aria-label="Copy for" value={to} onChange={(e) => setTo(e.target.value)}>
            {sent.copies.map((c) => <option key={c.to} value={c.to}>{partyName(db, c.to) || c.to}</option>)}
          </select>
        )}
      </div>
      {parts.map((p, i) => (
        <div key={i} data-part={i}>
          <div className="mb-1 flex items-baseline gap-2 text-xs text-muted-foreground"><span className="font-medium text-foreground">{i + 1}. {p.name}</span> {p.type}</div>
          <PartPreview part={p} bundle={look.bundle!} sent />
        </div>
      ))}
    </div>
  );
}

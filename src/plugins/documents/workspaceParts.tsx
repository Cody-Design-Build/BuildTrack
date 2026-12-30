// Shared lightweight UI controls and pure helpers used by both DocumentWorkspace (virtual
// single-document mode) and PackagePage (materialized draft / sent packet mode). Keeps both
// views visually identical and DRY without pulling micromark (src/documents/pages.ts) into the
// eager app bundle.
import { useRef, useState, type ReactNode } from 'react';
import { Download, Printer, Share2, FilePlus2, Loader2, Upload } from 'lucide-react';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Page';
import { isLinked, type StoredFile } from '../../data';
import type { Lookups } from '../../lookups';
import { fileSize, MAX_FILE_BYTES, putFile } from '../../files';
import { uid } from '../../model';
import { pageTitle } from '../../core/documents/pageTitle';
import type { DataSource } from '../../core/documents/data';
import { documentRefs, type DocumentKind, type DocumentRef } from '../../core/documents/kinds';
import type { Layout, PartSpec } from '../../core/documents/package';
import type { Bundle } from '../../documents/render';
import { STANDARD_PAGES } from '../../documents/standard/pages';
import type { AttachmentSource, FileUse } from '../sdk';
import type { DocumentsDb, PackagePart } from './types';

const now = () => new Date().toISOString();

export { pageTitle };

export type WrittenPageDraft = {
  partId?: string;
  title: string;
  text: string;
};

export type PartOptionGroup = {
  group: string;
  items: { key: string; label: string; part: PartSpec }[];
};

/** Validates a written page's title and Markdown body when no materialized package exists yet. */
export function validateWrittenPage(title: string, text: string): string {
  const cleanTitle = title.trim();
  if (!cleanTitle) return 'Give the page a title.';
  if (cleanTitle.length > 200) return 'A page title is at most 200 characters.';
  if (text.length > 20000) return 'A written page is at most 20,000 characters.';
  return '';
}

/** Uploads selected browser files into local/cloud file storage and returns StoredFile records. */
export async function uploadStoredFiles(files: File[]): Promise<StoredFile[]> {
  if (!files.length) return [];
  const stored: StoredFile[] = [];
  for (const file of files) {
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
  return stored;
}

/** Builds the grouped "Add from job or templates" options, filtered by `allow`. */
export function buildPartOptions({
  db,
  kinds,
  sources,
  files,
  bundle,
  jobId,
  attachmentSources,
  allow,
}: {
  db: DocumentsDb;
  kinds: DocumentKind[];
  sources: DataSource[];
  files: FileUse[];
  bundle?: Bundle;
  jobId: string;
  attachmentSources: AttachmentSource[];
  allow: (part: PartSpec) => boolean;
}): PartOptionGroup[] {
  const writtenKeys = bundle
    ? Object.keys({ ...STANDARD_PAGES.written, ...bundle.pages?.written }).filter(key =>
      !bundle.pages?.written?.['construction-agreement']?.includes('{{! attach-cancellation }}') ||
      !['three-day-cancellation','five-day-cancellation','seven-day-cancellation'].includes(key)).sort()
    : [];
  const dataMap = bundle ? { ...STANDARD_PAGES.data, ...bundle.pages?.data } : undefined;
  const dataPages = dataMap ? sources.filter((s) => dataMap[s.id] !== undefined) : [];
  const docs = documentRefs(db, kinds, { jobId });
  const jobFiles = [...new Map(files.filter((u) => u.jobId === jobId).map((u) => [u.file.fileId, u] as const)).values()];
  const sourceLabel = (fileId: string) => attachmentSources.find((s) => fileId.startsWith(s.prefix))?.label;

  return [
    {
      group: 'Documents of this job',
      items: docs.map((d) => ({
        key: `doc:${d.kind}:${d.id}`,
        label: `${d.name}${d.title ? ` · ${d.title}` : ''}`,
        part: { document: { kind: d.kind, id: d.id } } as PartSpec,
      })),
    },
    {
      group: 'Data pages',
      items: dataPages.map((s) => ({
        key: `data:${s.id}`,
        label: s.label,
        part: { data: s.id } as PartSpec,
      })),
    },
    {
      group: 'Template pages',
      items: writtenKeys.map((name) => ({
        key: `page:${name}`,
        label: pageTitle(name),
        part: { page: name } as PartSpec,
      })),
    },
    {
      group: 'Files of this job',
      items: jobFiles.map((u) => ({
        key: `file:${u.file.fileId}`,
        label: [u.file.name, u.label, isLinked(u.file.fileId) && (sourceLabel(u.file.fileId) ?? 'Dropbox')].filter(Boolean).join(' · '),
        part: { file: u.file } as PartSpec,
      })),
    },
  ]
    .map((g) => ({ ...g, items: g.items.filter((i) => allow(i.part)) }))
    .filter((g) => g.items.length > 0);
}

export const proposalDefaults: { label: string; part: PartSpec }[] = [
  { label: 'Cover letter', part: { page: 'cover-letter' } },
  { label: 'Proposal', part: { document: 'this' } },
  { label: pageTitle('construction-agreement'), part: { page: 'construction-agreement' } },
];

export function proposalIndex(part: PartSpec, id: string) {
  if ('document' in part && (part.document === 'this' || (part.document.kind === 'proposal' && part.document.id === id))) return 1;
  return proposalDefaults.findIndex(item => 'page' in item.part && 'page' in part && item.part.page === part.page);
}

// Missing standard parts appear as unchecked choices. Saved records keep their PDF order.
export function partRows(parts: PackagePart[], proposalId?: string) {
  const rows: { record?: PackagePart; index: number; choice: number }[] = parts.map((record, index) => ({
    record, index, choice: proposalId ? proposalIndex(record.part, proposalId) : -1,
  }));
  if (proposalId) proposalDefaults.forEach((_, choice) => {
    if (rows.some(row => row.choice === choice)) return;
    const before = rows.findIndex(row => row.choice > choice || row.choice === -1);
    const index = before < 0 ? parts.length : rows[before].index;
    rows.splice(before < 0 ? rows.length : before, 0, { index, choice });
  });
  return rows;
}

export function ProposalChoice({ choice, checked, disabled, onToggle }: {
  choice: number; checked: boolean; disabled: boolean; onToggle: () => void;
}) {
  if (choice === 1) return (
    <div className="flex min-w-0 grow items-center gap-2 py-1 text-sm">
      <input type="checkbox" aria-label="Proposal" checked={checked} disabled className="cursor-not-allowed opacity-60" />
      <span className="font-medium">Proposal</span>
      {checked ? <span className="text-xs text-muted-foreground">Required</span> : (
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={onToggle}>Restore proposal</button>
      )}
    </div>
  );
  return (
    <label className="flex min-w-0 grow cursor-pointer items-center gap-2 py-1 text-sm">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onToggle} />
      <span className={checked ? 'font-medium' : 'text-muted-foreground'}>{proposalDefaults[choice].label}</span>
    </label>
  );
}

/** Who a packet can go to: selected recipients, the document's party, and the job's linked parties. */
export function recipientCandidates(L: Lookups, jobId: string, selectedIds: string[], about?: DocumentRef) {
  const parties = [
    ...new Set([
      ...selectedIds,
      ...(about?.partyId ? [about.partyId] : []),
      ...(L.linksByJob.get(jobId) ?? []).map((l) => l.partyId),
    ]),
  ]
    .map((pid) => L.party.get(pid))
    .filter((p): p is NonNullable<typeof p> => !!p);

  const rolesOf = (partyId: string) => [
    ...new Set([
      ...(L.linksByJob.get(jobId) ?? []).filter((l) => l.partyId === partyId).map((l) => l.role),
      ...(about?.partyId === partyId ? [`on ${about.name}`] : []),
    ]),
  ];

  return { parties, rolesOf };
}

/** Display options card for the left column (e.g. Customer sees, Show quantities / qty / unit). */
export function PdfControls({ proposalOnly, onShare, status, server, busy, disabled, onDownload }: {
  proposalOnly?: ReactNode;
  onShare?: () => void;
  status?: ReactNode; server: boolean; busy: boolean; disabled?: boolean; onDownload: () => void;
}) {
  return (
    <section className="card">
      {status && <div className="card-head flex-wrap gap-2 py-2
        [&_button[aria-haspopup=menu]]:h-7 [&_button[aria-haspopup=menu]]:rounded-md
        [&_button[aria-haspopup=menu]]:bg-transparent! [&_button[aria-haspopup=menu]]:text-foreground!
        [&_button[aria-haspopup=menu]]:hover:bg-muted! [&_button[aria-haspopup=menu]]:hover:ring-0
        [&_button[aria-haspopup=menu]]:focus-visible:ring-1 [&_button[aria-haspopup=menu]]:ring-offset-0">
        <h2>Status</h2>{status}
      </div>}
      <div className="flex flex-wrap gap-2 p-2">
        <button type="button" className="btn btn-sm primary grow justify-center" disabled={busy || disabled} onClick={onDownload}>
          {server ? <Download size={15} /> : <Printer size={15} />}
          {busy ? 'Preparing PDF…' : server ? 'Download PDF' : 'Print / PDF'}
        </button>
        {proposalOnly}
        {onShare && <button type="button" className="btn btn-sm grow justify-center" disabled={busy || disabled} onClick={() => onShare()}>
          <Share2 size={15} /> Share link
        </button>}
      </div>
    </section>
  );
}

export function DisplayOptionsCard({ children }: { children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-head"><h2>Display</h2></div>
      <div className="card-body [&>*]:mb-0 [&_label]:max-w-full [&_label:has(select)]:flex [&_label:has(select)]:w-full [&_label:has(select)]:flex-col [&_label:has(select)]:items-start [&_label:has(select)]:gap-1.5 [&_select]:w-full [&_select]:max-w-full [&_select]:min-w-0">
        {children}
      </div>
    </section>
  );
}

/** "For" (Recipients) card shared between virtual single-document mode and materialized packets. */
export function RecipientsCard({
  parties,
  rolesOf,
  selected,
  disabled,
  onToggle,
}: {
  parties: ReturnType<typeof recipientCandidates>['parties'];
  rolesOf: (partyId: string) => string[];
  selected: string[];
  disabled?: boolean;
  onToggle: (partyId: string, checked: boolean) => void;
}) {
  return (
    <section className="card">
      <div className="card-head"><h2>For</h2></div>
      <div className="card-body grid gap-1.5 text-sm" role="group" aria-label="For">
        {parties.length ? (
          parties.map((p) => (
            <label key={p.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={selected.includes(p.id)}
                disabled={disabled}
                onChange={(e) => onToggle(p.id, e.target.checked)}
              />
              <span>{p.name}</span>
              <span className="text-xs text-muted-foreground">
                {[p.kind === 'account' ? 'Company' : 'Person', ...rolesOf(p.id)].join(' · ')}
              </span>
            </label>
          ))
        ) : (
          <p className="text-muted-foreground">Nobody is linked to this job yet.</p>
        )}
      </div>
    </section>
  );
}

/** Add-parts controls inside the Parts card: dropdown, upload, written page, attachment sources, layout picker. */
export function PartsAddControls({
  jobId,
  bundleReady,
  disabled,
  options,
  layouts,
  attachmentSources,
  onAddOption,
  onAddFiles,
  onOpenWrittenPage,
  onStartFromLayout,
}: {
  jobId: string;
  bundleReady: boolean;
  disabled?: boolean;
  options: PartOptionGroup[];
  layouts: Layout[];
  attachmentSources: AttachmentSource[];
  onAddOption: (key: string) => void;
  onAddFiles: (files: StoredFile[]) => void;
  onOpenWrittenPage: () => void;
  onStartFromLayout: (layoutName: string) => void;
}) {
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileUploadInput = useRef<HTMLInputElement>(null);

  const handleUpload = async (fileList: FileList | null) => {
    const list = fileList ? [...fileList] : [];
    if (fileUploadInput.current) fileUploadInput.current.value = '';
    if (!list.length) return;
    setUploadingFiles(true);
    setUploadError('');
    try {
      const stored = await uploadStoredFiles(list);
      if (stored.length) onAddFiles(stored);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not upload files.');
    } finally {
      setUploadingFiles(false);
    }
  };

  return (
    <div className="grid gap-2.5">
      {layouts.length > 0 && (
        <Field label="Use a layout">
          <select value="" disabled={disabled} onChange={e => onStartFromLayout(e.target.value)}>
            <option value="">Choose a layout…</option>
            {layouts.map(l => <option key={l.name} value={l.name}>{l.label}</option>)}
          </select>
        </Field>
      )}
      <details className="rounded-md border">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Add a part</summary>
        <div className="grid gap-2.5 px-3 pb-3">
          <Field label="From this job or templates">
            <select value="" onChange={(e) => onAddOption(e.target.value)} disabled={disabled || !bundleReady || !options.length}>
              <option value="">{options.length ? 'Choose a document, page or file…' : 'Nothing more to add'}</option>
              {options.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map((item) => (
                    <option key={item.key} value={item.key}>{item.label}</option>
                  ))}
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
            onChange={(e) => void handleUpload(e.target.files)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn"
              disabled={disabled || uploadingFiles}
              onClick={() => fileUploadInput.current?.click()}
            >
              {uploadingFiles ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              {uploadingFiles ? 'Uploading…' : 'Upload PDF or image'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={onOpenWrittenPage}
            >
              <FilePlus2 size={14} /> Write a page
            </button>
            {attachmentSources.map(({ id, label, component: Offer }) => (
              <Offer key={id} jobId={jobId} buttonLabel={`Add from ${label}`} onPick={onAddFiles} />
            ))}
          </div>
        </div>
      </details>
      {uploadError && <p role="alert" className="text-xs text-destructive">{uploadError}</p>}

    </div>
  );
}

/** Modal to add or edit a written Markdown page inside a packet (virtual or materialized). */
export function WrittenPageModal({
  initial,
  validate,
  onSave,
  onClose,
}: {
  initial: WrittenPageDraft;
  validate: (title: string, text: string) => string;
  onSave: (title: string, text: string, partId?: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [text, setText] = useState(initial.text);
  const editing = !!initial.partId;
  const why = validate(title, text);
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

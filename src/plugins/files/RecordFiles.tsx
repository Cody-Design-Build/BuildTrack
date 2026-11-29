// Files where the work is: a Files tab on a job, and a Files section on a person's, company's
// and document's page, each listing that record's files (filesOn) with Link a file and Unlink.
// Clicking a file opens the Files page's side panel.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Image as ImageIcon, Link2, Unlink } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Empty, Row, Section } from '../../components/Detail';
import { Modal } from '../../components/Page';
import { useStoreOf } from '../../store';
import { useNotable } from '../../notable';
import { fileSize } from '../../files';
import { fmtDate } from '../../model';
import { partyRef, sameRef } from '../../core/notes/notes';
import type { RecordRef } from '../../core/notes/types';
import type { Job, StoredFile } from '../../data';
import { filesOn, linkFiles, storedSubject, targetOf, unlinkFiles, whyNotLinkFiles, type FileEntry, type RecordFile } from './files';
import { useFileEntries } from './useFileEntries';
import type { FilesDb } from './types';
import { FilePanel } from './FilePanel';
import { TagPill } from './Tagging';

/** The files shown in the Link a file dialog at once. */
const FOUND = 8;

const iconOf = (file: StoredFile) => (file.type.startsWith('image/') ? ImageIcon : FileText);

/** A record's files, the side panel for the one opened (looked up afresh each render, so it follows changes), and Unlink. */
function useRecordFiles(on: RecordRef) {
  const { update } = useStoreOf<FilesDb>();
  const notable = useNotable();
  const { entries } = useFileEntries();
  const files = filesOn(entries, on);
  const [shown, setShown] = useState('');
  const [open, setOpen] = useState(false);
  const entry = entries.find((e) => e.file.fileId === shown);
  return {
    entries,
    files,
    show: (fileId: string) => (setShown(fileId), setOpen(true)),
    unlink: (file: StoredFile) => update((d) => unlinkFiles(d, notable, [storedSubject(file)], on)),
    panel: <FilePanel entry={entry} open={open && !!entry} onOpenChange={setOpen} />,
  };
}

/** Where a file on this page comes from: the records under it that hold or link it, linked to their pages; the record itself reads Linked (or Attached, when it holds the file). */
function From({ file, on }: { file: RecordFile; on: RecordRef }) {
  const parts = file.places.map((p) =>
    sameRef(p.record, on) ? <span key="here">{p.link ? 'Linked' : 'Attached'}</span> : <Link key={`${p.record.collection}:${p.record.id}`} to={p.href} className="hover:text-primary hover:underline">{p.label}</Link>,
  );
  return <>{parts.flatMap((part, i) => (i ? [', ', part] : [part]))}</>;
}

function FileName({ file, onOpen }: { file: StoredFile; onOpen: (fileId: string) => void }) {
  const Icon = iconOf(file);
  return (
    <button type="button" className="inline-flex max-w-full items-center gap-1.5 text-left font-medium text-primary hover:underline" onClick={() => onOpen(file.fileId)}>
      <Icon size={14} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 break-all">{file.name}</span>
    </button>
  );
}

function UnlinkButton({ file, onUnlink }: { file: StoredFile; onUnlink: (file: StoredFile) => void }) {
  return <button type="button" className="btn btn-sm shrink-0" aria-label={`Unlink ${file.name}`} onClick={() => onUnlink(file)}><Unlink size={14} /> Unlink</button>;
}

/** The Files tab on a job: every file on its documents and linked to it, in a table. */
export function JobFiles({ job }: { job: Job }) {
  const on = { collection: 'jobs', id: job.id };
  const { entries, files, show, unlink, panel } = useRecordFiles(on);
  return (
    <div>
      <div className="toolbar j-tab-bar">
        <LinkFileButton on={on} entries={entries} here={files} />
      </div>
      <div className="table-wrap">
        <table className="grid-table bt-table table-fixed">
          <colgroup>
            <col className="w-[34%]" />
            <col className="w-[26%]" />
            <col className="w-[9rem]" />
            <col className="w-[6rem]" />
            <col className="w-[8rem]" />
            <col className="w-[7rem]" />
          </colgroup>
          <thead>
            <tr>
              <th>File</th>
              <th>On</th>
              <th>Tags</th>
              <th className="num">Size</th>
              <th>Added</th>
              <th><span className="sr-only">Unlink</span></th>
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.entry.file.fileId}>
                <td className="bt-wrap"><FileName file={f.entry.file} onOpen={show} /></td>
                <td className="bt-wrap"><From file={f} on={on} /></td>
                <td><span className="flex max-w-[8rem] flex-wrap gap-1">{f.entry.tags.map((t) => <TagPill key={t.id} tag={t} />)}</span></td>
                <td className="num whitespace-nowrap">{fileSize(f.entry.file.size)}</td>
                <td className="whitespace-nowrap">{fmtDate(f.entry.file.uploaded)}</td>
                <td>{f.link && <UnlinkButton file={f.entry.file} onUnlink={unlink} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {files.length === 0 && <div className="wt-empty">Files attached to this job's bills, bid packages, bids and signed proposals show here, and any file can be linked to it.</div>}
      </div>
      {panel}
    </div>
  );
}

/** A record's files as a short list: name, where each is from, its tags, and Unlink for a file linked here. */
function FileList({ files, on, onOpen, onUnlink }: { files: RecordFile[]; on: RecordRef; onOpen: (fileId: string) => void; onUnlink: (file: StoredFile) => void }) {
  return (
    <ul aria-label="Files" className="flex flex-col">
      {files.map((f) => (
        <li key={f.entry.file.fileId}>
          <Row className="items-start">
            <div className="min-w-0 grow text-sm">
              <FileName file={f.entry.file} onOpen={onOpen} />
              <div className="text-xs text-muted-foreground"><From file={f} on={on} /></div>
              {f.entry.tags.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{f.entry.tags.map((t) => <TagPill key={t.id} tag={t} />)}</div>}
            </div>
            {f.link && <UnlinkButton file={f.entry.file} onUnlink={onUnlink} />}
          </Row>
        </li>
      ))}
    </ul>
  );
}

/** The Files section on a person's or company's page: the files on their documents and linked to them. */
export function PartyFiles({ partyId }: { partyId: string }) {
  const { db } = useStoreOf<FilesDb>();
  const on = partyRef(db, partyId)[0];
  return on ? <PartyFilesOf on={on} /> : null;
}

function PartyFilesOf({ on }: { on: RecordRef }) {
  const { entries, files, show, unlink, panel } = useRecordFiles(on);
  return (
    <Section title="Files" count={files.length} action={<LinkFileButton on={on} entries={entries} here={files} />}>
      {files.length === 0 ? <Empty>No files</Empty> : <FileList files={files} on={on} onOpen={show} onUnlink={unlink} />}
      {panel}
    </Section>
  );
}

/** The Files section on a document's page (`recordSections`): its attachments and the files linked to it. */
export function DocFiles({ collection, id }: RecordRef) {
  const notable = useNotable();
  if (!notable.some((n) => n.collection === collection)) return null;
  return <DocFilesOf on={{ collection, id }} />;
}

function DocFilesOf({ on }: { on: RecordRef }) {
  const { entries, files, show, unlink, panel } = useRecordFiles(on);
  return (
    <section className="card mt-4">
      <div className="card-head">
        <h2>Files</h2>
        <LinkFileButton on={on} entries={entries} here={files} />
      </div>
      <div className="card-body">
        {files.length === 0 ? <p className="text-sm text-muted-foreground">No files on this document yet.</p> : <FileList files={files} on={on} onOpen={show} onUnlink={unlink} />}
      </div>
      {panel}
    </section>
  );
}

/** Link a file: a dialog to find a stored file that isn't on this page yet, by name, and link it to the record. */
function LinkFileButton({ on, entries, here }: { on: RecordRef; entries: FileEntry[]; here: RecordFile[] }) {
  const { db, update } = useStoreOf<FilesDb>();
  const notable = useNotable();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [why, setWhy] = useState('');
  const label = targetOf(db, notable, on)?.label ?? 'this record';
  const onPage = new Set(here.map((f) => f.entry.file.fileId));
  const linkable = entries.filter((e) => !onPage.has(e.file.fileId)).sort((a, b) => b.file.uploaded.localeCompare(a.file.uploaded));
  const q = query.trim().toLowerCase();
  const found = linkable.filter((e) => e.file.name.toLowerCase().includes(q)).slice(0, FOUND);
  const link = (e: FileEntry) => {
    const subject = storedSubject(e.file);
    const reason = whyNotLinkFiles(db, notable, [subject], on);
    if (reason) return setWhy(reason);
    update((d) => linkFiles(d, notable, [subject], on));
    setOpen(false);
  };
  const start = () => (setQuery(''), setWhy(''), setOpen(true));
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={start}><Link2 size={14} /> Link a file</button>
      {open && (
        <Modal title={`Link a file to ${label}`} onClose={() => setOpen(false)}>
          {linkable.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {entries.length === 0 ? 'No files are stored yet. Attach one on a bill, bid package, bid or proposal, then link it here.' : `Every stored file is already on ${label}.`}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Input value={query} autoFocus aria-label="Find a file" placeholder="File name…" onChange={(e) => setQuery(e.target.value)} />
              {/* contain: a long file name truncates instead of widening the dialog past a phone's screen */}
              <ul aria-label="Files to link" className="flex flex-col rounded-md border p-1 [contain:inline-size]">
                {found.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">No file matches.</li>}
                {found.map((e) => {
                  const Icon = iconOf(e.file);
                  return (
                    <li key={e.file.fileId}>
                      <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted" aria-label={`Link ${e.file.name}`} onClick={() => link(e)}>
                        <Icon size={14} className="shrink-0 text-muted-foreground" />
                        <span className="min-w-0 grow truncate">{e.file.name}</span>
                        <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{e.places[0]?.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {why && <p role="alert" className="text-sm text-destructive">{why}</p>}
        </Modal>
      )}
    </>
  );
}

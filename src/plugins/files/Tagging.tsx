// Tagging and linking files, wherever files are chosen: the Files page's selected rows and the
// side panel's one file. Each control applies the rules in files.ts.
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Link2, Tag, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Modal } from '../../components/Page';
import { Pill } from '../../components/Status';
import { useStoreOf } from '../../store';
import { findRecords, useNotable } from '../../notable';
import type { RecordRef } from '../../core/notes/types';
import { words } from '../../core/history/describe';
import { linkFiles, storedSubject, tagFiles, untagFiles, whyNotLinkFiles, type FileEntry } from './files';
import type { FileTag, FilesDb } from './types';

/** A tag as a coloured label, in the theme's shade of its colour. */
export function TagPill({ tag, onRemove }: { tag: FileTag; onRemove?: () => void }) {
  if (!onRemove) return <Pill label={tag.name} color={`var(--c-${tag.color})`} />;
  return (
    <span className="inline-flex items-center gap-0.5">
      <Pill label={tag.name} color={`var(--c-${tag.color})`} />
      <button type="button" className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Remove tag ${tag.name}`} onClick={onRemove}>
        <X className="size-3" />
      </button>
    </span>
  );
}

/**
 * A menu of the company's tags for the chosen files: a tag every one of them has is ticked, and
 * choosing it takes it off them all; choosing any other tag adds it to every one.
 */
export function TagMenu({ files, label = 'Tag' }: { files: FileEntry[]; label?: string }) {
  const { db, update } = useStoreOf<FilesDb>();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="btn btn-sm"><Tag size={14} /> {label}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>{files.length === 1 ? 'Tags on this file' : `Tags on ${files.length} files`}</DropdownMenuLabel>
        {db.fileTags.map((t) => {
          const on = files.filter((f) => f.tags.some((x) => x.id === t.id)).length;
          const all = on === files.length;
          return (
            <DropdownMenuCheckboxItem
              key={t.id}
              checked={all ? true : on ? 'indeterminate' : false}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={() => update((d) => (all ? untagFiles(d, files.map((f) => f.ref), [t.id]) : tagFiles(d, files.map((f) => storedSubject(f.file)), [t.id])))}
            >
              <TagPill tag={t} />
            </DropdownMenuCheckboxItem>
          );
        })}
        {db.fileTags.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem asChild>
          <Link to="/settings?section=files">{db.fileTags.length ? 'Manage tags…' : 'Make the first tag…'}</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Find a job, person, company or document by name, and choose it. */
export function RecordFinder({ onPick, skip, label = 'Find a record to link' }: { onPick: (ref: RecordRef) => void; skip?: (ref: RecordRef) => boolean; label?: string }) {
  const { db } = useStoreOf<FilesDb>();
  const notable = useNotable();
  const id = useId();
  const [query, setQuery] = useState('');
  const found = findRecords(db, notable, query, skip);
  const pick = (ref: RecordRef) => (onPick(ref), setQuery(''));
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        value={query}
        aria-label={label}
        aria-controls={`${id}-found`}
        placeholder="Job, person, company or document…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), found[0] && pick(found[0].ref));
          if (e.key === 'Escape' && query) (e.stopPropagation(), setQuery(''));
        }}
      />
      {query.trim() && (
        <ul id={`${id}-found`} aria-label="Records to link" className="flex flex-col rounded-md border p-1">
          {found.length === 0 && <li className="px-2 py-1.5 text-sm text-muted-foreground">Nothing matches.</li>}
          {found.map((l) => (
            <li key={`${l.ref.collection}:${l.ref.id}`}>
              <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted" aria-label={`Link to ${l.label}`} onClick={() => pick(l.ref)}>
                <span className="grow truncate">{l.label}</span>
                <span className="text-xs text-muted-foreground">{words(l.ref.collection)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Link button for chosen files: a dialog to find the record, which links every one of them to it. */
export function LinkButton({ files, onLinked }: { files: FileEntry[]; onLinked?: () => void }) {
  const { db, update } = useStoreOf<FilesDb>();
  const notable = useNotable();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState('');
  const link = (to: RecordRef) => {
    const subjects = files.map((f) => storedSubject(f.file));
    const reason = whyNotLinkFiles(db, notable, subjects, to);
    if (reason) return setWhy(reason);
    update((d) => linkFiles(d, notable, subjects, to));
    setOpen(false);
    onLinked?.();
  };
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => (setWhy(''), setOpen(true))}><Link2 size={14} /> Link</button>
      {open && (
        <Modal title={files.length === 1 ? `Link ${files[0].file.name}` : `Link ${files.length} files`} onClose={() => setOpen(false)}>
          <p className="text-sm text-muted-foreground">Choose the job, person, company or document {files.length === 1 ? 'it belongs' : 'they belong'} with. A file can be linked to any number of records.</p>
          <RecordFinder onPick={link} />
          {why && <p role="alert" className="text-sm text-destructive">{why}</p>}
        </Modal>
      )}
    </>
  );
}

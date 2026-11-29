// Tagging and linking files, wherever files are chosen: the Files page's selected rows and the
// side panel's one file; and the form for a tag, in Settings → Files and on the fly from the Tag
// menu. Each control applies the rules in files.ts.
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Link2, Plus, Tag, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Field, Modal } from '../../components/Page';
import { Pill } from '../../components/Status';
import { useStoreOf } from '../../store';
import { findRecords, useNotable } from '../../notable';
import type { RecordRef } from '../../core/notes/types';
import { words } from '../../core/history/describe';
import { SLOTS } from '../../colors';
import { plural } from '../../model';
import { linkFiles, newTag, putTag, subjectOf, tagFiles, tagFilesWithNew, untagFiles, whyNotLinkFiles, whyNotPutTag, type FileEntry } from './files';
import type { FileTag, FilesDb } from './types';

/** A tag as a coloured label, in the theme's shade of its colour. */
export function TagPill({ tag, onRemove }: { tag: FileTag; onRemove?: () => void }) {
  if (!onRemove) return <span className="inline-flex min-w-0 max-w-full" title={tag.name}><Pill label={tag.name} color={`var(--c-${tag.color})`} /></span>;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-0.5" title={tag.name}>
      <Pill label={tag.name} color={`var(--c-${tag.color})`} />
      <button type="button" className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Remove tag ${tag.name}`} onClick={onRemove}>
        <X className="size-3" />
      </button>
    </span>
  );
}

/**
 * A menu of the company's tags for the chosen files: a tag every one of them has is ticked, and
 * choosing it takes it off them all; choosing any other tag adds it to every one. New tag… makes a
 * tag and puts it on them in one go.
 */
export function TagMenu({ files, label = 'Tag' }: { files: FileEntry[]; label?: string }) {
  const { db, update } = useStoreOf<FilesDb>();
  const [making, setMaking] = useState(false);
  const subjects = files.map(subjectOf);
  return (
    <>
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
                onCheckedChange={() => update((d) => (all ? untagFiles(d, subjects, [t.id]) : tagFiles(d, subjects, [t.id])))}
              >
                <TagPill tag={t} />
              </DropdownMenuCheckboxItem>
            );
          })}
          {db.fileTags.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setMaking(true)}><Plus size={14} /> New tag…</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/settings?section=files">Manage tags…</Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {making && (
        <Modal title={files.length === 1 ? `New tag for ${files[0].file.name}` : `New tag for ${files.length} files`} onClose={() => setMaking(false)}>
          <TagForm tag={newTag()} save={(d, t) => tagFilesWithNew(d, t, subjects)} onDone={() => setMaking(false)} />
        </Modal>
      )}
    </>
  );
}

/** A tag's name, colour and what it's for. Saving applies `save` (putTag unless given), which adds the tag or changes the one with its id. */
export function TagForm({ tag, onDone, save = putTag }: { tag: FileTag; onDone: () => void; save?: (d: FilesDb, tag: FileTag) => FilesDb }) {
  const { db, update } = useStoreOf<FilesDb>();
  const [draft, setDraft] = useState(tag);
  const isNew = !db.fileTags.some((t) => t.id === tag.id);
  const why = whyNotPutTag(db, draft);
  const submit = () => {
    if (why) return;
    update((d) => save(d, draft));
    onDone();
  };
  return (
    <form
      aria-label={isNew ? 'New tag' : `Edit ${tag.name}`}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="field-row">
        <Field label="Name">
          <input value={draft.name} autoFocus onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        <Field label="Colour">
          <select value={draft.color} onChange={(e) => setDraft({ ...draft, color: e.target.value as FileTag['color'] })}>
            {SLOTS.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
          </select>
        </Field>
      </div>
      <Field label="What it's for">
        <textarea rows={2} value={draft.description} placeholder="Which files get this tag" onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
      </Field>
      {why && draft.name.trim() && <p className="text-xs text-destructive" role="status">{why}</p>}
      <div className="flex min-w-0 items-center justify-end gap-2">
        {draft.name.trim() && <span className="mr-auto min-w-0"><TagPill tag={{ ...draft, name: draft.name.trim() }} /></span>}
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!!why}>{isNew ? 'Add tag' : 'Save'}</button>
      </div>
    </form>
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
    const subjects = files.map(subjectOf);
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

/** The bar for chosen files: how many, Tag, Link and Clear. It stays in reach, just under the app's top bar, while the list scrolls under it. */
export function ChosenFiles({ files, onClear }: { files: FileEntry[]; onClear: () => void }) {
  return (
    <div className="toolbar sticky top-[var(--top-h)] z-10 mt-3 flex-wrap rounded-md border bg-card px-3 py-2 shadow-sm" role="group" aria-label="Chosen files">
      <span className="text-sm font-medium">{plural(files.length, 'file')} chosen</span>
      <TagMenu files={files} />
      <LinkButton files={files} onLinked={onClear} />
      <span className="grow" />
      <button type="button" className="btn btn-sm" onClick={onClear}>Clear</button>
    </div>
  );
}

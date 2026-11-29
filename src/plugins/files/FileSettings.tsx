// Settings → Files: the company's tags for files, each with a colour and what it's for (people
// see it here, agents read it).
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { SettingsCard } from '../../pages/SettingsCard';
import { Field } from '../../components/Page';
import { useStoreOf } from '../../store';
import { SLOTS } from '../../colors';
import { plural } from '../../model';
import { newTag, putTag, removeTag, tagCounts, whyNotPutTag } from './files';
import type { FileTag, FilesDb } from './types';
import { TagPill } from './Tagging';

export function FileSettings() {
  const { db, update } = useStoreOf<FilesDb>();
  const [editing, setEditing] = useState<FileTag>();
  const counts = tagCounts(db);
  const remove = (t: FileTag) => {
    const n = counts.get(t.id) ?? 0;
    if (n && !confirm(`Delete the tag ${t.name}? It comes off ${plural(n, 'file')}.`)) return;
    update((d) => removeTag(d, t.id));
  };
  return (
    <SettingsCard title="Tags" note="Tags sort files across jobs: Plans, Permit, Insurance… Anyone on the team can tag a file on the Files page. Say what each tag is for: agents read it too.">
      <ul className="flex flex-col divide-y" aria-label="Tags">
        {db.fileTags.map((t) =>
          editing?.id === t.id ? (
            <li key={t.id} className="py-3"><TagForm tag={editing} onDone={() => setEditing(undefined)} /></li>
          ) : (
            <li key={t.id} className="flex items-start gap-3 py-3">
              <div className="min-w-0 grow space-y-1">
                <div className="flex items-center gap-2">
                  <TagPill tag={t} />
                  <span className="text-xs text-muted-foreground">{plural(counts.get(t.id) ?? 0, 'file')}</span>
                </div>
                {t.description && <p className="text-sm text-muted-foreground">{t.description}</p>}
              </div>
              <button type="button" className="btn btn-sm" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}>Edit</button>
              <button type="button" className="btn btn-sm" aria-label={`Delete ${t.name}`} onClick={() => remove(t)}>Delete</button>
            </li>
          ),
        )}
      </ul>
      {!db.fileTags.length && !editing && <p className="text-sm text-muted-foreground">No tags yet.</p>}
      {editing && !db.fileTags.some((t) => t.id === editing.id) ? (
        <div className="border-t pt-3"><TagForm tag={editing} onDone={() => setEditing(undefined)} /></div>
      ) : (
        <div className="row-end mt-2">
          <button type="button" className="btn" onClick={() => setEditing(newTag())}><Plus size={14} /> New tag</button>
        </div>
      )}
    </SettingsCard>
  );
}

function TagForm({ tag, onDone }: { tag: FileTag; onDone: () => void }) {
  const { db, update } = useStoreOf<FilesDb>();
  const [draft, setDraft] = useState(tag);
  const isNew = !db.fileTags.some((t) => t.id === tag.id);
  const why = whyNotPutTag(db, draft);
  const save = () => {
    if (why) return;
    update((d) => putTag(d, draft));
    onDone();
  };
  return (
    <form
      aria-label={isNew ? 'New tag' : `Edit ${tag.name}`}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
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
      <div className="flex items-center justify-end gap-2">
        {why && draft.name.trim() && <p className="mr-auto text-xs text-destructive" role="status">{why}</p>}
        {draft.name.trim() && <TagPill tag={{ ...draft, name: draft.name.trim() }} />}
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!!why}>{isNew ? 'Add tag' : 'Save'}</button>
      </div>
    </form>
  );
}

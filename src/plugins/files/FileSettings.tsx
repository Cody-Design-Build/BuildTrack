// Settings → Files: the company's Dropbox connection (./DropboxSettings.tsx), its job folder
// template (./FolderTemplate.tsx), then its tags for files, each with a colour and what it's for
// (people see it here, agents read it).
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { SettingsCard } from '../../pages/SettingsCard';
import { useStoreOf } from '../../store';
import { plural } from '../../model';
import { newTag, removeTag, tagCounts } from './files';
import type { FileTag, FilesDb } from './types';
import { TagForm, TagPill } from './Tagging';
import { useFileEntries } from './useFileEntries';
import { DropboxSettings } from './DropboxSettings';
import { FolderTemplate } from './FolderTemplate';

export function FileSettings() {
  const { db, update } = useStoreOf<FilesDb>();
  const [editing, setEditing] = useState<FileTag>();
  const { entries } = useFileEntries();
  const counts = tagCounts(entries);
  const remove = (t: FileTag) => {
    const n = counts.get(t.id) ?? 0;
    if (n && !confirm(`Delete the tag ${t.name}? It comes off ${plural(n, 'file')}.`)) return;
    update((d) => removeTag(d, t.id));
  };
  return (
    <>
      <DropboxSettings />
      <FolderTemplate />
      <SettingsCard title="Tags" note="Tags sort files across jobs: Plans, Permit, Insurance… Anyone on the team can tag a file on the Files page. Say what each tag is for: agents read it too.">
        <ul className="flex flex-col divide-y" aria-label="Tags">
          {db.fileTags.map((t) =>
            editing?.id === t.id ? (
              <li key={t.id} className="py-3"><TagForm tag={editing} onDone={() => setEditing(undefined)} /></li>
            ) : (
              <li key={t.id} className="flex items-start gap-3 py-3">
                <div className="min-w-0 grow space-y-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <TagPill tag={t} />
                    <span className="shrink-0 text-xs text-muted-foreground">{plural(counts.get(t.id) ?? 0, 'file')}</span>
                  </div>
                  {t.description && <p className="text-sm break-words text-muted-foreground">{t.description}</p>}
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
    </>
  );
}

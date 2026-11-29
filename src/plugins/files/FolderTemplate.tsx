// Settings → Files → Job folders: the company's template for each job's Dropbox folder, its name
// and the subfolders made inside it, with what goes in each. Everyone sees it; owners and admins
// change it, and link existing jobs to the folders already in Dropbox (./MatchFolders.tsx).
import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { SettingsCard } from '../../pages/SettingsCard';
import { Field } from '../../components/Page';
import { useStoreOf } from '../../store';
import { TEMPLATE_FOLDERS_MAX } from '../../files-server/api';
import { attachmentKinds, usePlugins } from '../registry';
import { folderName, HOLDS_MAX, jobTemplate, NEW, PLACEHOLDERS, putTemplate, uploadsTo, uploadSubfolder, whyNotTemplate } from './folders';
import { uid } from '../../model';
import type { FilesDb, FolderTemplate as Template } from './types';
import type { AttachmentKind } from '../sdk';

import { hasFilesService, useFilesAdmin } from './client';
import { MatchFolders } from './MatchFolders';

/** `uploads` with `collection` sent to the subfolder `id`, or to the job's folder when `id` is ''. */
function withUpload(uploads: Template['uploads'], collection: string, id: string): Record<string, string> {
  const { [collection]: _, ...rest } = uploads ?? {};
  return id ? { ...rest, [collection]: id } : rest;
}

const EMPTY: Template = { id: 'jobs', name: '{address}', subfolders: [], uploads: {} };
/** The template as the form edits it: with where each kind of attachment goes written out, even for a template saved before it chose. */
const editable = (t: Template): Template => ({ ...structuredClone(t), uploads: { ...uploadsTo(t) } });

export function FolderTemplate() {
  const { db } = useStoreOf<FilesDb>();
  const admin = useFilesAdmin();
  const t = jobTemplate(db);
  const kinds = attachmentKinds(usePlugins());
  const [editing, setEditing] = useState<Template>();
  // a job to show what the name comes to: the newest that has an address
  const example = [...db.jobs].reverse().find((j) => j.address.trim()) ?? db.jobs[0];
  return (
    <SettingsCard title="Job folders" note="Each job's folder in Dropbox is named and laid out from this template, inside the Jobs folder. Anyone on the team can make a job's folder from its Files tab. BuildTrack never renames, moves or deletes a folder.">
      {editing ? <TemplateForm draft={editing} onChange={setEditing} onDone={() => setEditing(undefined)} example={example} kinds={kinds} /> : (
        <>
          {!t && <p className="text-sm text-muted-foreground">No template yet.</p>}
          {t && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" aria-label="Job folder template">
              <dt className="text-muted-foreground">Named</dt>
              <dd className="min-w-0 break-words"><code>{t.name}</code>{example && <span className="text-muted-foreground">, such as “{folderName(t, example)}”</span>}</dd>
              <dt className="text-muted-foreground">Holds</dt>
              <dd className="min-w-0">
                {t.subfolders.length ? (
                  <ul aria-label="Template subfolders" className="space-y-1">
                    {t.subfolders.map((f) => <li key={f.id} className="break-words"><span className="font-medium">{f.name}</span>{f.holds && <span className="text-muted-foreground">: {f.holds}</span>}</li>)}
                  </ul>
                ) : 'No subfolders'}
              </dd>
              {kinds.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Attachments</dt>
                  <dd className="min-w-0">
                    <ul aria-label="Where attachments go" className="space-y-1">
                      {kinds.map((k) => <li key={k.collection} className="break-words">{k.label}: <span className="font-medium">{uploadSubfolder(t, k.collection)?.name ?? "the job's folder"}</span></li>)}
                    </ul>
                  </dd>
                </>
              )}
            </dl>
          )}
          {admin && (
            <div className="row-end mt-3 flex-wrap gap-2">
              {hasFilesService && t && <MatchFolders template={t} />}
              <button type="button" className="btn" onClick={() => setEditing(editable(t ?? EMPTY))}>Edit template</button>
            </div>
          )}
        </>
      )}
    </SettingsCard>
  );
}

function TemplateForm({ draft, onChange, onDone, example, kinds }: { draft: Template; onChange: (t: Template) => void; onDone: () => void; example?: FilesDb['jobs'][number]; kinds: AttachmentKind[] }) {
  const { db, update } = useStoreOf<FilesDb>();
  const saved = jobTemplate(db);
  const [why, setWhy] = useState('');
  const set = (patch: Partial<Template>) => (onChange({ ...draft, ...patch }), setWhy(''));
  const setSub = (i: number, patch: Partial<Template['subfolders'][number]>) => set({ subfolders: draft.subfolders.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const move = (i: number, by: number) => {
    const subs = [...draft.subfolders];
    [subs[i], subs[i + by]] = [subs[i + by], subs[i]];
    set({ subfolders: subs });
  };
  const save = () => {
    const reason = whyNotTemplate(draft, example);
    if (reason) return setWhy(reason);
    update((d) => putTemplate(d, draft));
    onDone();
  };
  const preview = example && !whyNotTemplate({ ...draft, subfolders: [] }, example) ? folderName(draft, example) : '';
  return (
    <form aria-label="Edit job folder template" className="space-y-4" onSubmit={(e) => (e.preventDefault(), save())} onKeyDown={(e) => e.key === 'Escape' && onDone()}>
      <div>
        <Field label="Folder name">
          <input value={draft.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <p className="form-note mt-1 text-muted-foreground">Use {PLACEHOLDERS.join(', ')}.{preview && ` ${example!.name} would get “${preview}”.`}</p>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Subfolders</legend>
        {draft.subfolders.map((f, i) => (
          <div key={f.id} className="flex flex-wrap items-end gap-2 rounded-md border p-2">
            <div className="min-w-0 grow basis-32">
              <Field label="Name"><input value={f.name} maxLength={100} onChange={(e) => setSub(i, { name: e.target.value })} /></Field>
            </div>
            <div className="min-w-0 grow-[3] basis-56">
              <Field label="What goes in it"><input value={f.holds} maxLength={HOLDS_MAX} onChange={(e) => setSub(i, { holds: e.target.value })} /></Field>
            </div>
            <div className="flex gap-1">
              <button type="button" className="btn btn-sm" aria-label={`Move ${f.name || 'subfolder'} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
              <button type="button" className="btn btn-sm" aria-label={`Move ${f.name || 'subfolder'} down`} disabled={i === draft.subfolders.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
              <button type="button" className="btn btn-sm" aria-label={`Remove ${f.name || 'subfolder'}`} onClick={() => set({ subfolders: draft.subfolders.filter((_, j) => j !== i) })}><X size={14} /></button>
            </div>
          </div>
        ))}
        {draft.subfolders.length < TEMPLATE_FOLDERS_MAX && (
          <button type="button" className="btn btn-sm" onClick={() => set({ subfolders: [...draft.subfolders, { id: uid(NEW), name: '', holds: '' }] })}><Plus size={14} /> Add subfolder</button>
        )}
      </fieldset>
      {kinds.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">Where attachments go</legend>
          <p className="form-note text-muted-foreground">With Dropbox connected, a file attached to a job's bill, bid package or bid goes to the job's folder, into the subfolder chosen here. Signed proposals are always kept in BuildTrack.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {kinds.map((k) => (
              <Field key={k.collection} label={k.label}>
                <select value={draft.uploads?.[k.collection] ?? ''} onChange={(e) => set({ uploads: withUpload(draft.uploads, k.collection, e.target.value) })}>
                  <option value="">The job's folder</option>
                  {draft.subfolders.filter((f) => f.name.trim()).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </Field>
            ))}
          </div>
        </fieldset>
      )}
      <p className="form-note text-muted-foreground">Folders already made keep their names: a subfolder renamed here is matched to the one made before, which shows as named differently.</p>
      {why && <p role="alert" className="text-sm text-destructive">{why}</p>}
      <div className="row-end gap-2">
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button type="submit" className="btn primary" disabled={JSON.stringify(saved && editable(saved)) === JSON.stringify(draft)}>Save template</button>
      </div>
    </form>
  );
}

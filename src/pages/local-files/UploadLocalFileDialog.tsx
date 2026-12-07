// Explicit cloud-crossing modal to upload a watched local file into BuildTrack storage
// and attach it to a Job, Project, or Contact without touching Dropbox sync.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Briefcase, Building2, CheckCircle2, FolderKanban, Loader2, Upload, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Modal } from '../../components/Page';
import { desktop, type LocalFilePreview } from '../../desktop';
import { fileSize, MAX_FILE_BYTES, putFile } from '../../files';
import { uid } from '../../model';
import { linkOf, useNotable } from '../../notable';
import { useStoreOf } from '../../store';
import type { RecordRef } from '../../core/notes/types';
import { attachStoredFile, type StoredFilesDb } from '../../core/files/stored';

type TargetTab = 'jobs' | 'projects' | 'contacts';

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

export function UploadLocalFileDialog({
  file,
  onClose,
}: {
  file: LocalFilePreview;
  onClose: () => void;
}) {
  const { db, update } = useStoreOf<StoredFilesDb>();
  const notable = useNotable();
  const hasProjects = notable.some((n) => n.collection === 'projects');

  const [tab, setTab] = useState<TargetTab>('jobs');
  const [query, setQuery] = useState('');
  const [showCompletedJobs, setShowCompletedJobs] = useState(false);
  const [selected, setSelected] = useState<{ ref: RecordRef; label: string; href?: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneTarget, setDoneTarget] = useState<{ label: string; href?: string } | null>(null);

  const tooLarge = file.size > MAX_FILE_BYTES;
  const completedJobCount = useMemo(
    () => db.jobs.filter((j) => j.status === 'Completed').length,
    [db.jobs],
  );

  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (tab === 'jobs') {
      return db.jobs
        .filter((j) => showCompletedJobs || j.status !== 'Completed')
        .filter((j) => !q || j.name.toLowerCase().includes(q) || j.address.toLowerCase().includes(q))
        .map((j) => ({
          ref: { collection: 'jobs', id: j.id } as RecordRef,
          label: j.name,
          meta: j.status,
          href: `/jobs/${j.id}`,
        }));
    }
    if (tab === 'projects') {
      const rawProjects = ((db as unknown as Record<string, unknown[]>).projects ?? []) as Array<{
        id: string;
        name?: string;
        status?: string;
      }>;
      return rawProjects
        .filter((p) => p.status !== 'Done' && p.status !== 'Archived')
        .filter((p) => !q || (p.name ?? '').toLowerCase().includes(q))
        .flatMap((p) => {
          const info = linkOf(db, notable, { collection: 'projects', id: p.id });
          if (!info) return [];
          return [{ ref: info.ref, label: info.label, meta: p.status ?? 'Project', href: info.href }];
        });
    }
    const people = db.people
      .map((p) => ({
        ref: { collection: 'people', id: p.id } as RecordRef,
        label: `${p.firstName} ${p.lastName}`.trim() || p.email,
        meta: 'Person',
        href: `/people/${p.id}`,
      }))
      .filter((x) => !q || x.label.toLowerCase().includes(q));
    const accounts = db.accounts
      .map((a) => ({
        ref: { collection: 'accounts', id: a.id } as RecordRef,
        label: a.name,
        meta: 'Company',
        href: `/accounts/${a.id}`,
      }))
      .filter((x) => !q || x.label.toLowerCase().includes(q));
    return [...people, ...accounts].slice(0, 60);
  }, [db, notable, query, showCompletedJobs, tab]);

  const handleUpload = async () => {
    const bridge = desktop();
    if (!bridge || !selected || uploading || tooLarge) return;
    setUploading(true);
    setError(null);
    try {
      const payload = await bridge.readLocalFileBytes(file.path);
      const blob = base64ToBlob(payload.base64, payload.mimeType);
      const fileId = uid('file');
      await putFile(fileId, blob);
      const stored = {
        fileId,
        name: payload.name,
        type: payload.mimeType,
        size: payload.size,
        uploaded: new Date().toISOString(),
      };
      update((d) => attachStoredFile(d, notable, stored, selected.ref));
      setDoneTarget({ label: selected.label, href: selected.href });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload file to BuildTrack.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal title="Attach local file to BuildTrack" onClose={onClose}>
      <div className="flex flex-col gap-3.5">
        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Copies <strong className="font-semibold text-foreground">{file.name}</strong> ({fileSize(file.size)})
          into your team&apos;s shared BuildTrack storage and links it to the record you choose below.
        </div>

        {tooLarge && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            This file is {fileSize(file.size)}, which exceeds BuildTrack&apos;s {fileSize(MAX_FILE_BYTES)} upload limit.
          </div>
        )}

        {doneTarget ? (
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-4">
            <div className="flex items-center gap-2 text-sm font-medium text-[var(--success-strong)]">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>Attached {file.name} to {doneTarget.label}</span>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {doneTarget.href && (
                <Button size="sm" variant="outline" asChild>
                  <Link to={doneTarget.href} onClick={onClose}>Open {doneTarget.label}</Link>
                </Button>
              )}
              <Button size="sm" onClick={onClose}>Done</Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={tab === 'jobs' ? 'default' : 'outline'}
                className="h-7 gap-1.5 px-2.5 text-xs"
                onClick={() => { setTab('jobs'); setSelected(null); }}
              >
                <Briefcase className="size-3.5" />
                Jobs
              </Button>
              {hasProjects && (
                <Button
                  type="button"
                  size="sm"
                  variant={tab === 'projects' ? 'default' : 'outline'}
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  onClick={() => { setTab('projects'); setSelected(null); }}
                >
                  <FolderKanban className="size-3.5" />
                  Projects
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant={tab === 'contacts' ? 'default' : 'outline'}
                className="h-7 gap-1.5 px-2.5 text-xs"
                onClick={() => { setTab('contacts'); setSelected(null); }}
              >
                <User className="size-3.5" />
                Contacts
              </Button>
            </div>

            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                tab === 'jobs'
                  ? 'Filter jobs…'
                  : tab === 'projects'
                    ? 'Filter open projects…'
                    : 'Filter people or companies…'
              }
              className="h-8 text-sm"
            />

            <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
              {options.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                  No matching records.
                </div>
              ) : (
                options.map((opt) => {
                  const active =
                    selected?.ref.collection === opt.ref.collection && selected?.ref.id === opt.ref.id;
                  return (
                    <button
                      key={`${opt.ref.collection}:${opt.ref.id}`}
                      type="button"
                      onClick={() => setSelected(opt)}
                      className={
                        'flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left text-sm last:border-b-0 ' +
                        (active ? 'bg-primary/10 font-medium text-foreground' : 'hover:bg-muted/50')
                      }
                    >
                      {opt.ref.collection === 'jobs' && <Briefcase className="size-3.5 shrink-0 text-muted-foreground" />}
                      {opt.ref.collection === 'projects' && <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />}
                      {opt.ref.collection === 'people' && <User className="size-3.5 shrink-0 text-muted-foreground" />}
                      {opt.ref.collection === 'accounts' && <Building2 className="size-3.5 shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{opt.meta}</span>
                    </button>
                  );
                })
              )}
            </div>

            {tab === 'jobs' && completedJobCount > 0 && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={showCompletedJobs}
                  onChange={(e) => setShowCompletedJobs(e.target.checked)}
                />
                <span>Show completed jobs ({completedJobCount})</span>
              </label>
            )}

            {error && (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={uploading}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!selected || uploading || tooLarge}
                onClick={() => void handleUpload()}
              >
                {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
                {uploading ? 'Uploading…' : 'Upload & share'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

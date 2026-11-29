// Recording a customer's signature on a budget: the approve dialog, the signed copy, and the
// budget's history.
import { useRef, useState } from 'react';
import { Download, ExternalLink, Eye, FileCheck2, Paperclip, RefreshCw, Trash2 } from 'lucide-react';
import { Modal } from '../../components/Layout';
import { Field } from '../../components/Forms';
import { useStore } from '../../store';
import { useLookups } from '../../lookups';
import { todayYmd } from '../../model';
import { isLinked, type StoredFile } from '../../data';
import type { Budget } from '../../core/money-in/types';
import { approveBudget, budgetLabel, openAlternates, setSignedCopy } from '../../core/money-in/budgets';
import { scheduleProblem } from '../../core/money-in/schedule';
import { MISSING_FILE, fileSize, filesShared } from '../../files';
import { History } from '../../components/History';
import { AttachFrom, openFile, storeUpload, useFileUrl, useLinkedSource } from '../../components/Attachments';

const ACCEPT = 'application/pdf,image/*';

export function ApproveDialog({ budget, onClose }: { budget: Budget; onClose: () => void }) {
  const { db, update } = useStore();
  const L = useLookups();
  const alternates = openAlternates(db, budget);
  const [signedBy, setSignedBy] = useState(L.party.get(budget.partyId)?.name ?? '');
  const [date, setDate] = useState(todayYmd());
  const [file, setFile] = useState<File | null>(null);
  const [linked, setLinked] = useState<StoredFile>();
  const linkedFrom = useLinkedSource(linked?.fileId);
  const chosen = file ?? linked;
  const [decline, setDecline] = useState<Set<string>>(() => new Set(alternates.map((a) => a.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const signedCopy = file ? await storeUpload(file) : linked;
      update((d) => approveBudget(d, budget.id, { signedBy, date, signedCopy, declineIds: [...decline] }));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be saved.');
      setBusy(false);
    }
  };

  return (
    <Modal title={`Approve ${budgetLabel(budget)}`} onClose={onClose}>
      <p className="text-sm text-muted-foreground">Record the customer's signature. The budget stays locked and counts toward the job's contract.</p>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Field label="Signed by">
          <input value={signedBy} onChange={(e) => setSignedBy(e.target.value)} placeholder="Customer's name" />
        </Field>
        <Field label="Date signed">
          <input type="date" value={date} max={todayYmd()} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Signed copy (optional)">
        <input type="file" accept={ACCEPT} onChange={(e) => (setFile(e.target.files?.[0] ?? null), setLinked(undefined))} />
      </Field>
      <div className="-mt-2 flex flex-wrap items-center gap-2">
        <AttachFrom multiple={false} onPick={([f]) => (setLinked(f), setFile(null))} />
        {chosen && <span className="text-xs text-muted-foreground">{chosen.name} · {fileSize(chosen.size)}{linked ? ` · In ${linkedFrom}` : ''}</span>}
      </div>
      {alternates.length > 0 && (
        <fieldset className="rounded-lg border p-3">
          <legend className="px-1 text-sm font-medium">Other proposals still out on this job</legend>
          <p className="mb-2 text-xs text-muted-foreground">The customer chose this one. Mark the others as declined?</p>
          {alternates.map((a) => (
            <label key={a.id} className="flex items-center gap-2 py-0.5 text-sm">
              <input
                type="checkbox"
                checked={decline.has(a.id)}
                onChange={(e) => setDecline((s) => { const n = new Set(s); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })}
              />
              Decline {budgetLabel(a)}{a.title ? ` · ${a.title}` : ''}
            </label>
          ))}
        </fieldset>
      )}
      {scheduleProblem(db, budget) && <p className="text-sm text-destructive">Its payment schedule has a problem: {scheduleProblem(db, budget)} Its document leaves the payments out. You can still record the signature; to correct the schedule, clone this proposal and send the copy.</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="row-end">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy || !signedBy.trim() || !date} onClick={submit}>
          <FileCheck2 size={14} /> {busy ? 'Saving…' : 'Mark as approved'}
        </button>
      </div>
    </Modal>
  );
}

/** The signed copy on a sent or approved budget: view, download, attach, replace or remove it. */
export function SignedCopyCard({ budget, onView }: { budget: Budget; onView: () => void }) {
  const { update } = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const f = budget.signedCopy;
  const url = useFileUrl(f?.fileId);
  const from = useLinkedSource(f?.fileId);
  const canChange = budget.status === 'Sent' || budget.status === 'Approved';
  if (!f && !canChange) return null;

  const upload = async (file: File) => {
    setBusy(true);
    setError('');
    try {
      const stored = await storeUpload(file);
      update((d) => setSignedCopy(d, budget.id, stored));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card mb-4">
      <div className="card-head">
        <h2>Signed copy</h2>
        {canChange && (
          <span className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}>
              {f ? <RefreshCw size={14} /> : <Paperclip size={14} />} {busy ? 'Saving…' : f ? 'Replace' : 'Attach'}
            </button>
            <AttachFrom multiple={false} onPick={([picked]) => update((d) => setSignedCopy(d, budget.id, picked))} />
          </span>
        )}
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) upload(file);
          }}
        />
      </div>
      <div className="card-body">
        {budget.approval && (
          <p className="mb-2 text-sm">
            Signed by <b>{budget.approval.signedBy}</b> on {new Date(`${budget.approval.date}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}.
          </p>
        )}
        {f ? (
          <div className="flex flex-wrap items-center gap-2">
            <FileCheck2 size={16} className="text-muted-foreground" />
            <span className="min-w-0 truncate text-sm font-medium">{f.name}</span>
            <span className="text-xs text-muted-foreground">{[from && `In ${from}`, fileSize(f.size)].filter(Boolean).join(' · ')}</span>
            <span className="grow" />
            {isLinked(f.fileId) ? (
              <button type="button" className="btn btn-sm" onClick={() => void openFile(f)}><ExternalLink size={14} /> Open</button>
            ) : url === 'missing' ? (
              <span className="text-xs text-muted-foreground">{filesShared ? "Not uploaded yet" : "Not stored in this browser"}</span>
            ) : (
              <>
                <button type="button" className="btn btn-sm" onClick={onView} disabled={!url}><Eye size={14} /> View</button>
                <a className="btn btn-sm" href={url || undefined} download={f.name} aria-disabled={!url}><Download size={14} /> Download</a>
              </>
            )}
            {canChange && (
              <button
                type="button"
                className="icon-btn"
                title="Remove signed copy"
                aria-label="Remove signed copy"
                onClick={() => window.confirm(`Remove ${f.name} from ${budgetLabel(budget)}?`) && update((d) => setSignedCopy(d, budget.id, undefined))}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {budget.status === 'Sent'
              ? 'When the customer signs, set the status to Approved to record it and attach the signed copy. You can also attach a copy now.'
              : 'No signed copy attached. Attach the signed PDF or a photo of it.'}
          </p>
        )}
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </div>
    </section>
  );
}

export function SignedCopyViewer({ file }: { file: StoredFile }) {
  const url = useFileUrl(file.fileId);
  const from = useLinkedSource(file.fileId);
  if (from) {
    return (
      <div className="card b-empty flex flex-col items-center gap-2">
        <p>{file.name} is kept in {from}, not in BuildTrack.</p>
        <button type="button" className="btn" onClick={() => void openFile(file)}><ExternalLink size={14} /> Open</button>
      </div>
    );
  }
  if (url === 'missing') return <div className="card b-empty"><p>This signed copy {MISSING_FILE}</p></div>;
  if (!url) return <div className="card b-empty"><p>Loading…</p></div>;
  return file.type.startsWith('image/') ? (
    <img src={url} alt={`Signed copy: ${file.name}`} className="mx-auto max-w-full rounded-md border bg-white" />
  ) : (
    <iframe src={url} title={`Signed copy: ${file.name}`} className="h-[80vh] w-full rounded-md border bg-white" />
  );
}

/** Everything that has happened to a budget, newest first. */
export const BudgetHistory = ({ budget }: { budget: Budget }) => <History match={(a) => a.budgetId === budget.id} empty="No history recorded for this budget yet." />;

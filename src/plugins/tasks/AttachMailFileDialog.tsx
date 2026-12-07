// Compact modal to pull a PDF or image straight from a local email message into BuildTrack
// (Existing Bill, New Draft Bill, Proposal/CO Signed Copy, Draft Packet, or Job Files)
// with zero manual download or re-upload.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Briefcase,
  CheckCircle2,
  FileCheck2,
  FilePlus2,
  Files,
  Loader2,
  Package,
  Paperclip,
  Receipt,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Modal } from '../../components/Page';
import { budgetLabel } from '../../core/money-in/budgets';
import { billAmount, billLabel } from '../../core/money-out/bills';
import {
  desktop,
  type LocalMailAttachment,
  type LocalMailMessage,
  type LocalMailThread,
  type LocalThreadLink,
} from '../../desktop';
import { fileSize, MAX_FILE_BYTES } from '../../files';
import { money, uid } from '../../model';
import { useNotable } from '../../notable';
import { useStoreOf } from '../../store';
import { jobHref } from '../../urls';
import { pullAndUploadMailAttachment } from './mail-attachment-upload';
import { formatAttachmentSize } from './mail-attachments';
import {
  attachFilesToBill,
  attachFilesToBudgetSignedCopy,
  attachFilesToDraftPackage,
  attachStandaloneFiles,
  createDraftBillWithFiles,
  resolveVendorId,
} from './triage-exec';
import type { TasksDb } from './types';

type AttachDestination = 'existing_bill' | 'new_bill' | 'signed_copy' | 'draft_packet' | 'job_files';

interface PackageRow {
  id: string;
  jobId: string;
  name: string;
  status: string;
}

export interface AttachMailFileDialogProps {
  message: LocalMailMessage;
  attachment: LocalMailAttachment;
  attachmentIndex: number;
  thread: LocalMailThread;
  threadLinks: LocalThreadLink[];
  onClose: () => void;
  onAttached?: (summary: string) => void;
}

function defaultJobIdForThread(
  db: TasksDb,
  thread: LocalMailThread,
  links: readonly LocalThreadLink[],
): string {
  const candidates: string[] = [];
  if (thread.linkedJobId) candidates.push(thread.linkedJobId);
  for (const l of links) {
    if (l.collection === 'jobs') candidates.push(l.recordId);
  }
  if (thread.linkedProjectId) {
    const p = db.projects.find((x) => x.id === thread.linkedProjectId);
    if (p?.jobId) candidates.push(p.jobId);
  }
  for (const l of links) {
    if (l.collection === 'projects') {
      const p = db.projects.find((x) => x.id === l.recordId);
      if (p?.jobId) candidates.push(p.jobId);
    }
  }
  for (const id of candidates) {
    if (db.jobs.some((j) => j.id === id)) return id;
  }
  return db.jobs.find((j) => j.status !== 'Completed')?.id ?? db.jobs[0]?.id ?? '';
}

function defaultVendorIdForMessage(
  db: TasksDb,
  message: LocalMailMessage,
  links: readonly LocalThreadLink[],
): string {
  const fromSender = resolveVendorId(db, { fromAddr: message.fromAddr });
  if (fromSender) return fromSender;
  for (const l of links) {
    if (l.collection === 'accounts' || l.collection === 'people') {
      const resolved = resolveVendorId(db, { partyId: l.recordId });
      if (resolved) return resolved;
    }
  }
  return '';
}

function stripFileExt(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim();
}

export function AttachMailFileDialog({
  message,
  attachment,
  attachmentIndex,
  thread,
  threadLinks,
  onClose,
  onAttached,
}: AttachMailFileDialogProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const notable = useNotable();

  const initialJobId = useMemo(
    () => defaultJobIdForThread(db, thread, threadLinks),
    [db, thread, threadLinks],
  );
  const initialVendorId = useMemo(
    () => defaultVendorIdForMessage(db, message, threadLinks),
    [db, message, threadLinks],
  );

  const [jobId, setJobId] = useState(initialJobId);
  const [showCompletedJobs, setShowCompletedJobs] = useState(false);

  const initialBillsCount = useMemo(
    () => db.bills.filter((b) => b.jobId === initialJobId && b.status !== 'Void').length,
    [db.bills, initialJobId],
  );
  const [destination, setDestination] = useState<AttachDestination>(
    initialBillsCount > 0 ? 'existing_bill' : 'new_bill',
  );

  const [selectedBillId, setSelectedBillId] = useState('');
  const [selectedBudgetId, setSelectedBudgetId] = useState('');
  const [selectedPackageId, setSelectedPackageId] = useState('');

  // New Draft Bill fields
  const [vendorId, setVendorId] = useState(initialVendorId);
  const [vendorRef, setVendorRef] = useState('');
  const [billTitle, setBillTitle] = useState(() => thread.subject?.trim() || stripFileExt(attachment.name));
  const [billAmountInput, setBillAmountInput] = useState('');

  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneTarget, setDoneTarget] = useState<{ label: string; href: string } | null>(null);

  const tooLarge = typeof attachment.size === 'number' && attachment.size > MAX_FILE_BYTES;

  const jobs = useMemo(() => {
    const filtered = db.jobs.filter(
      (j) => showCompletedJobs || j.status !== 'Completed' || j.id === jobId,
    );
    return filtered;
  }, [db.jobs, showCompletedJobs, jobId]);

  const completedJobCount = useMemo(
    () => db.jobs.filter((j) => j.status === 'Completed').length,
    [db.jobs],
  );

  const vendorAccounts = useMemo(() => {
    const isVendorLike = (types: string[]) =>
      types.some((t) => ['Vendor', 'Subcontractor', 'Supplier'].includes(t));
    return [...db.accounts].sort((a, b) => {
      const aV = isVendorLike(a.types) ? 0 : 1;
      const bV = isVendorLike(b.types) ? 0 : 1;
      if (aV !== bV) return aV - bV;
      return a.name.localeCompare(b.name);
    });
  }, [db.accounts]);

  const jobBills = useMemo(() => {
    if (!jobId) return [];
    const rank = (status: string) => (status === 'Draft' ? 0 : status === 'Open' ? 1 : status === 'Paid' ? 2 : 3);
    return db.bills
      .filter((b) => b.jobId === jobId && b.status !== 'Void')
      .sort((a, b) => rank(a.status) - rank(b.status) || b.updated.localeCompare(a.updated));
  }, [db.bills, jobId]);

  const jobBudgets = useMemo(() => {
    if (!jobId) return [];
    return db.budgets
      .filter((b) => b.jobId === jobId && (b.status === 'Sent' || b.status === 'Approved'))
      .sort((a, b) => b.updated.localeCompare(a.updated));
  }, [db.budgets, jobId]);

  const jobDraftPackages = useMemo(() => {
    if (!jobId) return [];
    const raw = (db as unknown as Record<string, unknown>).packages;
    if (!Array.isArray(raw)) return [];
    return (raw as PackageRow[])
      .filter((p) => p && p.jobId === jobId && p.status === 'Draft')
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [db, jobId]);

  const effectiveBillId = jobBills.some((b) => b.id === selectedBillId)
    ? selectedBillId
    : jobBills[0]?.id ?? '';
  const effectiveBudgetId = jobBudgets.some((b) => b.id === selectedBudgetId)
    ? selectedBudgetId
    : jobBudgets[0]?.id ?? '';
  const effectivePackageId = jobDraftPackages.some((p) => p.id === selectedPackageId)
    ? selectedPackageId
    : jobDraftPackages[0]?.id ?? '';

  const canSubmit = (() => {
    if (uploading || tooLarge || !desktop() || !jobId) return false;
    switch (destination) {
      case 'existing_bill':
        return Boolean(effectiveBillId);
      case 'new_bill':
        return Boolean(vendorId);
      case 'signed_copy':
        return Boolean(effectiveBudgetId);
      case 'draft_packet':
        return Boolean(effectivePackageId);
      case 'job_files':
        return true;
    }
  })();

  const handleAttach = async () => {
    const bridge = desktop();
    if (!bridge || !canSubmit) return;
    setUploading(true);
    setError(null);

    try {
      const parsedAmount = (() => {
        const cleaned = billAmountInput.trim().replace(/[$,\s]/g, '');
        if (!cleaned) return undefined;
        const n = Number(cleaned);
        if (!Number.isFinite(n)) {
          throw new Error('Enter a valid dollar amount for the bill, or leave it blank.');
        }
        return n;
      })();

      const storedFile = await pullAndUploadMailAttachment(
        bridge,
        message.messageId,
        attachmentIndex,
      );

      let resultLabel = '';
      let resultHref = jobHref(jobId);

      if (destination === 'existing_bill') {
        const bill = db.bills.find((b) => b.id === effectiveBillId);
        const check = attachFilesToBill(db, effectiveBillId, [storedFile]);
        if (!check.applied) throw new Error(check.reason ?? 'Could not attach file to bill.');
        update((d) => attachFilesToBill(d, effectiveBillId, [storedFile]).db);
        resultLabel = bill ? billLabel(bill) : 'Bill';
        resultHref = `/bills/${effectiveBillId}`;
      } else if (destination === 'new_bill') {
        const newBillId = uid('bill');
        const input = {
          id: newBillId,
          jobId,
          vendorId,
          vendorRef: vendorRef.trim(),
          title: billTitle.trim() || stripFileExt(attachment.name),
          ...(parsedAmount !== undefined ? { amount: parsedAmount } : {}),
          attachments: [storedFile],
        };
        const check = createDraftBillWithFiles(db, input);
        if (!check.applied) throw new Error(check.reason ?? 'Could not create draft bill.');
        update((d) => createDraftBillWithFiles(d, input).db);
        const vendorName = db.accounts.find((a) => a.id === vendorId)?.name;
        resultLabel = vendorName ? `Draft bill (${vendorName})` : 'Draft bill';
        resultHref = `/bills/${newBillId}`;
      } else if (destination === 'signed_copy') {
        const budget = db.budgets.find((b) => b.id === effectiveBudgetId);
        const check = attachFilesToBudgetSignedCopy(db, notable, effectiveBudgetId, [storedFile]);
        if (!check.applied) throw new Error(check.reason ?? 'Could not attach signed copy.');
        update((d) => attachFilesToBudgetSignedCopy(d, notable, effectiveBudgetId, [storedFile]).db);
        resultLabel = budget ? `${budgetLabel(budget)} signed copy` : 'Signed copy';
        resultHref = `/budgets/${effectiveBudgetId}`;
      } else if (destination === 'draft_packet') {
        const pkg = jobDraftPackages.find((p) => p.id === effectivePackageId);
        const check = attachFilesToDraftPackage(db, effectivePackageId, [storedFile]);
        if (!check.applied) throw new Error(check.reason ?? 'Could not add file to draft packet.');
        update((d) => attachFilesToDraftPackage(d, effectivePackageId, [storedFile]).db);
        resultLabel = pkg ? pkg.name : 'Draft packet';
        resultHref = `/packages/${effectivePackageId}`;
      } else {
        const job = db.jobs.find((j) => j.id === jobId);
        const target = { collection: 'jobs', id: jobId };
        const check = attachStandaloneFiles(db, notable, [storedFile], target);
        if (!check.applied) throw new Error(check.reason ?? 'Could not attach file to job.');
        update((d) => attachStandaloneFiles(d, notable, [storedFile], target).db);
        resultLabel = job ? `${job.name} files` : 'Job files';
        resultHref = jobHref(jobId, 'files');
      }

      setDoneTarget({ label: resultLabel, href: resultHref });
      onAttached?.(`Attached ${attachment.name} to ${resultLabel}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to pull and attach email file.');
    } finally {
      setUploading(false);
    }
  };

  const vendorNameOf = (id: string) => db.accounts.find((a) => a.id === id)?.name ?? 'Vendor';

  return (
    <Modal title="Attach email file to BuildTrack" onClose={onClose}>
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <Paperclip className="size-3.5 shrink-0 text-foreground" />
          <div className="min-w-0 flex-1">
            <strong className="font-semibold text-foreground">{attachment.name}</strong>
            {attachment.size ? ` (${formatAttachmentSize(attachment.size)})` : ''}
            <span className="block truncate">
              Pulled directly from your local email into shared BuildTrack storage.
            </span>
          </div>
        </div>

        {tooLarge && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            This file is {fileSize(attachment.size ?? 0)}, which exceeds BuildTrack&apos;s{' '}
            {fileSize(MAX_FILE_BYTES)} upload limit.
          </div>
        )}

        {doneTarget ? (
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-4">
            <div className="flex items-center gap-2 text-sm font-medium text-[var(--success-strong)]">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>
                Attached {attachment.name} to {doneTarget.label}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="outline" asChild>
                <Link to={doneTarget.href} onClick={onClose}>
                  Open {doneTarget.label}
                </Link>
              </Button>
              <Button size="sm" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Job selector */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="attach-mail-job"
                  className="flex items-center gap-1 text-xs font-medium text-foreground"
                >
                  <Briefcase className="size-3.5 text-muted-foreground" />
                  Job
                </label>
                {completedJobCount > 0 && (
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={showCompletedJobs}
                      onChange={(e) => setShowCompletedJobs(e.target.checked)}
                    />
                    <span>Show completed ({completedJobCount})</span>
                  </label>
                )}
              </div>
              <select
                id="attach-mail-job"
                value={jobId}
                onChange={(e) => setJobId(e.target.value)}
                disabled={uploading}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Choose a job…</option>
                {jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} ({j.status})
                  </option>
                ))}
              </select>
            </div>

            {/* Destination tabs */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={destination === 'existing_bill' ? 'default' : 'outline'}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setDestination('existing_bill')}
                disabled={uploading}
              >
                <Receipt className="size-3" />
                Existing Bill
              </Button>
              <Button
                type="button"
                size="sm"
                variant={destination === 'new_bill' ? 'default' : 'outline'}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setDestination('new_bill')}
                disabled={uploading}
              >
                <FilePlus2 className="size-3" />
                New Draft Bill
              </Button>
              <Button
                type="button"
                size="sm"
                variant={destination === 'signed_copy' ? 'default' : 'outline'}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setDestination('signed_copy')}
                disabled={uploading}
              >
                <FileCheck2 className="size-3" />
                Signed Copy
              </Button>
              <Button
                type="button"
                size="sm"
                variant={destination === 'draft_packet' ? 'default' : 'outline'}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setDestination('draft_packet')}
                disabled={uploading}
              >
                <Package className="size-3" />
                Draft Packet
              </Button>
              <Button
                type="button"
                size="sm"
                variant={destination === 'job_files' ? 'default' : 'outline'}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setDestination('job_files')}
                disabled={uploading}
              >
                <Files className="size-3" />
                Job Files
              </Button>
            </div>

            {/* Destination-specific picker */}
            {destination === 'existing_bill' && (
              <div className="max-h-52 overflow-y-auto rounded-lg border border-border">
                {jobBills.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-muted-foreground">
                    No bills on this job yet. Switch to <strong>New Draft Bill</strong> to create one.
                  </div>
                ) : (
                  jobBills.map((b) => {
                    const active = effectiveBillId === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelectedBillId(b.id)}
                        className={
                          'flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left text-xs last:border-b-0 ' +
                          (active ? 'bg-primary/10 font-medium text-foreground' : 'hover:bg-muted/50')
                        }
                      >
                        <Receipt className="size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-foreground">
                            {billLabel(b)} · {vendorNameOf(b.vendorId)}
                          </div>
                          {b.title && (
                            <div className="truncate text-[11px] text-muted-foreground">{b.title}</div>
                          )}
                        </div>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {money(billAmount(b))} · {b.status}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {destination === 'new_bill' && (
              <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor="attach-mail-vendor" className="text-xs font-medium text-foreground">
                    Vendor / Subcontractor
                  </label>
                  <select
                    id="attach-mail-vendor"
                    value={vendorId}
                    onChange={(e) => setVendorId(e.target.value)}
                    disabled={uploading}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">Choose a vendor…</option>
                    {vendorAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {a.trade ? ` (${a.trade})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="attach-mail-ref" className="text-xs font-medium text-foreground">
                      Vendor invoice # <span className="font-normal text-muted-foreground">(optional)</span>
                    </label>
                    <Input
                      id="attach-mail-ref"
                      value={vendorRef}
                      onChange={(e) => setVendorRef(e.target.value)}
                      placeholder="e.g. INV-1042"
                      className="h-8 text-sm"
                      disabled={uploading}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="attach-mail-amount" className="text-xs font-medium text-foreground">
                      Amount <span className="font-normal text-muted-foreground">(optional)</span>
                    </label>
                    <Input
                      id="attach-mail-amount"
                      value={billAmountInput}
                      onChange={(e) => setBillAmountInput(e.target.value)}
                      placeholder="0.00"
                      className="h-8 text-sm"
                      disabled={uploading}
                    />
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="attach-mail-title" className="text-xs font-medium text-foreground">
                    Title
                  </label>
                  <Input
                    id="attach-mail-title"
                    value={billTitle}
                    onChange={(e) => setBillTitle(e.target.value)}
                    placeholder="Bill description…"
                    className="h-8 text-sm"
                    disabled={uploading}
                  />
                </div>
              </div>
            )}

            {destination === 'signed_copy' && (
              <div className="max-h-52 overflow-y-auto rounded-lg border border-border">
                {jobBudgets.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-muted-foreground">
                    No Sent or Approved proposals or change orders on this job yet.
                  </div>
                ) : (
                  jobBudgets.map((b) => {
                    const active = effectiveBudgetId === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelectedBudgetId(b.id)}
                        className={
                          'flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left text-xs last:border-b-0 ' +
                          (active ? 'bg-primary/10 font-medium text-foreground' : 'hover:bg-muted/50')
                        }
                      >
                        <FileCheck2 className="size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-foreground">
                            {budgetLabel(b)}
                            {b.title ? ` · ${b.title}` : ''}
                          </div>
                          {b.signedCopy && (
                            <div className="truncate text-[11px] text-muted-foreground">
                              Replaces existing signed copy ({b.signedCopy.name})
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 text-muted-foreground">{b.status}</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {destination === 'draft_packet' && (
              <div className="max-h-52 overflow-y-auto rounded-lg border border-border">
                {jobDraftPackages.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-muted-foreground">
                    No Draft packets on this job yet.
                  </div>
                ) : (
                  jobDraftPackages.map((pkg) => {
                    const active = effectivePackageId === pkg.id;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => setSelectedPackageId(pkg.id)}
                        className={
                          'flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left text-xs last:border-b-0 ' +
                          (active ? 'bg-primary/10 font-medium text-foreground' : 'hover:bg-muted/50')
                        }
                      >
                        <Package className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-foreground">{pkg.name}</span>
                        <span className="shrink-0 text-muted-foreground">Draft</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {destination === 'job_files' && (
              <div className="rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                Uploads <strong className="text-foreground">{attachment.name}</strong> and links it
                directly to the selected job&apos;s Files tab.
              </div>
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
                disabled={!canSubmit}
                onClick={() => void handleAttach()}
              >
                {uploading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Upload className="size-3.5" />
                )}
                {uploading ? 'Attaching…' : 'Attach to BuildTrack'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

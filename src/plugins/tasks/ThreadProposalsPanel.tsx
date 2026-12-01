// Bundled pending agent proposals for a single email thread, with inline editing and Approve & share.
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Briefcase, Check, CheckCheck, FolderKanban, SquareCheck, X } from 'lucide-react';
import { PartyLink } from '../../components/Party';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { desktop, type LocalTriageItem, type TriageActionKind } from '../../desktop';
import { useLookups } from '../../lookups';
import { fmtDate, meOf, plural } from '../../model';
import { useNotable } from '../../notable';
import { useStoreOf } from '../../store';
import { jobHref, projectHref } from '../../urls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { applyTriageItem } from './triage-exec';
import {
  QUEUE_BUCKET_LABELS,
  buildApprovalOverrides,
  dispatchTriageChanged,
  extractProposalLinks,
  initialDraftFor,
  isNoteKind,
  isTaskKind,
  isWaitingOnClearing,
  readStr,
  resolveLinkMeta,
} from './triage-helpers';
import type { TasksDb } from './types';

const KIND_META: Record<TriageActionKind, { label: string; color: string }> = {
  log_note: { label: 'Log note', color: STATUS_TONE.info },
  create_task: { label: 'Create task', color: STATUS_TONE.open },
  update_task: { label: 'Update task', color: STATUS_TONE.progress },
  update_waiting_on: { label: 'Waiting on', color: STATUS_TONE.pending },
  flag_change_order: { label: 'Change order', color: STATUS_TONE.alert },
  link_thread: { label: 'Link thread', color: STATUS_TONE.draft },
  attach_file: { label: 'Attach file', color: STATUS_TONE.pending },
  create_bill: { label: 'Create bill', color: STATUS_TONE.pending },
  other: { label: 'Review', color: STATUS_TONE.void },
};

export interface ThreadProposalsPanelProps {
  threadId: string;
  proposals: LocalTriageItem[];
  onResolved: () => Promise<void> | void;
}

export function ThreadProposalsPanel({ threadId, proposals, onResolved }: ThreadProposalsPanelProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const notable = useNotable();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [approvingAll, setApprovingAll] = useState(false);
  const inFlightRef = useRef<Set<string>>(new Set());

  const projectById = useMemo(() => new Map(db.projects.map((p) => [p.id, p])), [db.projects]);
  const taskById = useMemo(() => new Map(db.tasks.map((t) => [t.id, t])), [db.tasks]);

  const setBusy = (id: string, busy: boolean) => {
    if (busy) inFlightRef.current.add(id);
    else inFlightRef.current.delete(id);
    setBusyIds(new Set(inFlightRef.current));
  };

  const approveOne = async (item: LocalTriageItem, skipReload = false): Promise<boolean> => {
    const bridge = desktop();
    if (!bridge || inFlightRef.current.has(item.id)) return false;
    setBusy(item.id, true);
    setErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });

    try {
      const authorId = meOf(db)?.id ?? db.team[0]?.id ?? '';
      const hasDraft = item.id in drafts;
      const overrides = hasDraft ? buildApprovalOverrides(item, drafts[item.id]) : undefined;

      const check = applyTriageItem(db, notable, item, { authorId, overrides });
      if (!check.applied && !check.skippedDuplicate) {
        setErrors((prev) => ({
          ...prev,
          [item.id]: check.reason ?? 'Could not apply this proposal.',
        }));
        return false;
      }

      const extracted = extractProposalLinks(item, db, threadId);
      if (extracted.threadId) {
        for (const link of extracted.recordLinks) {
          await bridge.linkThreadRecord({
            threadId: extracted.threadId,
            collection: link.collection,
            recordId: link.recordId,
          });
        }
        if (extracted.legacyLink) {
          await bridge.linkThread(extracted.threadId, extracted.legacyLink);
        }
      }

      if (
        check.applied &&
        item.kind !== 'link_thread' &&
        item.kind !== 'attach_file' &&
        item.kind !== 'create_bill'
      ) {
        update((current) => applyTriageItem(current, notable, item, { authorId, overrides }).db);
      }

      await bridge.resolveTriage(item.id, 'approved');
      dispatchTriageChanged();
      if (!skipReload) await onResolved();
      return true;
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        [item.id]: err instanceof Error ? err.message : 'Failed to approve proposal.',
      }));
      return false;
    } finally {
      setBusy(item.id, false);
    }
  };

  const handleDismiss = async (item: LocalTriageItem) => {
    const bridge = desktop();
    if (!bridge || inFlightRef.current.has(item.id)) return;
    setBusy(item.id, true);
    setErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      await bridge.resolveTriage(item.id, 'dismissed');
      dispatchTriageChanged();
      await onResolved();
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        [item.id]: err instanceof Error ? err.message : 'Failed to dismiss proposal.',
      }));
    } finally {
      setBusy(item.id, false);
    }
  };

  const handleApproveAll = async () => {
    if (approvingAll || proposals.length === 0) return;
    setApprovingAll(true);
    try {
      for (const item of proposals) {
        await approveOne(item, true);
      }
      await onResolved();
    } finally {
      setApprovingAll(false);
    }
  };

  if (proposals.length === 0) return null;

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">Proposed BuildTrack updates</h3>
          <Badge variant="secondary" className="tabular-nums font-normal">
            {plural(proposals.length, 'proposal')}
          </Badge>
        </div>
        {proposals.length > 1 && (
          <Button
            type="button"
            size="sm"
            disabled={approvingAll}
            onClick={() => void handleApproveAll()}
          >
            <CheckCheck className="size-3.5" />
            {approvingAll ? 'Approving…' : 'Approve all & share'}
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-2.5">
        {proposals.map((item) => {
          const meta = KIND_META[item.kind] ?? KIND_META.other;
          const projectId = readStr(item.payload, 'projectId') || readStr(item.target, 'projectId');
          const jobId = readStr(item.payload, 'jobId') || readStr(item.target, 'jobId');
          const taskId = readStr(item.payload, 'taskId') || readStr(item.target, 'taskId');
          const partyId = readStr(item.payload, 'partyId') || readStr(item.target, 'partyId');
          const project = projectId ? projectById.get(projectId) : undefined;
          const job = jobId ? L.job.get(jobId) : project?.jobId ? L.job.get(project.jobId) : undefined;
          const task = taskId ? taskById.get(taskId) : undefined;
          const party = partyId ? L.party.get(partyId) : undefined;
          const due = readStr(item.payload, 'due');
          const extracted = extractProposalLinks(item, db, threadId);
          const draftValue = item.id in drafts ? drafts[item.id] : initialDraftFor(item, db);
          const isBusy = busyIds.has(item.id) || approvingAll;
          const err = errors[item.id];
          const clearingWaiting = isWaitingOnClearing(item);

          return (
            <Card key={item.id} className="gap-2.5 p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <Pill label={meta.label} color={meta.color} />
                <Badge variant="outline" className="text-[11px] font-normal">
                  {QUEUE_BUCKET_LABELS[item.bucket] ?? item.bucket}
                </Badge>
                <Badge variant="secondary" className="gap-1 font-normal">
                  <Bot className="size-3" />
                  {item.proposedBy}
                </Badge>
                <span className="ml-auto text-xs text-muted-foreground">{fmtDate(item.createdAt)}</span>
              </div>

              {item.summary && (
                <p className="text-sm font-medium text-foreground">{item.summary}</p>
              )}

              {item.rationale && item.rationale !== item.summary && (
                <p className="text-xs text-muted-foreground">{item.rationale}</p>
              )}

              {(project || job || task || party || due || extracted.recordLinks.length > 0) && (
                <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                  {project && (
                    <Link
                      to={projectHref(project.id)}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                    >
                      <FolderKanban className="size-3.5 text-muted-foreground" />
                      {project.name}
                    </Link>
                  )}
                  {job && (
                    <Link
                      to={jobHref(job.id)}
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    >
                      <Briefcase className="size-3.5" />
                      {job.name}
                    </Link>
                  )}
                  {task && (
                    <Link
                      to={`/projects?tab=tasks&id=${encodeURIComponent(task.id)}`}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary hover:underline"
                    >
                      <SquareCheck className="size-3.5 text-muted-foreground" />
                      {task.name}
                    </Link>
                  )}
                  {party && <PartyLink id={party.id} size={18} className="text-xs" />}
                  {due && <span>Due {fmtDate(due)}</span>}
                  {item.kind === 'link_thread' &&
                    extracted.recordLinks.map((rl) => {
                      const lm = resolveLinkMeta(db, rl.collection, rl.recordId);
                      return (
                        <Badge key={`${rl.collection}:${rl.recordId}`} variant="secondary" className="text-[11px] font-normal">
                          {lm.kindLabel}: {lm.label}
                        </Badge>
                      );
                    })}
                </div>
              )}

              {isNoteKind(item.kind) && (
                <Textarea
                  value={draftValue}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  rows={3}
                  placeholder="Note text to log…"
                  aria-label="Note body"
                  disabled={isBusy}
                />
              )}

              {isTaskKind(item.kind) && (
                <Input
                  value={draftValue}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder="Task title…"
                  aria-label="Task title"
                  disabled={isBusy}
                />
              )}

              {item.kind === 'update_waiting_on' &&
                (clearingWaiting ? (
                  <div className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                    Will clear <strong className="text-foreground">Waiting on</strong> for{' '}
                    {project?.name ?? 'this project'}.
                  </div>
                ) : (
                  <Input
                    value={draftValue}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    placeholder="Waiting on note…"
                    aria-label="Waiting on note"
                    disabled={isBusy}
                  />
                ))}

              {err && (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {err}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void approveOne(item)}
                  disabled={isBusy}
                >
                  <Check className="size-3.5" />
                  Approve &amp; share
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDismiss(item)}
                  disabled={isBusy}
                >
                  <X className="size-3.5" />
                  Dismiss
                </Button>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

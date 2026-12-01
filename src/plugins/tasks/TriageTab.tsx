// Desktop-only Triage Queue UI shown inside ProjectsPage when isDesktop() is true.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Briefcase, Check, FolderKanban, RefreshCw, X } from 'lucide-react';
import { Empty } from '../../components/Detail';
import { PartyLink } from '../../components/Party';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import {
  desktop,
  type LinkThreadInput,
  type LocalTriageItem,
  type TriageActionKind,
  type TriageStatus,
} from '../../desktop';
import { useLookups } from '../../lookups';
import { fmtDate, meOf, plural } from '../../model';
import { useNotable } from '../../notable';
import { useStoreOf } from '../../store';
import { jobHref, projectHref } from '../../urls';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { applyTriageItem } from './triage-exec';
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

function readStr(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  return typeof val === 'string' ? val.trim() : '';
}

function initialDraftFor(item: LocalTriageItem, db: TasksDb): string {
  if (item.kind === 'create_task' || item.kind === 'update_task') {
    const explicit = readStr(item.payload, 'name') || readStr(item.payload, 'title');
    if (explicit) return explicit;
    if (item.kind === 'update_task') {
      const taskId = readStr(item.payload, 'taskId') || readStr(item.target, 'taskId');
      return db.tasks.find((t) => t.id === taskId)?.name ?? '';
    }
    return '';
  }
  if (item.kind === 'log_note' || item.kind === 'flag_change_order' || item.kind === 'other') {
    return (
      readStr(item.payload, 'body') ||
      readStr(item.payload, 'note') ||
      readStr(item.payload, 'text') ||
      readStr(item.payload, 'summary') ||
      (item.kind !== 'log_note' ? item.rationale.trim() : '')
    );
  }
  return '';
}

function isNoteKind(kind: TriageActionKind): boolean {
  return kind === 'log_note' || kind === 'flag_change_order' || kind === 'other';
}

function isTaskKind(kind: TriageActionKind): boolean {
  return kind === 'create_task' || kind === 'update_task';
}

export interface TriageTabProps {
  onPendingChange?: (count: number) => void;
}

export function TriageTab({ onPendingChange }: TriageTabProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const L = useLookups();
  const notable = useNotable();
  const [status, setStatus] = useState<TriageStatus>('pending');
  const [items, setItems] = useState<LocalTriageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const inFlightRef = useRef<Set<string>>(new Set());

  const projectById = useMemo(() => new Map(db.projects.map((p) => [p.id, p])), [db.projects]);

  const load = useCallback(
    async (nextStatus: TriageStatus) => {
      const bridge = desktop();
      if (!bridge) return;
      setLoading(true);
      setLoadError(null);
      try {
        const list = await bridge.listTriage({ status: nextStatus, limit: 100 });
        setItems(list);
        if (nextStatus === 'pending') {
          onPendingChange?.(list.length);
        } else {
          const st = await bridge.getStatus();
          onPendingChange?.(st.pendingTriageCount);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load triage queue.');
      } finally {
        setLoading(false);
      }
    },
    [onPendingChange],
  );

  useEffect(() => {
    void load(status);
  }, [load, status]);

  const setBusy = (id: string, busy: boolean) => {
    if (busy) inFlightRef.current.add(id);
    else inFlightRef.current.delete(id);
    setBusyIds(new Set(inFlightRef.current));
  };

  const handleApprove = async (item: LocalTriageItem) => {
    const bridge = desktop();
    if (!bridge || inFlightRef.current.has(item.id)) return;
    setBusy(item.id, true);
    setCardErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });

    try {
      const authorId = meOf(db)?.id ?? db.team[0]?.id ?? '';
      const hasDraft = item.id in drafts;
      const overrides: Record<string, unknown> | undefined = hasDraft
        ? isNoteKind(item.kind)
          ? { body: drafts[item.id] }
          : isTaskKind(item.kind)
            ? { name: drafts[item.id] }
            : undefined
        : undefined;

      const check = applyTriageItem(db, notable, item, { authorId, overrides });
      if (!check.applied && !check.skippedDuplicate) {
        setCardErrors((prev) => ({ ...prev, [item.id]: check.reason ?? 'Could not apply this proposal.' }));
        return;
      }

      if (item.kind === 'link_thread') {
        const threadId = readStr(item.target, 'threadId') || readStr(item.payload, 'threadId');
        if (threadId) {
          const link: LinkThreadInput = {};
          const projectId = readStr(item.payload, 'projectId') || readStr(item.target, 'projectId');
          const jobId = readStr(item.payload, 'jobId') || readStr(item.target, 'jobId');
          if (projectId) link.projectId = projectId;
          else if (item.payload.projectId === null) link.projectId = null;
          if (jobId) link.jobId = jobId;
          else if (item.payload.jobId === null) link.jobId = null;
          if (typeof item.payload.ignored === 'boolean') link.ignored = item.payload.ignored;
          await bridge.linkThread(threadId, link);
        }
      } else if (check.applied && item.kind !== 'attach_file' && item.kind !== 'create_bill') {
        update((current) => applyTriageItem(current, notable, item, { authorId, overrides }).db);
      }

      await bridge.resolveTriage(item.id, 'approved');
      await load(status);
    } catch (err) {
      setCardErrors((prev) => ({
        ...prev,
        [item.id]: err instanceof Error ? err.message : 'Failed to approve proposal.',
      }));
    } finally {
      setBusy(item.id, false);
    }
  };

  const handleDismiss = async (item: LocalTriageItem) => {
    const bridge = desktop();
    if (!bridge || inFlightRef.current.has(item.id)) return;
    setBusy(item.id, true);
    setCardErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });

    try {
      await bridge.resolveTriage(item.id, 'dismissed');
      await load(status);
    } catch (err) {
      setCardErrors((prev) => ({
        ...prev,
        [item.id]: err instanceof Error ? err.message : 'Failed to dismiss proposal.',
      }));
    } finally {
      setBusy(item.id, false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={status} onValueChange={(v) => setStatus(v as TriageStatus)}>
          <TabsList>
            <TabsTrigger value="pending">Pending</TabsTrigger>
            <TabsTrigger value="approved">Approved</TabsTrigger>
            <TabsTrigger value="dismissed">Dismissed</TabsTrigger>
          </TabsList>
        </Tabs>

        <Button variant="outline" size="sm" onClick={() => void load(status)} disabled={loading}>
          <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
          Reload
        </Button>

        <span className="text-sm text-muted-foreground sm:ml-auto">
          {plural(items.length, 'proposal')}
        </span>
      </div>

      {loadError && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {loadError}
        </div>
      )}

      {items.length === 0 && !loading && !loadError && (
        <Card className="py-4">
          <Empty>
            {status === 'pending'
              ? 'No pending triage proposals right now.'
              : `No ${status} triage proposals yet.`}
          </Empty>
        </Card>
      )}

      <div className="flex flex-col gap-3">
        {items.map((item) => {
          const meta = KIND_META[item.kind] ?? KIND_META.other;
          const projectId = readStr(item.payload, 'projectId') || readStr(item.target, 'projectId');
          const jobId = readStr(item.payload, 'jobId') || readStr(item.target, 'jobId');
          const partyId = readStr(item.payload, 'partyId') || readStr(item.target, 'partyId');
          const project = projectId ? projectById.get(projectId) : undefined;
          const job = jobId ? L.job.get(jobId) : project?.jobId ? L.job.get(project.jobId) : undefined;
          const party = partyId ? L.party.get(partyId) : undefined;
          const due = readStr(item.payload, 'due');
          const threadId = readStr(item.target, 'threadId') || readStr(item.payload, 'threadId');
          const draftValue = item.id in drafts ? drafts[item.id] : initialDraftFor(item, db);
          const isBusy = busyIds.has(item.id);
          const isPending = item.status === 'pending';
          const err = cardErrors[item.id];

          return (
            <Card key={item.id} className="gap-3 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Pill label={meta.label} color={meta.color} />
                <Badge variant="secondary" className="gap-1 font-normal">
                  <Bot className="size-3" />
                  {item.proposedBy}
                </Badge>
                <span className="text-xs text-muted-foreground">{fmtDate(item.createdAt)}</span>
                {item.resolvedAt && (
                  <span className="text-xs text-muted-foreground">
                    · {item.status} {fmtDate(item.resolvedAt)}
                  </span>
                )}
              </div>

              {item.rationale && (
                <p className="text-sm text-muted-foreground">{item.rationale}</p>
              )}

              {(project || job || party || due || threadId) && (
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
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
                  {party && <PartyLink id={party.id} size={20} className="text-xs" />}
                  {due && <span>Due {fmtDate(due)}</span>}
                  {threadId && <span className="font-mono">Thread {threadId}</span>}
                </div>
              )}

              {isNoteKind(item.kind) && (
                isPending ? (
                  <Textarea
                    value={draftValue}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    rows={3}
                    placeholder="Note text to log…"
                    aria-label="Note body"
                    disabled={isBusy}
                  />
                ) : (
                  draftValue && (
                    <div className="rounded-md bg-muted/50 px-3 py-2 text-sm text-foreground whitespace-pre-wrap">
                      {draftValue}
                    </div>
                  )
                )
              )}

              {isTaskKind(item.kind) && (
                isPending ? (
                  <Input
                    value={draftValue}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    placeholder="Task title…"
                    aria-label="Task title"
                    disabled={isBusy}
                  />
                ) : (
                  draftValue && (
                    <div className="rounded-md bg-muted/50 px-3 py-2 text-sm font-medium text-foreground">
                      {draftValue}
                    </div>
                  )
                )
              )}

              {err && (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {err}
                </div>
              )}

              {isPending && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button size="sm" onClick={() => void handleApprove(item)} disabled={isBusy}>
                    <Check className="size-3.5" />
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleDismiss(item)}
                    disabled={isBusy}
                  >
                    <X className="size-3.5" />
                    Dismiss
                  </Button>
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

// Desktop-only two-pane Email Triage workspace (/email): Triage | All mail (+ Rules sheet).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Briefcase,
  Building2,
  FolderKanban,
  Inbox,
  Laptop,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  User,
} from 'lucide-react';
import { Empty, SearchInput } from '../../components/Detail';
import { Page, PageHeader } from '../../components/Layout';
import { MailSyncProgressCard, useMailSyncProgress } from '../../components/MailSyncStatus';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import {
  desktop,
  type LocalMailMessage,
  type LocalMailRule,
  type LocalMailThread,
  type LocalThreadLink,
  type LocalTriageItem,
} from '../../desktop';
import { useIsDesktop } from '../../useDesktop';
import { fmtDate, plural } from '../../model';
import { useStoreOf } from '../../store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { LocalOnlyBadge, PrivacyBanner } from './PrivacyBanner';
import { ThreadMessagesView } from './ThreadMessagesView';
import { ThreadProposalsPanel } from './ThreadProposalsPanel';
import { ThreadQuickConnectBar } from './ThreadQuickConnectBar';
import { TriageRulesTab } from './TriageRulesTab';
import { MAIL_STATE_SYNC_EVENT_SOURCE } from '../../core/mail-state-sync';
import {
  type QueueBucketKey,
  TRIAGE_CHANGED_EVENT,
  dispatchTriageChanged,
  groupThreadsForQueue,
  itemThreadId,
  readStr,
  resolveLinkMeta,
  resolveSenderParty,
} from './triage-helpers';
import type { TasksDb } from './types';

type TriageSubTab = 'queue' | 'all';

const BUCKET_TONE: Record<QueueBucketKey, string> = {
  decision: STATUS_TONE.alert,
  action: STATUS_TONE.pending,
  fyi: STATUS_TONE.info,
  unmatched: STATUS_TONE.void,
  untriaged: STATUS_TONE.draft,
};

interface ThreadMeta {
  messages: LocalMailMessage[];
  links: LocalThreadLink[];
}

function DesktopOnlyEmptyState() {
  return (
    <Page title="Email" narrow>
      <PrivacyBanner />
      <Card className="items-start gap-4 p-6">
        <div className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Laptop className="size-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">
            Email requires BuildTrack Local Companion
          </h2>
          <p className="text-sm text-muted-foreground">
            Your email stays strictly on your own computer in BuildTrack Local Companion and is never uploaded to the
            cloud. Install or open Local Companion to sync mail locally, review agent proposals, and share approved
            updates with your team.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild>
            <Link to="/desktop">
              <Laptop className="size-4" />
              Get Local Companion
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link to="/settings?section=companion">
              <Settings className="size-4" />
              Local Companion settings
            </Link>
          </Button>
        </div>
      </Card>
    </Page>
  );
}

export default function TriagePage() {
  if (!useIsDesktop()) return <DesktopOnlyEmptyState />;
  return <DesktopTriageWorkspace />;
}

function DesktopTriageWorkspace() {
  const { db } = useStoreOf<TasksDb>();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const subTab: TriageSubTab = rawTab === 'all' ? 'all' : 'queue';
  const [rulesOpen, setRulesOpen] = useState(rawTab === 'rules');

  useEffect(() => {
    if (rawTab === 'rules') {
      setRulesOpen(true);
      setParams(
        (p) => {
          const sp = new URLSearchParams(p);
          sp.delete('tab');
          return sp;
        },
        { replace: true },
      );
    }
  }, [rawTab, setParams]);

  const setSubTab = (next: TriageSubTab) => {
    setParams(
      (p) => {
        const sp = new URLSearchParams(p);
        if (next === 'queue') sp.delete('tab');
        else sp.set('tab', next);
        return sp;
      },
      { replace: true },
    );
  };

  const [threads, setThreads] = useState<LocalMailThread[]>([]);
  const [allThreads, setAllThreads] = useState<LocalMailThread[]>([]);
  const [pendingItems, setPendingItems] = useState<LocalTriageItem[]>([]);
  const [rules, setRules] = useState<LocalMailRule[]>([]);
  const [threadMeta, setThreadMeta] = useState<Record<string, ThreadMeta>>({});
  const [messageThreadMap, setMessageThreadMap] = useState<Record<string, string>>({});

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mailProgress = useMailSyncProgress();
  const isMailSyncing = syncing || mailProgress.active;
  const prevMailPhaseRef = useRef(mailProgress.phase);

  const [includeIgnored, setIncludeIgnored] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [connectedGmailEmail, setConnectedGmailEmail] = useState<string | null>(null);
  const [connectedAccountEmail, setConnectedAccountEmail] = useState<string | null>(null);
  const [isGmailProvider, setIsGmailProvider] = useState(false);

  // Detect Gmail/Workspace or IMAP connection for "Open in Gmail" deep links and participant deduplication.
  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return;
    let active = true;
    Promise.all([
      bridge.getGmailConfig().catch(() => null),
      bridge.getImapConfig().catch(() => null),
    ]).then(([gmailCfg, imapCfg]) => {
      if (!active) return;
      setConnectedAccountEmail(gmailCfg?.connectedEmail ?? imapCfg?.connectedEmail ?? null);
      if (gmailCfg?.connectedEmail) {
        setConnectedGmailEmail(gmailCfg.connectedEmail);
        setIsGmailProvider(true);
      } else if (
        imapCfg?.connectedEmail &&
        (imapCfg.preset === 'gmail' || imapCfg.imapHost.toLowerCase().includes('gmail.com'))
      ) {
        setConnectedGmailEmail(imapCfg.connectedEmail);
        setIsGmailProvider(true);
      } else {
        setConnectedGmailEmail(null);
        setIsGmailProvider(false);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const hydrateThreadMeta = useCallback(async (targetThreads: LocalMailThread[]) => {
    const bridge = desktop();
    if (!bridge || targetThreads.length === 0) return;
    const subset = targetThreads.slice(0, 60);
    const results = await Promise.all(
      subset.map(async (t) => {
        const [messages, links] = await Promise.all([
          bridge.getThreadMessages(t.threadId).catch(() => [] as LocalMailMessage[]),
          bridge.listThreadLinks(t.threadId).catch(() => [] as LocalThreadLink[]),
        ]);
        return { threadId: t.threadId, messages, links };
      }),
    );

    setThreadMeta((prev) => {
      const next = { ...prev };
      for (const r of results) {
        next[r.threadId] = { messages: r.messages, links: r.links };
      }
      return next;
    });
    setMessageThreadMap((prev) => {
      const next = { ...prev };
      for (const r of results) {
        for (const m of r.messages) {
          next[m.messageId] = r.threadId;
        }
      }
      return next;
    });
  }, []);

  const loadData = useCallback(async () => {
    const bridge = desktop();
    if (!bridge) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [queueThreads, pending, mailRules, browsableThreads] = await Promise.all([
        bridge.listThreads({ includeIgnored: false, limit: 200 }),
        bridge.listTriage({ status: 'pending', limit: 200 }),
        bridge.listMailRules(),
        bridge.listThreads({ includeIgnored, limit: 200 }),
      ]);
      setThreads(queueThreads);
      setPendingItems(pending);
      setRules(mailRules);
      setAllThreads(browsableThreads);

      // Hydrate visible queue threads (queued/new) and top browsable threads for sender/snippet chips.
      const toHydrateMap = new Map<string, LocalMailThread>();
      for (const t of queueThreads) {
        if (t.triageStatus === 'queued' || t.triageStatus === 'new') {
          toHydrateMap.set(t.threadId, t);
        }
      }
      for (const t of browsableThreads.slice(0, 40)) {
        toHydrateMap.set(t.threadId, t);
      }
      await hydrateThreadMeta([...toHydrateMap.values()]);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load local email triage data.');
    } finally {
      setLoading(false);
    }
  }, [includeIgnored, hydrateThreadMeta]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (prevMailPhaseRef.current !== 'done' && mailProgress.phase === 'done') {
      void loadData();
    }
    prevMailPhaseRef.current = mailProgress.phase;
  }, [mailProgress.phase, loadData]);

  useEffect(() => {
    const onTriageChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ source?: string }>).detail;
      if (detail?.source === MAIL_STATE_SYNC_EVENT_SOURCE) {
        void loadData();
      }
    };
    window.addEventListener(TRIAGE_CHANGED_EVENT, onTriageChanged);
    return () => {
      window.removeEventListener(TRIAGE_CHANGED_EVENT, onTriageChanged);
    };
  }, [loadData]);

  const queueGroups = useMemo(
    () => groupThreadsForQueue(threads, pendingItems, messageThreadMap),
    [threads, pendingItems, messageThreadMap],
  );

  const flatQueueEntries = useMemo(
    () => queueGroups.flatMap((g) => g.entries),
    [queueGroups],
  );

  const filteredAllThreads = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return allThreads;
    return allThreads.filter((t) => {
      const meta = threadMeta[t.threadId];
      const latestMsg = meta?.messages[meta.messages.length - 1];
      const linkLabels = (meta?.links ?? [])
        .map((l) => resolveLinkMeta(db, l.collection, l.recordId).label)
        .join(' ');
      return [t.subject, latestMsg?.fromAddr, latestMsg?.snippet, linkLabels]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }, [allThreads, searchQuery, threadMeta, db]);

  // Keep a valid thread selected when switching tabs or resolving items.
  useEffect(() => {
    if (subTab === 'queue') {
      setSelectedThreadId((prev) => {
        if (prev && flatQueueEntries.some((e) => e.threadId === prev)) return prev;
        return flatQueueEntries[0]?.threadId ?? null;
      });
    } else if (subTab === 'all') {
      setSelectedThreadId((prev) => {
        if (prev && filteredAllThreads.some((t) => t.threadId === prev)) return prev;
        return filteredAllThreads[0]?.threadId ?? null;
      });
    }
  }, [subTab, flatQueueEntries, filteredAllThreads]);

  // Fetch full messages & links whenever a thread is selected (in case it wasn't hydrated in initial batch).
  const refreshSelectedThread = useCallback(async (tid: string) => {
    const bridge = desktop();
    if (!bridge || tid.startsWith('orphan:')) return;
    try {
      const [messages, links] = await Promise.all([
        bridge.getThreadMessages(tid),
        bridge.listThreadLinks(tid),
      ]);
      setThreadMeta((prev) => ({ ...prev, [tid]: { messages, links } }));
      setMessageThreadMap((prev) => {
        const next = { ...prev };
        for (const m of messages) next[m.messageId] = tid;
        return next;
      });
    } catch {
      /* non-fatal */
    }
  }, []);

  useEffect(() => {
    if (!selectedThreadId || selectedThreadId.startsWith('orphan:')) return;
    setReplyOpen(false);
    void refreshSelectedThread(selectedThreadId);
  }, [selectedThreadId, refreshSelectedThread]);

  const handleSyncMail = async () => {
    const bridge = desktop();
    if (!bridge || isMailSyncing) return;
    setSyncing(true);
    setLoadError(null);
    setNotice(null);
    try {
      const res = await bridge.syncMailNow();
      setNotice(
        `Synced ${plural(res.messagesSynced, 'message')} across ${plural(res.threadsSynced, 'thread')}.`,
      );
      dispatchTriageChanged();
      await loadData();
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Mail sync failed. Check your email connection in Local Companion settings.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const selectedThread: LocalMailThread | null = useMemo(() => {
    if (!selectedThreadId) return null;
    if (subTab === 'all') {
      return allThreads.find((t) => t.threadId === selectedThreadId) ?? null;
    }
    return (
      flatQueueEntries.find((e) => e.threadId === selectedThreadId)?.thread ??
      threads.find((t) => t.threadId === selectedThreadId) ??
      null
    );
  }, [selectedThreadId, subTab, allThreads, flatQueueEntries, threads]);

  const selectedProposals: LocalTriageItem[] = useMemo(() => {
    if (!selectedThreadId) return [];
    if (selectedThreadId.startsWith('orphan:')) {
      return flatQueueEntries.find((e) => e.threadId === selectedThreadId)?.proposals ?? [];
    }
    return pendingItems.filter((item) => itemThreadId(item, messageThreadMap) === selectedThreadId);
  }, [selectedThreadId, flatQueueEntries, pendingItems, messageThreadMap]);

  const selectedMeta = selectedThreadId ? threadMeta[selectedThreadId] : undefined;
  const selectedMessages = selectedMeta?.messages ?? [];
  const selectedLinks = selectedMeta?.links ?? [];

  const renderThreadRow = (
    threadId: string,
    thread: LocalMailThread | null,
    subject: string,
    lastDate: string,
    summary: string,
    proposals: LocalTriageItem[],
  ) => {
    const active = threadId === selectedThreadId;
    const meta = threadMeta[threadId];
    const msgs = meta?.messages ?? [];
    const latestInbound = [...msgs].reverse().find((m) => m.direction === 'inbound') ?? msgs[msgs.length - 1];
    const senderRaw = latestInbound?.fromAddr ?? '';
    const senderParty = senderRaw ? resolveSenderParty(db, senderRaw) : null;
    const snippet = summary || latestInbound?.snippet || '';

    // Linked or suggested Job / Project chips
    const links = meta?.links ?? [];
    const projectIds = new Set<string>();
    const jobIds = new Set<string>();
    if (thread?.linkedProjectId) projectIds.add(thread.linkedProjectId);
    if (thread?.linkedJobId) jobIds.add(thread.linkedJobId);
    for (const l of links) {
      if (l.collection === 'projects') projectIds.add(l.recordId);
      if (l.collection === 'jobs') jobIds.add(l.recordId);
    }
    for (const p of proposals) {
      const pid = readStr(p.target, 'projectId') || readStr(p.payload, 'projectId');
      const jid = readStr(p.target, 'jobId') || readStr(p.payload, 'jobId');
      if (pid) projectIds.add(pid);
      if (jid) jobIds.add(jid);
    }

    const projectChip = [...projectIds]
      .map((id) => db.projects.find((p) => p.id === id))
      .find(Boolean);
    const jobChip = [...jobIds]
      .map((id) => db.jobs.find((j) => j.id === id))
      .find(Boolean);

    return (
      <button
        key={threadId}
        type="button"
        onClick={() => setSelectedThreadId(threadId)}
        className={cn(
          'flex w-full flex-col gap-1 border-b border-border px-3.5 py-3 text-left transition-colors',
          active ? 'bg-primary/10' : 'hover:bg-muted/50',
        )}
      >
        <div className="flex items-center gap-1.5">
          {senderParty ? (
            <Badge variant="secondary" className="max-w-44 gap-1 px-1.5 py-0 text-[11px] font-medium">
              {senderParty.kind === 'person' ? (
                <User className="size-2.5 shrink-0" />
              ) : (
                <Building2 className="size-2.5 shrink-0" />
              )}
              <span className="truncate">{senderParty.name}</span>
            </Badge>
          ) : (
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
              {senderRaw || 'Local thread'}
            </span>
          )}
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
            {lastDate ? fmtDate(lastDate) : ''}
          </span>
        </div>

        <div className="flex items-start justify-between gap-2">
          <span className="line-clamp-1 text-sm font-medium text-foreground">{subject}</span>
          {proposals.length > 0 && (
            <Badge className="shrink-0 px-1.5 py-0 text-[10px] tabular-nums">
              {proposals.length}
            </Badge>
          )}
        </div>

        {snippet && (
          <p className="line-clamp-1 text-xs text-muted-foreground">{snippet}</p>
        )}

        {(projectChip || jobChip || thread?.ignored) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            {projectChip && (
              <Badge variant="outline" className="max-w-36 gap-1 px-1.5 py-0 text-[10px] font-normal">
                <FolderKanban className="size-2.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{projectChip.name}</span>
              </Badge>
            )}
            {jobChip && (
              <Badge variant="outline" className="max-w-36 gap-1 px-1.5 py-0 text-[10px] font-normal">
                <Briefcase className="size-2.5 shrink-0 text-primary" />
                <span className="truncate">{jobChip.name}</span>
              </Badge>
            )}
            {thread?.ignored && (
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground">
                Ignored
              </Badge>
            )}
          </div>
        )}
      </button>
    );
  };

  const renderRightPane = () => {
    if (!selectedThreadId) {
      return (
        <div className="flex flex-1 items-center justify-center p-8">
          <Empty>
            {subTab === 'queue'
              ? 'Select a thread on the left to review emails, connect records, or approve updates.'
              : 'Select any email thread to read messages and connect it to BuildTrack.'}
          </Empty>
        </div>
      );
    }

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {selectedThread && (
          <div className="shrink-0 border-b border-border bg-card px-4 py-3">
            <ThreadQuickConnectBar
              thread={selectedThread}
              messages={selectedMessages}
              links={selectedLinks}
              proposals={selectedProposals}
              accountEmail={connectedAccountEmail}
              connectedGmailEmail={connectedGmailEmail}
              isGmailProvider={isGmailProvider}
              replyOpen={replyOpen}
              onReplyOpenChange={setReplyOpen}
              onLinksChanged={async () => {
                await refreshSelectedThread(selectedThread.threadId);
                await loadData();
              }}
              onThreadUpdated={async (msg) => {
                if (msg) setNotice(msg);
                await loadData();
              }}
            />
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {selectedThread ? (
            <ThreadMessagesView
              thread={selectedThread}
              messages={selectedMessages}
              links={selectedLinks}
              loading={loading}
              accountEmail={connectedAccountEmail}
              connectedGmailEmail={connectedGmailEmail}
              replyOpen={replyOpen}
              onReplyOpenChange={setReplyOpen}
              onReplySent={async () => {
                await refreshSelectedThread(selectedThread.threadId);
                await loadData();
              }}
              onAttachmentSaved={(msg) => setNotice(msg)}
            />
          ) : (
            <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              Proposals below reference a message whose thread is not cached locally yet.
            </div>
          )}

          <ThreadProposalsPanel
            threadId={selectedThreadId}
            messages={selectedMessages}
            proposals={selectedProposals}
            onResolved={async () => {
              await loadData();
              if (selectedThreadId && !selectedThreadId.startsWith('orphan:')) {
                await refreshSelectedThread(selectedThreadId);
              }
            }}
          />
        </div>
      </div>
    );
  };

  return (
    <div className="page scroll job-page">
      <PageHeader
        crumb="On this computer"
        title="Email"
        actions={
          <>
            <LocalOnlyBadge />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRulesOpen(true)}
            >
              <SlidersHorizontal className="size-3.5" />
              Rules
              <Badge
                variant="secondary"
                className="ml-0.5 h-4 px-1.5 text-[10px] font-medium tabular-nums"
              >
                {rules.length}
              </Badge>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isMailSyncing}
              onClick={() => void handleSyncMail()}
            >
              <RefreshCw className={isMailSyncing ? 'size-3.5 animate-spin' : 'size-3.5'} />
              {isMailSyncing ? 'Syncing…' : 'Sync mail'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void loadData()}
            >
              <Inbox className="size-3.5" />
              Reload
            </Button>
          </>
        }
      />

      <nav className="j-tabs flex-wrap items-center" aria-label="Email views">
        <button
          type="button"
          className={'j-tab' + (subTab === 'queue' ? ' active' : '')}
          onClick={() => setSubTab('queue')}
        >
          Triage{' '}
          <span className="ml-1 text-xs text-muted-foreground tabular-nums">
            {flatQueueEntries.length}
          </span>
        </button>
        <button
          type="button"
          className={'j-tab' + (subTab === 'all' ? ' active' : '')}
          onClick={() => setSubTab('all')}
        >
          All mail{' '}
          <span className="ml-1 text-xs text-muted-foreground tabular-nums">
            {allThreads.length}
          </span>
        </button>
      </nav>

      <div className="detail flex flex-col gap-3">
        {notice && (
          <div className="rounded-lg border border-border bg-muted/60 px-4 py-2.5 text-sm text-foreground">
            {notice}
          </div>
        )}
        {loadError && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
            {loadError}
          </div>
        )}

        {subTab === 'queue' ? (
          <Card className="grid min-h-[560px] grid-cols-1 gap-0 overflow-hidden py-0 lg:h-[calc(100svh-210px)] lg:grid-cols-[340px_1fr]">
            <div className="max-h-[420px] overflow-y-auto border-b border-border lg:h-full lg:max-h-none lg:border-r lg:border-b-0">
              {queueGroups.length === 0 && !loading && (
                <div className="p-6">
                  <Empty>
                    Your triage queue is clear. Sync mail or run your triage agent to review new messages.
                  </Empty>
                </div>
              )}
              {queueGroups.map((group) => (
                <div key={group.key}>
                  <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-muted/70 px-3.5 py-2 backdrop-blur-sm">
                    <Pill label={group.label} color={BUCKET_TONE[group.key]} />
                    <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                      {group.entries.length}
                    </span>
                  </div>
                  {group.entries.map((entry) =>
                    renderThreadRow(
                      entry.threadId,
                      entry.thread,
                      entry.subject,
                      entry.lastDate,
                      entry.summary,
                      entry.proposals,
                    ),
                  )}
                </div>
              ))}
            </div>
            <div className="flex min-h-0 flex-col lg:h-full">
              {renderRightPane()}
            </div>
          </Card>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <SearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Search local subject, sender, snippet, or linked record…"
              />
              <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                <Switch checked={includeIgnored} onCheckedChange={setIncludeIgnored} />
                Include ignored
              </label>
              <span className="text-xs text-muted-foreground sm:ml-auto">
                {plural(filteredAllThreads.length, 'thread')}
              </span>
            </div>

            <Card className="grid min-h-[520px] grid-cols-1 gap-0 overflow-hidden py-0 lg:h-[calc(100svh-270px)] lg:grid-cols-[340px_1fr]">
              <div className="max-h-[420px] overflow-y-auto border-b border-border lg:h-full lg:max-h-none lg:border-r lg:border-b-0">
                {filteredAllThreads.length === 0 && !loading && (
                  <div className="p-6">
                    <Empty>
                      {allThreads.length === 0
                        ? 'No local emails synced yet. Connect an email account in Settings → Desktop.'
                        : 'No threads match your search.'}
                    </Empty>
                  </div>
                )}
                {filteredAllThreads.map((t) => {
                  const tProposals = pendingItems.filter(
                    (p) => itemThreadId(p, messageThreadMap) === t.threadId,
                  );
                  return renderThreadRow(
                    t.threadId,
                    t,
                    t.subject || '(No subject)',
                    t.lastDate,
                    '',
                    tProposals,
                  );
                })}
              </div>
              <div className="flex min-h-0 flex-col lg:h-full">
                {renderRightPane()}
              </div>
            </Card>
          </div>
        )}
      </div>

      {/* Rules slide-over Sheet */}
      <Sheet open={rulesOpen} onOpenChange={setRulesOpen}>
        <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-2xl">
          <SheetHeader className="border-b border-border pr-12">
            <SheetTitle>Email rules</SheetTitle>
            <SheetDescription>
              Manage automatic contact linking, newsletter muting, and custom mute, keep, or auto-link rules.
            </SheetDescription>
          </SheetHeader>
          <div className="p-4 sm:p-6">
            <TriageRulesTab rules={rules} loading={loading} onChanged={loadData} />
          </div>
        </SheetContent>
      </Sheet>

      {/* Non-shifting floating mail sync progress overlay */}
      {(mailProgress.active || mailProgress.phase === 'error') && (
        <div className="pointer-events-none fixed right-4 bottom-4 z-40 w-80 max-w-[calc(100vw-2rem)]">
          <div className="pointer-events-auto rounded-lg bg-card shadow-lg">
            <MailSyncProgressCard progress={mailProgress} compact />
          </div>
        </div>
      )}
    </div>
  );
}

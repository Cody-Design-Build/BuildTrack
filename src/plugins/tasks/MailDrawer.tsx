// Desktop-only contextual Mail slide-over drawer for Jobs, Projects, Tasks, People, and Accounts.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link2, Mail, RefreshCw, Sparkles, X } from 'lucide-react';
import { Empty } from '../../components/Detail';
import {
  desktop,
  type CandidateThreadMatch,
  type LocalMailMessage,
  type LocalMailThread,
  type LocalThreadLink,
  type MailLinkCollection,
} from '../../desktop';
import { fmtDate, plural } from '../../model';
import { useStoreOf } from '../../store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { LocalOnlyBadge } from './PrivacyBanner';
import { ThreadMessagesView } from './ThreadMessagesView';
import { ThreadQuickConnectBar } from './ThreadQuickConnectBar';
import { dispatchTriageChanged, formatRecordKindSingular } from './triage-helpers';
import type { TasksDb } from './types';

export interface MailDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collection?: MailLinkCollection;
  recordId?: string;
  projectId?: string;
  jobId?: string;
  taskId?: string;
  partyId?: string;
  partyCollection?: 'people' | 'accounts';
  title: string;
}

export function MailDrawer({
  open,
  onOpenChange,
  collection,
  recordId,
  projectId,
  jobId,
  taskId,
  partyId,
  partyCollection,
  title,
}: MailDrawerProps) {
  const { db } = useStoreOf<TasksDb>();

  const target = useMemo((): { collection: MailLinkCollection; recordId: string } | null => {
    if (collection && recordId) return { collection, recordId };
    if (projectId) return { collection: 'projects', recordId: projectId };
    if (jobId) return { collection: 'jobs', recordId: jobId };
    if (taskId) return { collection: 'tasks', recordId: taskId };
    if (partyId) {
      const col =
        partyCollection ??
        (db.people.some((p) => p.id === partyId) ? 'people' : 'accounts');
      return { collection: col, recordId: partyId };
    }
    return null;
  }, [collection, recordId, projectId, jobId, taskId, partyId, partyCollection, db.people]);

  const [linkedThreads, setLinkedThreads] = useState<LocalMailThread[]>([]);
  const [candidates, setCandidates] = useState<CandidateThreadMatch[]>([]);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(() => new Set());

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<LocalMailMessage[]>([]);
  const [links, setLinks] = useState<LocalThreadLink[]>([]);
  const [replyOpen, setReplyOpen] = useState(false);

  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [connectedGmailEmail, setConnectedGmailEmail] = useState<string | null>(null);
  const [isGmailProvider, setIsGmailProvider] = useState(false);

  useEffect(() => {
    if (!open) return;
    const bridge = desktop();
    if (!bridge) return;
    let active = true;
    Promise.all([
      bridge.getGmailConfig().catch(() => null),
      bridge.getImapConfig().catch(() => null),
    ]).then(([gmailCfg, imapCfg]) => {
      if (!active) return;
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
  }, [open]);

  const visibleCandidates = useMemo(() => {
    if (!target) return [];
    const linkedIds = new Set(linkedThreads.map((t) => t.threadId));
    return candidates.filter((c) => {
      if (linkedIds.has(c.thread.threadId)) return false;
      const key = `${target.collection}:${target.recordId}:${c.thread.threadId}`;
      return !dismissedKeys.has(key);
    });
  }, [candidates, linkedThreads, dismissedKeys, target]);

  const loadThreads = useCallback(async () => {
    const bridge = desktop();
    if (!bridge || !target) return;
    setLoadingThreads(true);
    setLoadError(null);
    try {
      const [linked, suggested] = await Promise.all([
        bridge.listLinkedThreadsForRecord({
          collection: target.collection,
          recordId: target.recordId,
          limit: 100,
        }),
        bridge
          .listCandidateThreadsForRecord({
            collection: target.collection,
            recordId: target.recordId,
            limit: 50,
          })
          .catch(() => [] as CandidateThreadMatch[]),
      ]);
      setLinkedThreads(linked);
      setCandidates(suggested);
      setSelectedId((prev) => {
        if (
          prev &&
          (linked.some((t) => t.threadId === prev) ||
            suggested.some((c) => c.thread.threadId === prev))
        ) {
          return prev;
        }
        return linked[0]?.threadId ?? suggested[0]?.thread.threadId ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load mail threads.');
    } finally {
      setLoadingThreads(false);
    }
  }, [target]);

  const loadSelectedDetails = useCallback(async (threadId: string) => {
    const bridge = desktop();
    if (!bridge) return;
    setLoadingMessages(true);
    setLoadError(null);
    try {
      const [msgs, threadLinks] = await Promise.all([
        bridge.getThreadMessages(threadId),
        bridge.listThreadLinks(threadId).catch(() => [] as LocalThreadLink[]),
      ]);
      setMessages(msgs);
      setLinks(threadLinks);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load messages.');
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setReplyOpen(false);
    void loadThreads();
  }, [open, loadThreads]);

  useEffect(() => {
    if (!open || !selectedId) {
      setMessages([]);
      setLinks([]);
      return;
    }
    setReplyOpen(false);
    void loadSelectedDetails(selectedId);
  }, [open, selectedId, loadSelectedDetails]);

  const selectedThread = useMemo(() => {
    if (!selectedId) return null;
    return (
      linkedThreads.find((t) => t.threadId === selectedId) ??
      visibleCandidates.find((c) => c.thread.threadId === selectedId)?.thread ??
      null
    );
  }, [selectedId, linkedThreads, visibleCandidates]);

  const selectedCandidate = useMemo(
    () => (selectedId ? visibleCandidates.find((c) => c.thread.threadId === selectedId) ?? null : null),
    [selectedId, visibleCandidates],
  );

  const singularKind = target ? formatRecordKindSingular(target.collection) : 'record';

  const handleLinkCandidate = async (threadId: string) => {
    const bridge = desktop();
    if (!bridge || !target || linkingId) return;
    setLinkingId(threadId);
    setLoadError(null);
    try {
      await bridge.linkThreadRecord({
        threadId,
        collection: target.collection,
        recordId: target.recordId,
      });
      dispatchTriageChanged();
      await loadThreads();
      if (selectedId === threadId) {
        await loadSelectedDetails(threadId);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to link thread.');
    } finally {
      setLinkingId(null);
    }
  };

  const handleDismissCandidate = (threadId: string) => {
    if (!target) return;
    const key = `${target.collection}:${target.recordId}:${threadId}`;
    setDismissedKeys((prev) => new Set(prev).add(key));
    if (selectedId === threadId) {
      setSelectedId(linkedThreads[0]?.threadId ?? null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-3xl">
        <SheetHeader className="border-b pr-12">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <SheetTitle className="flex items-center gap-2 truncate">
                <Mail className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">Mail · {title}</span>
              </SheetTitle>
              <SheetDescription>
                {plural(linkedThreads.length, 'linked thread')}
                {visibleCandidates.length > 0
                  ? ` · ${plural(visibleCandidates.length, 'suggestion')} from contacts`
                  : ''}
              </SheetDescription>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <LocalOnlyBadge />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loadingThreads || loadingMessages}
                onClick={() => {
                  void loadThreads();
                  if (selectedId) void loadSelectedDetails(selectedId);
                }}
              >
                <RefreshCw
                  className={loadingThreads || loadingMessages ? 'size-3.5 animate-spin' : 'size-3.5'}
                />
                Refresh
              </Button>
            </div>
          </div>
        </SheetHeader>

        {loadError && (
          <div className="mx-4 mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {loadError}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <div className="max-h-64 shrink-0 overflow-y-auto border-b border-border sm:max-h-none sm:w-72 sm:border-r sm:border-b-0">
            {/* Section 1: Linked threads */}
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-muted/60 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span>Linked threads</span>
              <span className="tabular-nums">{linkedThreads.length}</span>
            </div>
            {linkedThreads.length === 0 && !loadingThreads && (
              <div className="border-b border-border px-3.5 py-3 text-xs text-muted-foreground">
                No email threads linked to this {singularKind} yet.
              </div>
            )}
            {linkedThreads.map((thread) => {
              const active = thread.threadId === selectedId;
              return (
                <button
                  key={thread.threadId}
                  type="button"
                  onClick={() => setSelectedId(thread.threadId)}
                  className={cn(
                    'flex w-full flex-col gap-1 border-b border-border px-3.5 py-2.5 text-left transition-colors',
                    active ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/50 text-foreground',
                  )}
                >
                  <span className="line-clamp-2 text-sm font-medium leading-snug">
                    {thread.subject || '(No subject)'}
                  </span>
                  <span className="text-xs text-muted-foreground">{fmtDate(thread.lastDate)}</span>
                </button>
              );
            })}

            {/* Section 2: Suggested from contacts */}
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-muted/60 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Sparkles className="size-3" />
                Suggested from contacts
              </span>
              <span className="tabular-nums">{visibleCandidates.length}</span>
            </div>
            {visibleCandidates.length === 0 && !loadingThreads && (
              <div className="px-3.5 py-3 text-xs text-muted-foreground">
                No unlinked threads matched contacts on this {singularKind}.
              </div>
            )}
            {visibleCandidates.map((cand) => {
              const active = cand.thread.threadId === selectedId;
              const isLinking = linkingId === cand.thread.threadId;
              return (
                <div
                  key={cand.thread.threadId}
                  className={cn(
                    'flex flex-col gap-1.5 border-b border-border px-3.5 py-2.5 transition-colors',
                    active ? 'bg-primary/10' : 'hover:bg-muted/40',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedId(cand.thread.threadId)}
                    className="flex flex-col gap-0.5 text-left"
                  >
                    <span className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
                      {cand.thread.subject || '(No subject)'}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {fmtDate(cand.thread.lastDate)}
                    </span>
                    {cand.matchedEmails.length > 0 && (
                      <span className="truncate text-[11px] text-muted-foreground">
                        Matched: {cand.matchedEmails.join(', ')}
                      </span>
                    )}
                  </button>
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 gap-1 px-2 text-[11px]"
                      disabled={isLinking}
                      onClick={() => void handleLinkCandidate(cand.thread.threadId)}
                    >
                      <Link2 className="size-3" />
                      {isLinking ? 'Linking…' : `Link to this ${singularKind}`}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-[11px] text-muted-foreground"
                      onClick={() => handleDismissCandidate(cand.thread.threadId)}
                    >
                      <X className="size-3" />
                      Dismiss
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {!selectedThread ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <Empty>Select a linked or suggested thread to view messages.</Empty>
              </div>
            ) : (
              <div className="flex flex-col gap-4 p-4">
                <div className="flex flex-col gap-3 border-b border-border pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-foreground break-words">
                        {selectedThread.subject || '(No subject)'}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>{plural(messages.length, 'message')}</span>
                        <span>·</span>
                        <span>Last activity {fmtDate(selectedThread.lastDate)}</span>
                        {selectedCandidate && (
                          <Badge variant="outline" className="text-[10px] font-normal">
                            Suggested match
                          </Badge>
                        )}
                      </div>
                    </div>

                    {selectedCandidate && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={linkingId === selectedThread.threadId}
                        onClick={() => void handleLinkCandidate(selectedThread.threadId)}
                      >
                        <Link2 className="size-3.5" />
                        Link to this {singularKind}
                      </Button>
                    )}
                  </div>

                  <ThreadQuickConnectBar
                    thread={selectedThread}
                    messages={messages}
                    links={links}
                    connectedGmailEmail={connectedGmailEmail}
                    isGmailProvider={isGmailProvider}
                    replyOpen={replyOpen}
                    onReplyOpenChange={setReplyOpen}
                    showMarkTriaged={false}
                    showMute={false}
                    onLinksChanged={async () => {
                      await loadThreads();
                      await loadSelectedDetails(selectedThread.threadId);
                    }}
                    onThreadUpdated={async () => {
                      await loadThreads();
                      await loadSelectedDetails(selectedThread.threadId);
                    }}
                  />
                </div>

                <ThreadMessagesView
                  thread={selectedThread}
                  messages={messages}
                  loading={loadingMessages}
                  replyOpen={replyOpen}
                  onReplyOpenChange={setReplyOpen}
                  onReplySent={async () => {
                    await loadSelectedDetails(selectedThread.threadId);
                    await loadThreads();
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

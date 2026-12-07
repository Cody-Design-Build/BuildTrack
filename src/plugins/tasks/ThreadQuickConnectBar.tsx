// Pinned thread header + human quick-connect toolbar for local email threads (used in /email and MailDrawer).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  MoreHorizontal,
  Repeat,
  Reply,
  ShieldOff,
  X,
} from 'lucide-react';
import { ContactSheet, type SavedContactResult } from '../../components/ContactSheet';
import { JobForm } from '../../components/Forms';
import { PartyPicker } from '../../components/Party';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { findBySourceRef, putNote } from '../../core/notes/notes';
import { NOTE_KINDS, type NoteKind } from '../../core/notes/types';
import {
  desktop,
  type LocalMailMessage,
  type LocalMailThread,
  type LocalThreadLink,
  type LocalTriageItem,
  type MailLinkCollection,
} from '../../desktop';
import { fmtDate, meOf, plural, todayYmd } from '../../model';
import { useNotable } from '../../notable';
import { useStoreOf } from '../../store';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { buildProject, putProject } from './projects';
import { ProjectForm } from './ProjectForm';
import { TaskFormCore } from './TaskFormCore';
import { ThreadLinkPickers } from './ThreadLinkPickers';
import { ThreadPeopleStrip } from './ThreadPeopleStrip';
import {
  MAX_HUMAN_NOTE_CHARS,
  buildDefaultNoteSummary,
  buildHumanNoteInput,
  buildHumanTaskPreset,
  cleanSubjectForProjectName,
  collectThreadExternalParticipants,
  dispatchTriageChanged,
  extractEmailAddress,
  extractEmailDomain,
  formatWaitingOnSummary,
  gmailThreadUrl,
  resolveLinkMeta,
  resolveThreadParticipants,
} from './triage-helpers';
import type { TasksDb, WaitingOn } from './types';

export interface ThreadQuickConnectBarProps {
  thread: LocalMailThread;
  messages: LocalMailMessage[];
  links: LocalThreadLink[];
  proposals?: LocalTriageItem[];
  accountEmail?: string | null;
  connectedGmailEmail?: string | null;
  isGmailProvider?: boolean;
  replyOpen: boolean;
  onReplyOpenChange: (open: boolean) => void;
  onLinksChanged?: () => Promise<void> | void;
  onThreadUpdated?: (notice?: string) => Promise<void> | void;
  showMarkTriaged?: boolean;
  showMute?: boolean;
  headerBadge?: ReactNode;
  headerAction?: ReactNode;
}

export function ThreadQuickConnectBar({
  thread,
  messages,
  links,
  proposals,
  accountEmail,
  connectedGmailEmail,
  isGmailProvider = false,
  replyOpen,
  onReplyOpenChange,
  onLinksChanged,
  onThreadUpdated,
  showMarkTriaged = true,
  showMute = true,
  headerBadge,
  headerAction,
}: ThreadQuickConnectBarProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const notable = useNotable();

  const [detailsExpanded, setDetailsExpanded] = useState(true);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteBody, setNoteBody] = useState('');
  const [noteKind, setNoteKind] = useState<NoteKind>('email');
  const [noteTargetKey, setNoteTargetKey] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [jobCreateOpen, setJobCreateOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [contactCreateOpen, setContactCreateOpen] = useState(false);

  const [waitingOpen, setWaitingOpen] = useState(false);
  const [waitingSide, setWaitingSide] = useState<WaitingOn['side']>('party');
  const [waitingPartyId, setWaitingPartyId] = useState('');
  const [waitingNote, setWaitingNote] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setNoteOpen(false);
    setJobCreateOpen(false);
    setTaskOpen(false);
    setProjectOpen(false);
    setContactCreateOpen(false);
    setWaitingOpen(false);
    setFeedback(null);
    setActionError(null);
    setNoteError(null);
  }, [thread.threadId]);

  const effectiveLinks = useMemo(() => {
    const out: { collection: MailLinkCollection; recordId: string }[] = links.map((l) => ({
      collection: l.collection,
      recordId: l.recordId,
    }));
    const add = (collection: MailLinkCollection, recordId: string | null) => {
      if (!recordId) return;
      if (!out.some((x) => x.collection === collection && x.recordId === recordId)) {
        out.push({ collection, recordId });
      }
    };
    add('projects', thread.linkedProjectId);
    add('jobs', thread.linkedJobId);
    return out;
  }, [links, thread.linkedJobId, thread.linkedProjectId]);

  const linkedProject = useMemo(() => {
    const pid = effectiveLinks.find((l) => l.collection === 'projects')?.recordId;
    return pid ? db.projects.find((p) => p.id === pid) : undefined;
  }, [effectiveLinks, db.projects]);

  const linkedJobIds = useMemo(
    () => new Set(effectiveLinks.filter((l) => l.collection === 'jobs').map((l) => l.recordId)),
    [effectiveLinks],
  );

  const primaryLinkedJobId = useMemo(
    () =>
      effectiveLinks.find((l) => l.collection === 'jobs')?.recordId ||
      linkedProject?.jobId ||
      thread.linkedJobId ||
      undefined,
    [effectiveLinks, linkedProject?.jobId, thread.linkedJobId],
  );

  const waitingSummary = useMemo(
    () => formatWaitingOnSummary(db, linkedProject?.waitingOn),
    [db, linkedProject?.waitingOn],
  );

  const anchorMessage = useMemo(() => {
    const latestInbound = [...messages].reverse().find((m) => m.direction === 'inbound');
    return latestInbound ?? messages[messages.length - 1];
  }, [messages]);

  const senderEmail = anchorMessage ? extractEmailAddress(anchorMessage.fromAddr) : '';
  const senderDomain = anchorMessage ? extractEmailDomain(anchorMessage.fromAddr) : '';
  const ownEmail = meOf(db)?.email;

  const ownEmails = useMemo(
    () => [accountEmail, connectedGmailEmail, ownEmail],
    [accountEmail, connectedGmailEmail, ownEmail],
  );

  const participants = useMemo(
    () => resolveThreadParticipants(db, messages, ownEmails),
    [db, messages, ownEmails],
  );

  const threadParticipantIds = useMemo(() => {
    const people = new Set<string>();
    const accounts = new Set<string>();
    for (const p of participants) {
      if (p.kind === 'person' && p.recordId) people.add(p.recordId);
      if (p.kind === 'account' && p.recordId) accounts.add(p.recordId);
    }
    return { people, accounts };
  }, [participants]);

  const externalParticipants = useMemo(
    () => collectThreadExternalParticipants(db, messages, ownEmails),
    [db, messages, ownEmails],
  );

  const linkedJobOrProjectTargets = useMemo(
    () =>
      effectiveLinks
        .filter((l) => l.collection === 'jobs' || l.collection === 'projects')
        .map((l) => resolveLinkMeta(db, l.collection, l.recordId)),
    [effectiveLinks, db],
  );

  const alreadyLoggedNote = anchorMessage?.sourceRef
    ? findBySourceRef(db, anchorMessage.sourceRef)
    : undefined;
  const gmailUrl = gmailThreadUrl(connectedGmailEmail, isGmailProvider, thread.threadId);
  const taskPreset = useMemo(
    () => buildHumanTaskPreset(thread, links, db),
    [thread, links, db],
  );

  const openLogNote = () => {
    setNoteBody(buildDefaultNoteSummary(thread, messages, proposals));
    setNoteKind('email');
    setNoteError(null);
    const firstTarget = effectiveLinks[0];
    setNoteTargetKey(firstTarget ? `${firstTarget.collection}:${firstTarget.recordId}` : '');
    setNoteOpen(true);
  };

  const openWaitingEditor = () => {
    if (!linkedProject) return;
    setWaitingSide(linkedProject.waitingOn?.side ?? 'party');
    setWaitingPartyId(linkedProject.waitingOn?.partyId ?? taskPreset.presetPartyId ?? '');
    setWaitingNote(linkedProject.waitingOn?.note ?? '');
    setWaitingOpen(true);
  };

  const handleLinkRecords = async (
    records: readonly { collection: MailLinkCollection; recordId: string }[],
  ) => {
    const bridge = desktop();
    if (!bridge || busy || records.length === 0) return;
    setBusy(true);
    setActionError(null);
    try {
      for (const rec of records) {
        await bridge.linkThreadRecord({
          threadId: thread.threadId,
          collection: rec.collection,
          recordId: rec.recordId,
        });
      }
      dispatchTriageChanged();
      await onLinksChanged?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to link record.');
    } finally {
      setBusy(false);
    }
  };

  const handleLinkRecord = async (collection: MailLinkCollection, recordId: string) => {
    await handleLinkRecords([{ collection, recordId }]);
  };

  const handleContactCreated = (result: SavedContactResult) => {
    const toLink: { collection: MailLinkCollection; recordId: string }[] = [];
    if (result.kind === 'person') {
      toLink.push({ collection: 'people', recordId: result.personId });
      if (result.accountId) {
        toLink.push({ collection: 'accounts', recordId: result.accountId });
      }
    } else {
      toLink.push({ collection: 'accounts', recordId: result.accountId });
    }
    if (result.jobId && !linkedJobIds.has(result.jobId)) {
      toLink.push({ collection: 'jobs', recordId: result.jobId });
    }
    void handleLinkRecords(toLink);
    dispatchTriageChanged();
    setFeedback(
      result.existed
        ? `Linked ${result.label} to this thread.`
        : `Added ${result.label} to CRM and linked to this thread.`,
    );
  };

  const handleUnlinkRecord = async (collection: MailLinkCollection, recordId: string) => {
    const bridge = desktop();
    if (!bridge || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await bridge.unlinkThreadRecord({ threadId: thread.threadId, collection, recordId });
      dispatchTriageChanged();
      await onLinksChanged?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to unlink record.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNote = () => {
    const targets: { collection: MailLinkCollection; recordId: string }[] = [];
    if (noteTargetKey.includes(':')) {
      const idx = noteTargetKey.indexOf(':');
      targets.push({
        collection: noteTargetKey.slice(0, idx) as MailLinkCollection,
        recordId: noteTargetKey.slice(idx + 1),
      });
    } else {
      targets.push(...effectiveLinks);
    }

    const authorId = meOf(db)?.id ?? db.team[0]?.id ?? '';
    const res = buildHumanNoteInput(db, notable, {
      thread,
      anchorMessage,
      body: noteBody,
      targets,
      authorId,
      kind: noteKind,
    });
    if (res.error || !res.input) {
      setNoteError(res.error ?? 'Could not save note.');
      return;
    }

    const input = res.input;
    update((current) => putNote(current, notable, input) as TasksDb);
    setNoteOpen(false);
    setNoteError(null);
    setFeedback('Note shared to BuildTrack.');
    dispatchTriageChanged();
  };

  const handleSaveWaitingOn = () => {
    if (!linkedProject) return;
    const waitingOn: WaitingOn = {
      side: waitingSide,
      ...(waitingSide === 'party' && waitingPartyId ? { partyId: waitingPartyId } : {}),
      since: todayYmd(),
      ...(waitingNote.trim() ? { note: waitingNote.trim() } : {}),
    };
    update((d) =>
      putProject(d, buildProject({ name: linkedProject.name, waitingOn }, linkedProject)),
    );
    setWaitingOpen(false);
    setFeedback(`Updated waiting on for ${linkedProject.name}.`);
    dispatchTriageChanged();
  };

  const handleClearWaitingOn = () => {
    if (!linkedProject) return;
    update((d) =>
      putProject(d, buildProject({ name: linkedProject.name, waitingOn: undefined }, linkedProject)),
    );
    setWaitingOpen(false);
    setFeedback(`Cleared waiting on for ${linkedProject.name}.`);
    dispatchTriageChanged();
  };

  const handleMarkTriaged = async () => {
    const bridge = desktop();
    if (!bridge || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await bridge.markThreadTriaged(thread.threadId);
      dispatchTriageChanged();
      await onThreadUpdated?.('Marked triaged locally.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to mark thread triaged.');
    } finally {
      setBusy(false);
    }
  };

  const handleAlwaysLink = async (
    email: string,
    collection: MailLinkCollection,
    recordId: string,
    targetLabel: string,
  ) => {
    const bridge = desktop();
    if (!bridge || !email || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await bridge.addMailRule({
        matchType: 'sender_email',
        matchValue: email,
        action: 'auto_link',
        target: { collection, recordId },
      });
      const linkedCount = res.threadsLinked ?? 0;
      const msg = `Auto-link saved: emails with ${email} → ${targetLabel} (${plural(linkedCount, 'thread')} linked).`;
      setFeedback(msg);
      dispatchTriageChanged();
      await onThreadUpdated?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save auto-link rule.');
    } finally {
      setBusy(false);
    }
  };

  const handleMuteSender = async () => {
    const bridge = desktop();
    if (!bridge || !senderEmail || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await bridge.addMailRule({
        matchType: 'sender_email',
        matchValue: senderEmail,
        action: 'ignore',
      });
      dispatchTriageChanged();
      await onThreadUpdated?.(
        `Muted ${senderEmail} (${res.threadsIgnored} thread${res.threadsIgnored === 1 ? '' : 's'} ignored, ${res.proposalsDismissed} proposal${res.proposalsDismissed === 1 ? '' : 's'} dismissed).`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to add mute rule.');
    } finally {
      setBusy(false);
    }
  };

  const handleMuteDomain = async () => {
    const bridge = desktop();
    if (!bridge || !senderDomain || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await bridge.addMailRule({
        matchType: 'sender_domain',
        matchValue: senderDomain,
        action: 'ignore',
      });
      dispatchTriageChanged();
      await onThreadUpdated?.(
        `Muted @${senderDomain} (${res.threadsIgnored} thread${res.threadsIgnored === 1 ? '' : 's'} ignored, ${res.proposalsDismissed} proposal${res.proposalsDismissed === 1 ? '' : 's'} dismissed).`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to add domain rule.');
    } finally {
      setBusy(false);
    }
  };

  const handleIgnoreThread = async () => {
    const bridge = desktop();
    if (!bridge || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await bridge.linkThread(thread.threadId, { ignored: true });
      dispatchTriageChanged();
      await onThreadUpdated?.('Thread ignored locally.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to ignore thread.');
    } finally {
      setBusy(false);
    }
  };

  const noteTargetOptions = useMemo(() => {
    const opts: { key: string; label: string }[] = [];
    for (const l of effectiveLinks) {
      const meta = resolveLinkMeta(db, l.collection, l.recordId);
      opts.push({
        key: `${l.collection}:${l.recordId}`,
        label: `${meta.kindLabel}: ${meta.label} (linked)`,
      });
    }
    const existingKeys = new Set(opts.map((o) => o.key));
    for (const p of db.projects) {
      const key = `projects:${p.id}`;
      if (!existingKeys.has(key)) opts.push({ key, label: `Project: ${p.name}` });
    }
    for (const j of db.jobs) {
      const key = `jobs:${j.id}`;
      if (!existingKeys.has(key)) opts.push({ key, label: `Job: ${j.name}` });
    }
    for (const a of db.accounts) {
      const key = `accounts:${a.id}`;
      if (!existingKeys.has(key)) opts.push({ key, label: `Company: ${a.name}` });
    }
    for (const p of db.people) {
      const key = `people:${p.id}`;
      const name = `${p.firstName} ${p.lastName}`.trim() || p.email;
      if (!existingKeys.has(key)) opts.push({ key, label: `Person: ${name}` });
    }
    return opts;
  }, [effectiveLinks, db]);

  const selectedNoteTargetLabel = useMemo(() => {
    if (!noteTargetKey.includes(':')) return null;
    const idx = noteTargetKey.indexOf(':');
    const collection = noteTargetKey.slice(0, idx) as MailLinkCollection;
    const recordId = noteTargetKey.slice(idx + 1);
    return resolveLinkMeta(db, collection, recordId).label;
  }, [db, noteTargetKey]);

  return (
    <div className="flex flex-col gap-2.5">
      {/* Row 1: Subject + metadata + primary actions (Reply, Mark triaged, ... overflow, collapse) */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold leading-snug text-foreground break-words">
            {thread.subject || '(No subject)'}
          </h2>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>{plural(messages.length, 'message')}</span>
            <span>·</span>
            <span>Last activity {fmtDate(thread.lastDate)}</span>
            {thread.ignored && <Pill label="Ignored" color={STATUS_TONE.void} />}
            {!thread.ignored && thread.triageStatus === 'triaged' && (
              <Pill label="Triaged" color={STATUS_TONE.done} />
            )}
            {headerBadge}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {headerAction}

          <Button
            type="button"
            size="sm"
            variant={replyOpen ? 'secondary' : 'default'}
            className="h-7 gap-1 px-2.5 text-xs"
            onClick={() => onReplyOpenChange(!replyOpen)}
          >
            <Reply className="size-3.5" />
            Reply
          </Button>

          {showMarkTriaged && thread.triageStatus !== 'triaged' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={busy}
              onClick={() => void handleMarkTriaged()}
            >
              <CheckCheck className="size-3.5" />
              Mark triaged
            </Button>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label="More thread actions"
                className="h-7 w-7 p-0"
                disabled={busy}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Repeat className="size-3.5" />
                  <span>Always link sender</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-80">
                  {linkedJobOrProjectTargets.length === 0 ? (
                    <DropdownMenuItem disabled>
                      Link a job or project first to auto-link senders
                    </DropdownMenuItem>
                  ) : externalParticipants.length === 0 ? (
                    <DropdownMenuItem disabled>
                      No external participants on this thread
                    </DropdownMenuItem>
                  ) : (
                    linkedJobOrProjectTargets.map((target, tIdx) => (
                      <div key={`${target.collection}:${target.recordId}`}>
                        {tIdx > 0 && <DropdownMenuSeparator />}
                        {externalParticipants.map((p) => (
                          <DropdownMenuItem
                            key={`${target.collection}:${target.recordId}:${p.email}`}
                            className="flex flex-col items-start gap-0.5 py-1.5"
                            onSelect={() =>
                              void handleAlwaysLink(
                                p.email,
                                target.collection,
                                target.recordId,
                                target.label,
                              )
                            }
                          >
                            <span className="text-xs leading-snug">
                              Always link <span className="font-medium">{p.displayName}</span> →{' '}
                              <span className="font-medium">{target.label}</span>
                            </span>
                            {p.displayName.toLowerCase() !== p.email && (
                              <span className="text-[11px] text-muted-foreground">{p.email}</span>
                            )}
                          </DropdownMenuItem>
                        ))}
                      </div>
                    ))
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>

              {showMute && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <ShieldOff className="size-3.5" />
                    <span>Mute</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-64">
                    {senderEmail && (
                      <DropdownMenuItem onSelect={() => void handleMuteSender()}>
                        Mute sender ({senderEmail})
                      </DropdownMenuItem>
                    )}
                    {senderDomain && (
                      <DropdownMenuItem onSelect={() => void handleMuteDomain()}>
                        Mute domain (@{senderDomain})
                      </DropdownMenuItem>
                    )}
                    {(senderEmail || senderDomain) && <DropdownMenuSeparator />}
                    <DropdownMenuItem onSelect={() => void handleIgnoreThread()}>
                      Ignore this thread
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              {gmailUrl && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <a href={gmailUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="size-3.5" />
                      <span>Open in Gmail</span>
                    </a>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={detailsExpanded ? 'Collapse thread details' : 'Expand thread details'}
            aria-expanded={detailsExpanded}
            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => setDetailsExpanded((v) => !v)}
          >
            {detailsExpanded ? (
              <ChevronUp className="size-4" />
            ) : (
              <ChevronDown className="size-4" />
            )}
          </Button>
        </div>
      </div>

      {/* Collapsible details: People in thread, Links (4 slots), Actions row */}
      {detailsExpanded && (
        <div className="flex flex-col gap-2.5">
          {/* People in thread strip */}
          <ThreadPeopleStrip
            participants={participants}
            linkedJobId={primaryLinkedJobId}
            linkedJobIds={linkedJobIds}
            busy={busy}
            onLinkRecords={handleLinkRecords}
            onFeedback={setFeedback}
          />

          {/* Dedicated 4-slot Links panel */}
          <ThreadLinkPickers
            db={db}
            effectiveLinks={effectiveLinks}
            threadParticipantIds={threadParticipantIds}
            busy={busy}
            onLinkRecord={handleLinkRecord}
            onUnlinkRecord={handleUnlinkRecord}
            onCreateJob={() => setJobCreateOpen(true)}
            onCreateProject={() => setProjectOpen(true)}
            onCreateTask={() => setTaskOpen(true)}
            onCreateContact={() => setContactCreateOpen(true)}
          />

          {/* Actions row */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Popover
              open={noteOpen}
              onOpenChange={(o) => (o ? openLogNote() : setNoteOpen(false))}
            >
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2.5 text-xs"
                >
                  <FileText className="size-3.5" />
                  Save note
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-96 max-w-[calc(100vw-2rem)] space-y-2.5 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-foreground">Save note</div>
                    <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                      {selectedNoteTargetLabel
                        ? `Saves a shared team note onto ${selectedNoteTargetLabel}'s Notes tab.`
                        : "Saves a shared team note onto the selected record's Notes tab."}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close note form"
                    onClick={() => setNoteOpen(false)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>

                {alreadyLoggedNote && (
                  <div className="rounded-md border border-border bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
                    This email already has a logged note ({alreadyLoggedNote.date}). Deduplication
                    will prevent saving a duplicate.
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    aria-label="Target record"
                    className="b-input h-8 rounded-md border bg-card px-2 text-xs"
                    value={noteTargetKey}
                    onChange={(e) => setNoteTargetKey(e.target.value)}
                  >
                    <option value="">Choose record to log on…</option>
                    {noteTargetOptions.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Note kind"
                    className="b-input h-8 rounded-md border bg-card px-2 text-xs"
                    value={noteKind}
                    onChange={(e) => setNoteKind(e.target.value as NoteKind)}
                  >
                    {NOTE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </div>

                <Textarea
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  rows={3}
                  placeholder="Write a concise summary (not the raw email body)…"
                  aria-label="Concise note summary"
                />

                {noteError && (
                  <div className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                    {noteError}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span
                    className={
                      noteBody.trim().length > MAX_HUMAN_NOTE_CHARS
                        ? 'text-destructive'
                        : undefined
                    }
                  >
                    {noteBody.trim().length} / {MAX_HUMAN_NOTE_CHARS} chars
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      onClick={() => setNoteOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={
                        !!alreadyLoggedNote ||
                        !noteBody.trim() ||
                        noteBody.trim().length > MAX_HUMAN_NOTE_CHARS
                      }
                      onClick={handleSaveNote}
                    >
                      Approve &amp; share
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {linkedProject && (
              <Popover
                open={waitingOpen}
                onOpenChange={(o) => (o ? openWaitingEditor() : setWaitingOpen(false))}
              >
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className={cn(
                      'h-7 max-w-64 gap-1 px-2.5 text-xs',
                      waitingSummary && 'border-primary/40 bg-primary/5 text-foreground',
                    )}
                  >
                    <Clock className="size-3.5 shrink-0" />
                    <span className="truncate">{waitingSummary ?? 'Waiting on'}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 space-y-3 p-3">
                  <div className="text-xs font-semibold text-foreground">
                    Waiting on · {linkedProject.name}
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={waitingSide === 'party' ? 'default' : 'outline'}
                      className="h-7 flex-1 text-xs"
                      onClick={() => setWaitingSide('party')}
                    >
                      Contact
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={waitingSide === 'us' ? 'default' : 'outline'}
                      className="h-7 flex-1 text-xs"
                      onClick={() => setWaitingSide('us')}
                    >
                      Our team
                    </Button>
                  </div>
                  {waitingSide === 'party' && (
                    <div>
                      <div className="mb-1 text-xs text-muted-foreground">
                        Who are we waiting on?
                      </div>
                      <PartyPicker
                        value={waitingPartyId}
                        onChange={setWaitingPartyId}
                        placeholder="Choose person or company"
                        allowClear
                      />
                    </div>
                  )}
                  <div>
                    <div className="mb-1 text-xs text-muted-foreground">
                      What are we waiting on?
                    </div>
                    <Input
                      value={waitingNote}
                      onChange={(e) => setWaitingNote(e.target.value)}
                      placeholder="e.g. Revised tile quote"
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    {linkedProject.waitingOn ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-muted-foreground"
                        onClick={handleClearWaitingOn}
                      >
                        Clear
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      onClick={handleSaveWaitingOn}
                    >
                      Approve &amp; share
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        </div>
      )}

      {feedback && (
        <div className="rounded-md border border-border bg-muted/60 px-3 py-1.5 text-xs text-foreground">
          {feedback}
        </div>
      )}

      {actionError && (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          {actionError}
        </div>
      )}

      {jobCreateOpen && (
        <JobForm
          presentation="sheet"
          presetName={cleanSubjectForProjectName(thread.subject)}
          presetCustomerId={taskPreset.presetPartyId}
          onClose={() => setJobCreateOpen(false)}
          onSaved={(jobId) => {
            void handleLinkRecord('jobs', jobId);
            setFeedback('Job created and linked to this thread.');
          }}
        />
      )}

      {taskOpen && (
        <TaskFormCore
          presentation="sheet"
          presetName={taskPreset.presetName}
          presetJobId={taskPreset.presetJobId}
          presetProjectId={taskPreset.presetProjectId}
          presetPartyId={taskPreset.presetPartyId}
          onClose={() => {
            setTaskOpen(false);
            dispatchTriageChanged();
          }}
          onSaved={(taskId) => {
            void handleLinkRecord('tasks', taskId);
            setFeedback('Task created and linked to this thread.');
          }}
        />
      )}

      {projectOpen && (
        <ProjectForm
          presentation="sheet"
          presetName={cleanSubjectForProjectName(thread.subject)}
          presetJobId={taskPreset.presetJobId}
          presetPartyId={taskPreset.presetPartyId}
          onClose={() => setProjectOpen(false)}
          onSaved={(newProjectId) => {
            void handleLinkRecord('projects', newProjectId);
            setFeedback('Project created and linked to this thread.');
          }}
        />
      )}

      {contactCreateOpen && (
        <ContactSheet
          defaultKind="person"
          presetJobId={primaryLinkedJobId}
          onClose={() => setContactCreateOpen(false)}
          onSaved={handleContactCreated}
        />
      )}
    </div>
  );
}

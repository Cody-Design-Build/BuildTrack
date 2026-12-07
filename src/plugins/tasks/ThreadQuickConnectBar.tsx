// Reusable human quick-connect toolbar for local email threads (used in /triage and MailDrawer).
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Briefcase,
  Building2,
  CheckCheck,
  Clock,
  ExternalLink,
  FileText,
  FolderKanban,
  ListTodo,
  Repeat,
  Reply,
  ShieldOff,
  SquareCheck,
  User,
  X,
} from 'lucide-react';
import { PartyPicker } from '../../components/Party';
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
import { meOf, plural, todayYmd } from '../../model';
import { useNotable } from '../../notable';
import { useStoreOf } from '../../store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { buildProject, putProject } from './projects';
import { TaskFormCore } from './TaskFormCore';
import { ThreadLinkPickers } from './ThreadLinkPickers';
import {
  MAX_HUMAN_NOTE_CHARS,
  buildDefaultNoteSummary,
  buildHumanNoteInput,
  buildHumanTaskPreset,
  collectThreadExternalParticipants,
  dispatchTriageChanged,
  extractEmailAddress,
  extractEmailDomain,
  gmailThreadUrl,
  resolveLinkMeta,
} from './triage-helpers';
import type { TasksDb, WaitingOn } from './types';

function LinkIcon({ collection }: { collection: MailLinkCollection }) {
  switch (collection) {
    case 'jobs':
      return <Briefcase className="size-3 shrink-0" />;
    case 'projects':
      return <FolderKanban className="size-3 shrink-0" />;
    case 'tasks':
      return <SquareCheck className="size-3 shrink-0" />;
    case 'people':
      return <User className="size-3 shrink-0" />;
    case 'accounts':
      return <Building2 className="size-3 shrink-0" />;
  }
}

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
}: ThreadQuickConnectBarProps) {
  const { db, update } = useStoreOf<TasksDb>();
  const notable = useNotable();

  const [noteOpen, setNoteOpen] = useState(false);
  const [noteBody, setNoteBody] = useState('');
  const [noteKind, setNoteKind] = useState<NoteKind>('email');
  const [noteTargetKey, setNoteTargetKey] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [taskOpen, setTaskOpen] = useState(false);

  const [waitingOpen, setWaitingOpen] = useState(false);
  const [waitingSide, setWaitingSide] = useState<WaitingOn['side']>('party');
  const [waitingPartyId, setWaitingPartyId] = useState('');
  const [waitingNote, setWaitingNote] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setNoteOpen(false);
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

  const anchorMessage = useMemo(() => {
    const latestInbound = [...messages].reverse().find((m) => m.direction === 'inbound');
    return latestInbound ?? messages[messages.length - 1];
  }, [messages]);

  const senderEmail = anchorMessage ? extractEmailAddress(anchorMessage.fromAddr) : '';
  const senderDomain = anchorMessage ? extractEmailDomain(anchorMessage.fromAddr) : '';
  const ownEmail = meOf(db)?.email;
  const externalParticipants = useMemo(
    () =>
      collectThreadExternalParticipants(db, messages, [
        accountEmail,
        connectedGmailEmail,
        ownEmail,
      ]),
    [db, messages, accountEmail, connectedGmailEmail, ownEmail],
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

  const handleLinkRecord = async (collection: MailLinkCollection, recordId: string) => {
    const bridge = desktop();
    if (!bridge || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await bridge.linkThreadRecord({ threadId: thread.threadId, collection, recordId });
      dispatchTriageChanged();
      await onLinksChanged?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to link record.');
    } finally {
      setBusy(false);
    }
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
      opts.push({ key: `${l.collection}:${l.recordId}`, label: `${meta.kindLabel}: ${meta.label} (linked)` });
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

  return (
    <div className="flex flex-col gap-2.5">
      {/* Linked record chips + Link to… picker */}
      <div className="flex flex-wrap items-center gap-1.5">
        {effectiveLinks.map((l) => {
          const meta = resolveLinkMeta(db, l.collection, l.recordId);
          return (
            <Badge
              key={`${l.collection}:${l.recordId}`}
              variant="secondary"
              className="gap-1 pr-1 font-normal"
            >
              <LinkIcon collection={l.collection} />
              {meta.href ? (
                <Link to={meta.href} className="max-w-44 truncate hover:text-primary hover:underline">
                  {meta.label}
                </Link>
              ) : (
                <span className="max-w-44 truncate">{meta.label}</span>
              )}
              <button
                type="button"
                aria-label={`Unlink ${meta.label}`}
                disabled={busy}
                onClick={() => void handleUnlinkRecord(l.collection, l.recordId)}
                className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </Badge>
          );
        })}

        <ThreadLinkPickers
          db={db}
          effectiveLinks={effectiveLinks}
          busy={busy}
          onLinkRecord={handleLinkRecord}
        />
      </div>

      {/* Human quick-connect action buttons */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={openLogNote}>
          <FileText className="size-3.5" />
          + Log note
        </Button>

        <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setTaskOpen(true)}>
          <ListTodo className="size-3.5" />
          + Create task
        </Button>

        {linkedProject && (
          <Popover open={waitingOpen} onOpenChange={(o) => (o ? openWaitingEditor() : setWaitingOpen(false))}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs">
                <Clock className="size-3.5" />
                Set waiting on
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
                  <div className="mb-1 text-xs text-muted-foreground">Who are we waiting on?</div>
                  <PartyPicker
                    value={waitingPartyId}
                    onChange={setWaitingPartyId}
                    placeholder="Choose person or company"
                    allowClear
                  />
                </div>
              )}
              <div>
                <div className="mb-1 text-xs text-muted-foreground">What are we waiting on?</div>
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
                <Button type="button" size="sm" className="h-7 px-2.5 text-xs" onClick={handleSaveWaitingOn}>
                  Approve &amp; share
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}

        {showMarkTriaged && thread.triageStatus !== 'triaged' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={busy}
            onClick={() => void handleMarkTriaged()}
          >
            <CheckCheck className="size-3.5" />
            Mark triaged
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={busy}>
              <Repeat className="size-3.5" />
              Always link
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-80">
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
                        void handleAlwaysLink(p.email, target.collection, target.recordId, target.label)
                      }
                    >
                      <span className="text-xs leading-snug">
                        Always link emails with <span className="font-medium">{p.displayName}</span> →{' '}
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
          </DropdownMenuContent>
        </DropdownMenu>

        {showMute && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={busy}>
                <ShieldOff className="size-3.5" />
                Mute
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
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
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <Button
          type="button"
          size="sm"
          variant={replyOpen ? 'secondary' : 'outline'}
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onReplyOpenChange(!replyOpen)}
        >
          <Reply className="size-3.5" />
          Reply
        </Button>

        {gmailUrl && (
          <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-muted-foreground" asChild>
            <a href={gmailUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="size-3.5" />
              Open in Gmail
            </a>
          </Button>
        )}
      </div>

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

      {/* Inline + Log note form */}
      {noteOpen && (
        <div className="rounded-lg border border-border bg-card p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              Log summary note to BuildTrack
            </span>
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
              This email already has a logged note ({alreadyLoggedNote.date}). Deduplication will prevent saving a duplicate.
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
            <span className={noteBody.trim().length > MAX_HUMAN_NOTE_CHARS ? 'text-destructive' : undefined}>
              {noteBody.trim().length} / {MAX_HUMAN_NOTE_CHARS} chars
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setNoteOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-7 text-xs"
                disabled={!!alreadyLoggedNote || !noteBody.trim() || noteBody.trim().length > MAX_HUMAN_NOTE_CHARS}
                onClick={handleSaveNote}
              >
                Approve &amp; share
              </Button>
            </div>
          </div>
        </div>
      )}

      {taskOpen && (
        <TaskFormCore
          presetName={taskPreset.presetName}
          presetJobId={taskPreset.presetJobId}
          presetProjectId={taskPreset.presetProjectId}
          presetPartyId={taskPreset.presetPartyId}
          onClose={() => {
            setTaskOpen(false);
            dispatchTriageChanged();
          }}
        />
      )}
    </div>
  );
}

// Chronological local email messages viewer and human-confirmed reply box.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Code2, FileText, Image as ImageIcon, Paperclip, Send, Upload } from 'lucide-react';
import { Empty } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import {
  desktop,
  type LocalMailAttachment,
  type LocalMailMessage,
  type LocalMailThread,
  type LocalThreadLink,
} from '../../desktop';
import { fmtDate, meOf, timeLabel } from '../../model';
import { useStoreOf } from '../../store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { AttachMailFileDialog } from './AttachMailFileDialog';
import { formatAttachmentSize, isPdfOrImageAttachment } from './mail-attachments';
import {
  buildSafeEmailHtmlDoc,
  dispatchTriageChanged,
  resolveAddressDisplay,
  splitAddressHeaderEntries,
  type ResolvedAddressDisplay,
} from './triage-helpers';
import type { TasksDb } from './types';

function AddressChip({ addr, emphasize = false }: { addr: ResolvedAddressDisplay; emphasize?: boolean }) {
  const showEmail =
    addr.email.length > 0 && addr.displayName.toLowerCase() !== addr.email.toLowerCase();

  if (addr.kind === 'self') {
    return (
      <span title={addr.email} className={emphasize ? 'font-medium text-foreground' : 'text-muted-foreground'}>
        You
        {emphasize && showEmail && (
          <span className="ml-1 font-normal text-muted-foreground">&lt;{addr.email}&gt;</span>
        )}
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-baseline gap-1">
      {addr.href ? (
        <Link
          to={addr.href}
          className="font-medium text-foreground hover:text-primary hover:underline"
        >
          {addr.displayName}
        </Link>
      ) : (
        <span className={emphasize ? 'font-medium text-foreground' : 'text-foreground/90'}>
          {addr.displayName}
        </span>
      )}
      {showEmail && (
        <span className="text-muted-foreground break-all">&lt;{addr.email}&gt;</span>
      )}
    </span>
  );
}

export interface ThreadMessagesViewProps {
  thread: LocalMailThread;
  messages: LocalMailMessage[];
  links?: LocalThreadLink[];
  loading?: boolean;
  accountEmail?: string | null;
  connectedGmailEmail?: string | null;
  replyOpen: boolean;
  onReplyOpenChange: (open: boolean) => void;
  onReplySent?: () => Promise<void> | void;
  onAttachmentSaved?: (summary: string) => void;
}

export function ThreadMessagesView({
  thread,
  messages,
  links = [],
  loading = false,
  accountEmail,
  connectedGmailEmail,
  replyOpen,
  onReplyOpenChange,
  onReplySent,
  onAttachmentSaved,
}: ThreadMessagesViewProps) {
  const { db } = useStoreOf<TasksDb>();
  const ownEmail = meOf(db)?.email;
  const ownEmails = useMemo(
    () => [accountEmail, connectedGmailEmail, ownEmail],
    [accountEmail, connectedGmailEmail, ownEmail],
  );

  const [replyText, setReplyText] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replySent, setReplySent] = useState(false);
  const [htmlEnabledIds, setHtmlEnabledIds] = useState<Set<string>>(() => new Set());
  const [remoteImagesIds, setRemoteImagesIds] = useState<Set<string>>(() => new Set());
  const [attachTarget, setAttachTarget] = useState<{
    message: LocalMailMessage;
    attachment: LocalMailAttachment;
    attachmentIndex: number;
  } | null>(null);

  useEffect(() => {
    setReplyText('');
    setConfirming(false);
    setReplyError(null);
    setReplySent(false);
    setHtmlEnabledIds(new Set());
    setRemoteImagesIds(new Set());
    setAttachTarget(null);
  }, [thread.threadId]);

  const toggleHtmlForMessage = (messageId: string) => {
    setHtmlEnabledIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };

  const toggleRemoteImagesForMessage = (messageId: string) => {
    setRemoteImagesIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };

  const lastMessage = messages[messages.length - 1];
  const lastInbound = [...messages].reverse().find((m) => m.direction === 'inbound') ?? lastMessage;
  const recipientHint = lastInbound?.fromAddr || lastMessage?.toAddrs[0] || '';

  const handleConfirmSend = async () => {
    const bridge = desktop();
    const body = replyText.trim();
    if (!bridge || !body || sending) return;
    setSending(true);
    setReplyError(null);
    setReplySent(false);
    try {
      await bridge.sendReply({
        threadId: thread.threadId,
        bodyText: body,
        ...(lastMessage?.messageId ? { inReplyTo: lastMessage.messageId } : {}),
      });
      setReplyText('');
      setConfirming(false);
      setReplySent(true);
      onReplyOpenChange(false);
      dispatchTriageChanged();
      await onReplySent?.();
    } catch (err) {
      setReplyError(
        err instanceof Error
          ? err.message
          : 'Could not send reply. Configure a mail provider in Local Companion settings.',
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {replySent && !replyError && (
        <div className="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-foreground">
          Email reply sent.
        </div>
      )}

      {replyOpen && (
        <div className="rounded-lg border border-border bg-muted/25 p-3">
          <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate">
              Reply to <strong className="font-medium text-foreground">{recipientHint || 'thread'}</strong>
              {' · '}
              <span>Re: {thread.subject || '(No subject)'}</span>
            </span>
          </div>

          {replyError && (
            <div className="mb-2 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>{replyError}</span>
            </div>
          )}

          <Textarea
            value={replyText}
            onChange={(e) => {
              setReplyText(e.target.value);
              if (confirming) setConfirming(false);
            }}
            rows={4}
            placeholder="Write a plain-text reply…"
            aria-label="Reply body"
            disabled={sending || !desktop()}
          />

          {confirming ? (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                This will send an actual email via your connected mail account.
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={sending}
                  onClick={() => setConfirming(false)}
                >
                  Back to edit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={sending || !replyText.trim()}
                  onClick={() => void handleConfirmSend()}
                >
                  <Send className="size-3.5" />
                  {sending ? 'Sending…' : 'Send email reply'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-2 flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={sending}
                onClick={() => onReplyOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={sending || !replyText.trim() || !desktop()}
                onClick={() => setConfirming(true)}
              >
                <Send className="size-3.5" />
                Review &amp; send
              </Button>
            </div>
          )}
        </div>
      )}

      {messages.length === 0 && !loading && (
        <Empty>No messages cached for this thread yet.</Empty>
      )}

      {messages.map((msg) => {
        const fromResolved = resolveAddressDisplay(db, msg.fromAddr, ownEmails);
        const toResolved = splitAddressHeaderEntries(msg.toAddrs).map((a) =>
          resolveAddressDisplay(db, a, ownEmails),
        );
        const ccResolved = splitAddressHeaderEntries(msg.ccAddrs).map((a) =>
          resolveAddressDisplay(db, a, ownEmails),
        );
        const hasHtml = Boolean(msg.bodyHtml && msg.bodyHtml.trim().length > 0);
        const htmlEnabled = hasHtml && htmlEnabledIds.has(msg.messageId);
        const allowRemoteImages = remoteImagesIds.has(msg.messageId);

        return (
          <div key={msg.messageId} className="rounded-lg border border-border bg-card p-3.5 text-sm">
            {/* Message metadata headers: From / To / Cc on separate readable lines */}
            <div className="space-y-1 border-b border-border/60 pb-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="w-8 shrink-0 text-xs font-medium text-muted-foreground">From</span>
                <div className="min-w-0 flex-1 text-xs">
                  <AddressChip addr={fromResolved} emphasize />
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <Pill
                    label={msg.direction === 'outbound' ? 'Outbound' : 'Inbound'}
                    color={msg.direction === 'outbound' ? STATUS_TONE.info : STATUS_TONE.open}
                  />
                  {hasHtml && (
                    <Button
                      type="button"
                      size="sm"
                      variant={htmlEnabled ? 'secondary' : 'ghost'}
                      className="h-6 gap-1 px-2 text-[11px]"
                      onClick={() => toggleHtmlForMessage(msg.messageId)}
                    >
                      {htmlEnabled ? (
                        <>
                          <FileText className="size-3" />
                          Plain text
                        </>
                      ) : (
                        <>
                          <Code2 className="size-3" />
                          HTML
                        </>
                      )}
                    </Button>
                  )}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {fmtDate(msg.date)}
                    {msg.date.includes('T') && !Number.isNaN(Date.parse(msg.date))
                      ? ` ${timeLabel(msg.date)}`
                      : ''}
                  </span>
                </div>
              </div>

              {toResolved.length > 0 && (
                <div className="flex items-baseline gap-2 text-xs">
                  <span className="w-8 shrink-0 font-medium text-muted-foreground">To</span>
                  <div className="min-w-0 flex-1 break-words">
                    {toResolved.map((addr, idx) => (
                      <Fragment key={`${addr.email || addr.displayName}-${idx}`}>
                        {idx > 0 && <span className="text-muted-foreground">, </span>}
                        <AddressChip addr={addr} />
                      </Fragment>
                    ))}
                  </div>
                </div>
              )}

              {ccResolved.length > 0 && (
                <div className="flex items-baseline gap-2 text-xs">
                  <span className="w-8 shrink-0 font-medium text-muted-foreground">Cc</span>
                  <div className="min-w-0 flex-1 break-words">
                    {ccResolved.map((addr, idx) => (
                      <Fragment key={`${addr.email || addr.displayName}-${idx}`}>
                        {idx > 0 && <span className="text-muted-foreground">, </span>}
                        <AddressChip addr={addr} />
                      </Fragment>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Body: Plain text by default, opt-in sandboxed HTML iframe */}
            {htmlEnabled && msg.bodyHtml ? (
              <div className="mt-2.5 flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
                  <span>
                    {allowRemoteImages
                      ? 'Showing formatted HTML · Remote images allowed'
                      : 'Showing formatted HTML · Remote images blocked'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 gap-1 px-2 text-[11px]"
                      onClick={() => toggleRemoteImagesForMessage(msg.messageId)}
                    >
                      <ImageIcon className="size-3" />
                      {allowRemoteImages ? 'Block remote images' : 'Load remote images'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => toggleHtmlForMessage(msg.messageId)}
                    >
                      Plain text
                    </Button>
                  </div>
                </div>
                <iframe
                  title="Formatted email"
                  sandbox="allow-popups allow-popups-to-escape-sandbox"
                  referrerPolicy="no-referrer"
                  srcDoc={buildSafeEmailHtmlDoc(msg.bodyHtml, { allowRemoteImages })}
                  className="h-[440px] w-full resize-y rounded border border-border bg-white"
                />
              </div>
            ) : (
              <div className="mt-2.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                {msg.bodyText || msg.snippet}
              </div>
            )}

            {msg.attachments.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-2">
                {msg.attachments.map((att, idx) => {
                  const canPull = isPdfOrImageAttachment(att) && Boolean(desktop());
                  return (
                    <Badge
                      key={`${att.name}-${idx}`}
                      variant="secondary"
                      className="gap-1.5 py-0.5 font-normal"
                    >
                      <Paperclip className="size-3 shrink-0" />
                      <span>{att.name}</span>
                      {att.size ? (
                        <span className="text-muted-foreground">({formatAttachmentSize(att.size)})</span>
                      ) : null}
                      {canPull && (
                        <button
                          type="button"
                          onClick={() =>
                            setAttachTarget({
                              message: msg,
                              attachment: att,
                              attachmentIndex: idx,
                            })
                          }
                          className="ml-0.5 inline-flex items-center gap-0.5 rounded bg-background/80 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-background hover:underline"
                        >
                          <Upload className="size-2.5" />
                          Attach…
                        </button>
                      )}
                    </Badge>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {attachTarget && (
        <AttachMailFileDialog
          message={attachTarget.message}
          attachment={attachTarget.attachment}
          attachmentIndex={attachTarget.attachmentIndex}
          thread={thread}
          threadLinks={links}
          onClose={() => setAttachTarget(null)}
          onAttached={(summary) => onAttachmentSaved?.(summary)}
        />
      )}
    </div>
  );
}

// Chronological local email messages viewer and human-confirmed reply box.
import { useEffect, useState } from 'react';
import { AlertCircle, Paperclip, Send } from 'lucide-react';
import { Empty } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { desktop, type LocalMailMessage, type LocalMailThread } from '../../desktop';
import { fmtDate, timeLabel } from '../../model';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { dispatchTriageChanged } from './triage-helpers';

function fmtBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ThreadMessagesViewProps {
  thread: LocalMailThread;
  messages: LocalMailMessage[];
  loading?: boolean;
  replyOpen: boolean;
  onReplyOpenChange: (open: boolean) => void;
  onReplySent?: () => Promise<void> | void;
}

export function ThreadMessagesView({
  thread,
  messages,
  loading = false,
  replyOpen,
  onReplyOpenChange,
  onReplySent,
}: ThreadMessagesViewProps) {
  const [replyText, setReplyText] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replySent, setReplySent] = useState(false);

  useEffect(() => {
    setReplyText('');
    setConfirming(false);
    setReplyError(null);
    setReplySent(false);
  }, [thread.threadId]);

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

      {messages.map((msg) => (
        <div key={msg.messageId} className="rounded-lg border border-border bg-card p-3.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground break-all">{msg.fromAddr}</span>
            <Pill
              label={msg.direction === 'outbound' ? 'Outbound' : 'Inbound'}
              color={msg.direction === 'outbound' ? STATUS_TONE.info : STATUS_TONE.open}
            />
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {fmtDate(msg.date)}
              {msg.date.includes('T') && !Number.isNaN(Date.parse(msg.date))
                ? ` ${timeLabel(msg.date)}`
                : ''}
            </span>
          </div>

          {msg.toAddrs.length > 0 && (
            <div className="mt-1 text-xs text-muted-foreground break-all">
              To: {msg.toAddrs.join(', ')}
              {msg.ccAddrs.length > 0 ? ` · Cc: ${msg.ccAddrs.join(', ')}` : ''}
            </div>
          )}

          <div className="mt-2.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
            {msg.bodyText || msg.snippet}
          </div>

          {msg.attachments.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-2">
              {msg.attachments.map((att, idx) => (
                <Badge key={`${att.name}-${idx}`} variant="secondary" className="gap-1 font-normal">
                  <Paperclip className="size-3" />
                  <span>{att.name}</span>
                  {att.size ? (
                    <span className="text-muted-foreground">({fmtBytes(att.size)})</span>
                  ) : null}
                </Badge>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

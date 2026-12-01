// Desktop-only contextual Mail slide-over drawer for a Project or Job.
import { useCallback, useEffect, useState } from 'react';
import { Mail, Paperclip, RefreshCw, Send } from 'lucide-react';
import { Empty } from '../../components/Detail';
import { Pill } from '../../components/Status';
import { STATUS_TONE } from '../../colors';
import { desktop, type LocalMailMessage, type LocalMailThread } from '../../desktop';
import { fmtDate, plural, timeLabel } from '../../model';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';

export interface MailDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  jobId?: string;
  title: string;
}

function fmtBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MailDrawer({ open, onOpenChange, projectId, jobId, title }: MailDrawerProps) {
  const [threads, setThreads] = useState<LocalMailThread[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<LocalMailMessage[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replySent, setReplySent] = useState(false);

  const loadThreads = useCallback(async () => {
    const bridge = desktop();
    if (!bridge) return;
    setLoadingThreads(true);
    setLoadError(null);
    try {
      const list = await bridge.listThreads({
        ...(projectId ? { linkedProjectId: projectId } : {}),
        ...(jobId ? { linkedJobId: jobId } : {}),
        limit: 100,
      });
      setThreads(list);
      setSelectedId((prev) => {
        if (prev && list.some((t) => t.threadId === prev)) return prev;
        return list[0]?.threadId ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load mail threads.');
    } finally {
      setLoadingThreads(false);
    }
  }, [projectId, jobId]);

  const loadMessages = useCallback(async (threadId: string) => {
    const bridge = desktop();
    if (!bridge) return;
    setLoadingMessages(true);
    setLoadError(null);
    try {
      const list = await bridge.getThreadMessages(threadId);
      setMessages(list);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load messages.');
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setReplyError(null);
    setReplySent(false);
    void loadThreads();
  }, [open, loadThreads]);

  useEffect(() => {
    if (!open || !selectedId) {
      setMessages([]);
      return;
    }
    setReplyError(null);
    setReplySent(false);
    void loadMessages(selectedId);
  }, [open, selectedId, loadMessages]);

  const selectedThread = threads.find((t) => t.threadId === selectedId) ?? null;
  const lastMessage = messages[messages.length - 1];

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const bridge = desktop();
    const body = replyText.trim();
    if (!bridge || !selectedThread || !body || sending) return;
    setSending(true);
    setReplyError(null);
    setReplySent(false);
    try {
      await bridge.sendReply({
        threadId: selectedThread.threadId,
        bodyText: body,
        ...(lastMessage?.messageId ? { inReplyTo: lastMessage.messageId } : {}),
      });
      setReplyText('');
      setReplySent(true);
      await loadMessages(selectedThread.threadId);
      await loadThreads();
    } catch (err) {
      setReplyError(
        err instanceof Error
          ? err.message
          : 'Could not send reply. Configure a mail provider in Desktop settings.',
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-2xl">
        <SheetHeader className="border-b pr-12">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <SheetTitle className="flex items-center gap-2 truncate">
                <Mail className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">Mail · {title}</span>
              </SheetTitle>
              <SheetDescription>
                {plural(threads.length, 'linked thread')} in local mail cache
              </SheetDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingThreads || loadingMessages}
              onClick={() => {
                void loadThreads();
                if (selectedId) void loadMessages(selectedId);
              }}
            >
              <RefreshCw className={loadingThreads || loadingMessages ? 'size-3.5 animate-spin' : 'size-3.5'} />
              Refresh
            </Button>
          </div>
        </SheetHeader>

        {loadError && (
          <div className="mx-4 mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {loadError}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <div className="max-h-56 shrink-0 overflow-y-auto border-b sm:max-h-none sm:w-64 sm:border-r sm:border-b-0">
            {threads.length === 0 && !loadingThreads && (
              <Empty>No email threads linked here yet.</Empty>
            )}
            {threads.map((thread) => {
              const active = thread.threadId === selectedId;
              return (
                <button
                  key={thread.threadId}
                  type="button"
                  onClick={() => setSelectedId(thread.threadId)}
                  className={
                    'flex w-full flex-col gap-1 border-b px-4 py-3 text-left transition-colors ' +
                    (active ? 'bg-muted text-foreground' : 'hover:bg-muted/50 text-foreground')
                  }
                >
                  <span className="line-clamp-2 text-sm font-medium leading-snug">
                    {thread.subject || '(No subject)'}
                  </span>
                  <span className="text-xs text-muted-foreground">{fmtDate(thread.lastDate)}</span>
                </button>
              );
            })}
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            {!selectedThread ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <Empty>Select a thread to read messages.</Empty>
              </div>
            ) : (
              <>
                <div className="border-b bg-muted/30 px-4 py-3">
                  <div className="text-sm font-semibold text-foreground">
                    {selectedThread.subject || '(No subject)'}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {plural(messages.length, 'message')} · Last activity {fmtDate(selectedThread.lastDate)}
                  </div>
                </div>

                <div className="flex-1 space-y-3 overflow-y-auto p-4">
                  {messages.length === 0 && !loadingMessages && (
                    <Empty>No messages cached for this thread yet.</Empty>
                  )}
                  {messages.map((msg) => (
                    <div
                      key={msg.messageId}
                      className="rounded-lg border bg-card p-3 text-sm"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground break-all">{msg.fromAddr}</span>
                        <Pill
                          label={msg.direction === 'outbound' ? 'Outbound' : 'Inbound'}
                          color={msg.direction === 'outbound' ? STATUS_TONE.info : STATUS_TONE.open}
                        />
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                          {fmtDate(msg.date)}
                          {msg.date.includes('T') && !Number.isNaN(Date.parse(msg.date)) ? ` ${timeLabel(msg.date)}` : ''}
                        </span>
                      </div>

                      {msg.toAddrs.length > 0 && (
                        <div className="mt-1 text-xs text-muted-foreground break-all">
                          To: {msg.toAddrs.join(', ')}
                          {msg.ccAddrs.length > 0 ? ` · Cc: ${msg.ccAddrs.join(', ')}` : ''}
                        </div>
                      )}

                      <div className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground">
                        {msg.bodyText || msg.snippet}
                      </div>

                      {msg.attachments.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-2">
                          {msg.attachments.map((att, idx) => (
                            <Badge
                              key={`${att.name}-${idx}`}
                              variant="secondary"
                              className="gap-1 font-normal"
                            >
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

                <form onSubmit={handleSendReply} className="border-t bg-muted/20 p-4">
                  {replyError && (
                    <div className="mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {replyError}
                    </div>
                  )}
                  {replySent && !replyError && (
                    <div className="mb-2 rounded-md border bg-muted px-3 py-2 text-xs text-foreground">
                      Reply sent.
                    </div>
                  )}
                  <Textarea
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    rows={3}
                    placeholder="Write a reply…"
                    aria-label="Reply body"
                    disabled={sending || !desktop()}
                  />
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {lastMessage?.fromAddr ? `Replying in thread (${lastMessage.fromAddr})` : 'Replying in thread'}
                    </span>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={sending || !replyText.trim() || !desktop()}
                    >
                      <Send className="size-3.5" />
                      {sending ? 'Sending…' : 'Send reply'}
                    </Button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

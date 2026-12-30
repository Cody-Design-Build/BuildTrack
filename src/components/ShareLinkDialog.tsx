// Modal for creating, copying, viewing, and revoking revocable Live Share Links for a
// Sent Packet, Invoice, or Proposal/Change Order.
import { useCallback, useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, ExternalLink, Link2, Loader2, ShieldAlert, Trash2 } from 'lucide-react';
import { Modal } from './Layout';
import { Field } from './Forms';
import { fmtDate } from '../model';
import {
  createShareLink,
  isShareCloudAvailable,
  listShareLinks,
  revokeShareLink,
} from '../share/client';
import type { ShareLinkRow, SharePayload, ShareTargetKind } from '../share/types';

export interface ShareLinkDialogProps {
  targetKind: ShareTargetKind;
  targetId: string;
  jobId: string;
  title: string;
  recipientName?: string;
  recipientEmail?: string;
  defaultAllowSign?: boolean;
  buildPayload: () => Promise<SharePayload> | SharePayload;
  draft?: { blocked: string; markSent: () => void };
  onClose: () => void;
}

type ExpiryOption = '30' | '7' | '90' | 'never';

function linkState(row: ShareLinkRow): { label: string; tone: 'active' | 'signed' | 'muted' } {
  if (row.revoked_at) return { label: 'Revoked', tone: 'muted' };
  if (row.signed_at) {
    const who = row.signed_by ? `by ${row.signed_by} ` : '';
    return { label: `Signed ${who}on ${fmtDate(row.signed_at.slice(0, 10))}`, tone: 'signed' };
  }
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return { label: 'Expired', tone: 'muted' };
  }
  return { label: 'Active', tone: 'active' };
}

export function ShareLinkDialog({
  targetKind,
  targetId,
  jobId,
  title,
  recipientName = '',
  recipientEmail = '',
  defaultAllowSign = false,
  buildPayload,
  draft,
  onClose,
}: ShareLinkDialogProps) {
  const connected = isShareCloudAvailable();
  const [links, setLinks] = useState<ShareLinkRow[]>([]);
  const [loading, setLoading] = useState(connected);
  const [error, setError] = useState('');

  const [name, setName] = useState(recipientName);
  const [expiry, setExpiry] = useState<ExpiryOption>('30');
  const [allowSign, setAllowSign] = useState(targetKind !== 'invoice' && defaultAllowSign);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    if (!connected) return;
    setLoading(true);
    setError('');
    try {
      const rows = await listShareLinks(targetKind, targetId);
      setLinks(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load existing share links.');
    } finally {
      setLoading(false);
    }
  }, [connected, targetKind, targetId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connected || creating || draft?.blocked) return;
    setCreating(true);
    setError('');
    setCopied(false);
    try {
      const payload = await buildPayload();
      const expiresInDays = expiry === 'never' ? null : Number(expiry);
      const result = await createShareLink({
        targetKind,
        targetId,
        jobId,
        title,
        recipientName: name,
        recipientEmail,
        allowSign: targetKind !== 'invoice' && allowSign,
        expiresInDays,
        payload,
      });
      draft?.markSent();
      setCreatedUrl(result.url);
      setLinks((prev) => [result.row, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create share link.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!createdUrl) return;
    try {
      await navigator.clipboard.writeText(createdUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('Could not copy to clipboard — please select and copy the link manually.');
    }
  };

  const handleRevoke = async (row: ShareLinkRow) => {
    if (revokingId) return;
    setRevokingId(row.id);
    setError('');
    try {
      await revokeShareLink(row.id);
      const nowIso = new Date().toISOString();
      setLinks((prev) => prev.map((x) => (x.id === row.id ? { ...x, revoked_at: nowIso } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke share link.');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <Modal title={`Share link · ${title}`} onClose={onClose}>
      {!connected ? (
        <div className="space-y-3 text-sm">
          <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5">
            <ShieldAlert size={18} className="mt-0.5 shrink-0 text-[var(--warning)]" />
            <div className="space-y-1">
              <p className="font-medium text-foreground">Live Share Links require the connected database</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                You are viewing BuildTrack in browser-only local or demo mode. When connected to your company&apos;s
                Supabase database, you can generate revocable customer links (<code className="rounded bg-muted px-1">/share/…</code>)
                that show live invoice payments and let customers approve &amp; sign proposals right in their browser.
              </p>
            </div>
          </div>
          <div className="row-end">
            <button type="button" className="btn" onClick={onClose}>Close</button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 text-sm">
          {createdUrl && (
            <div className="space-y-2 rounded-lg border border-[var(--success)] bg-[color-mix(in_oklab,var(--success)_10%,var(--background))] p-3.5">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <CheckCircle2 size={15} className="text-[var(--success)]" />
                <span>Share link created</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Copy and send this URL now. For security, only its cryptographic hash is stored in the database, so the
                full link is shown only once.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={createdUrl}
                  aria-label="Generated share URL"
                  onFocus={(e) => e.currentTarget.select()}
                  className="b-input min-w-0 flex-1 font-mono text-xs"
                />
                <button type="button" className="btn primary" onClick={() => void handleCopy()}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? 'Copied' : 'Copy link'}
                </button>
                <a
                  href={createdUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn"
                  title="Open share link in a new tab"
                >
                  <ExternalLink size={14} /> Open
                </a>
              </div>
            </div>
          )}

          <form onSubmit={(e) => void handleCreate(e)} className="space-y-3 rounded-lg border border-border bg-muted/30 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Link2 size={13} /> Create new share link
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Recipient name">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Customer name"
                />
              </Field>
              <Field label="Link expiration">
                <select value={expiry} onChange={(e) => setExpiry(e.target.value as ExpiryOption)}>
                  <option value="30">Expires in 30 days</option>
                  <option value="7">Expires in 7 days</option>
                  <option value="90">Expires in 90 days</option>
                  <option value="never">Never expires</option>
                </select>
              </Field>
            </div>

            {targetKind !== 'invoice' && (
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={allowSign}
                  onChange={(e) => setAllowSign(e.target.checked)}
                />
                <span>Allow customer to approve &amp; sign in browser</span>
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-xs text-muted-foreground">
                {draft ? draft.blocked || 'Creating a link marks this draft Sent and locks it. Copy the link and send it to your customer.'
                  : targetKind === 'invoice'
                  ? 'Shows live payments & balance due without requiring sign-in.'
                  : 'Customer can view without an account; signing marks the proposal/CO Approved.'}
              </span>
              <button type="submit" className="btn primary shrink-0" disabled={creating || !!draft?.blocked}>
                {creating ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                {creating ? 'Creating…' : draft ? 'Create link & mark Sent' : 'Create share link'}
              </button>
            </div>
          </form>

          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Existing links ({links.length})
              </h3>
            </div>
            {loading ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 size={13} className="animate-spin" /> Loading links…
              </p>
            ) : links.length === 0 ? (
              <p className="text-xs text-muted-foreground">No share links created for this document yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {links.map((row) => {
                  const st = linkState(row);
                  const isActive = st.tone === 'active';
                  return (
                    <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">
                            {row.recipient_name || 'Anyone with the link'}
                          </span>
                          <span
                            className={
                              st.tone === 'signed'
                                ? 'rounded-full bg-[color-mix(in_oklab,var(--success)_16%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--success)]'
                                : st.tone === 'active'
                                  ? 'rounded-full bg-[color-mix(in_oklab,var(--info)_16%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--info)]'
                                  : 'rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground'
                            }
                          >
                            {st.label}
                          </span>
                          {row.allow_sign && !row.signed_at && (
                            <span className="text-[11px] text-muted-foreground">Signing enabled</span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Created {fmtDate(row.created_at.slice(0, 10))}
                          {row.expires_at ? ` · Expires ${fmtDate(row.expires_at.slice(0, 10))}` : ' · No expiry'}
                        </div>
                      </div>
                      {isActive && (
                        <button
                          type="button"
                          className="btn btn-sm danger"
                          disabled={revokingId === row.id}
                          onClick={() => void handleRevoke(row)}
                        >
                          {revokingId === row.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                          Revoke
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="row-end">
            <button type="button" className="btn" onClick={onClose}>Done</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

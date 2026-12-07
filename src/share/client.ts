// Browser client for Live Share Links:
//   - Authenticated helpers (team members managing links via Supabase RLS)
//   - Public helpers (customers viewing and signing via /api/share)
import { cloud, currentCompany } from '../cloud';
import type {
  PublicShareView,
  ShareLinkRow,
  SharePayload,
  ShareSignReply,
  ShareSignature,
  ShareTargetKind,
} from './types';

export class ShareApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ShareApiError';
    this.status = status;
    this.code = code;
  }
}

/** Generates a 256-bit cryptographically random share token (64 lowercase hex chars). */
export function generateShareToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Computes the SHA-256 lowercase hex digest of a share token using Web Crypto. */
export async function hashShareToken(token: string): Promise<string> {
  const encoded = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** True when BuildTrack is connected to Supabase with an active company. */
export function isShareCloudAvailable(): boolean {
  return Boolean(cloud && currentCompany());
}

const LIST_COLUMNS =
  'id, company_id, target_kind, target_id, job_id, title, recipient_name, recipient_email, allow_sign, signed_at, signed_by, expires_at, revoked_at, created_by, created_at, updated_at';

function requireCloud() {
  const companyId = currentCompany();
  if (!cloud || !companyId) {
    throw new Error('Live share links require a connected BuildTrack Supabase database.');
  }
  return { sb: cloud, companyId };
}

/** Lists existing share links for one target (package, invoice, or budget), newest first. */
export async function listShareLinks(targetKind: ShareTargetKind, targetId: string): Promise<ShareLinkRow[]> {
  const { sb, companyId } = requireCloud();
  const { data, error } = await sb
    .from('share_links')
    .select(LIST_COLUMNS)
    .eq('company_id', companyId)
    .eq('target_kind', targetKind)
    .eq('target_id', targetId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as ShareLinkRow[];
}

export interface CreateShareLinkInput {
  targetKind: ShareTargetKind;
  targetId: string;
  jobId: string;
  title: string;
  recipientName?: string;
  recipientEmail?: string;
  allowSign: boolean;
  expiresInDays?: number | null;
  payload: SharePayload;
}

/**
 * Creates a new share link. Only the SHA-256 hash of the token is saved in Postgres;
 * the raw `token` and full `url` are returned once so the user can copy them immediately.
 */
export async function createShareLink(
  input: CreateShareLinkInput,
): Promise<{ row: ShareLinkRow; token: string; url: string }> {
  const { sb, companyId } = requireCloud();
  const token = generateShareToken();
  const tokenHash = await hashShareToken(token);
  const expiresAt =
    input.expiresInDays && input.expiresInDays > 0
      ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const { data, error } = await sb
    .from('share_links')
    .insert({
      company_id: companyId,
      token_hash: tokenHash,
      target_kind: input.targetKind,
      target_id: input.targetId,
      job_id: input.jobId,
      title: input.title,
      recipient_name: (input.recipientName ?? '').trim(),
      recipient_email: (input.recipientEmail ?? '').trim(),
      allow_sign: input.allowSign,
      payload: input.payload,
      expires_at: expiresAt,
    })
    .select(LIST_COLUMNS)
    .single();

  if (error || !data) throw new Error(error?.message ?? 'Could not create share link.');
  const url = `${window.location.origin}/share/${token}`;
  return { row: data as ShareLinkRow, token, url };
}

/** Revokes an active share link so the public URL immediately stops working. */
export async function revokeShareLink(id: string): Promise<void> {
  const { sb, companyId } = requireCloud();
  const now = new Date().toISOString();
  const { error } = await sb
    .from('share_links')
    .update({ revoked_at: now, updated_at: now })
    .eq('id', id)
    .eq('company_id', companyId);
  if (error) throw new Error(error.message);
}

/** Fetches a public share link view from /api/share?token=... (no auth required). */
export async function fetchPublicShare(token: string): Promise<PublicShareView> {
  const res = await fetch(`/api/share?token=${encodeURIComponent(token)}`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ShareApiError(
      res.status,
      String(body?.error ?? 'request_failed'),
      String(body?.error_description ?? 'This share link could not be loaded.'),
    );
  }
  return body as PublicShareView;
}

/** Submits a customer signature to POST /api/share (no auth required). */
export async function submitPublicSignature(
  token: string,
  signerName: string,
  signature: ShareSignature,
): Promise<ShareSignReply> {
  const res = await fetch('/api/share', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ token, signerName, signature }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ShareApiError(
      res.status,
      String(body?.error ?? 'request_failed'),
      String(body?.error_description ?? 'Could not submit signature.'),
    );
  }
  return body as ShareSignReply;
}

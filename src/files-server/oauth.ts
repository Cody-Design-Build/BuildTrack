// Dropbox's OAuth code flow, as a server that keeps the app secret
// (https://docs.dropboxapi.com/dropbox-api/docs/oauth, .../get-started/authorization):
// send the person to Dropbox with a signed `state`, exchange the code Dropbox sends back for a
// refresh token, refresh short-lived access tokens with it, and revoke it on disconnect.
import { DropboxError, NOT_CONNECTED, type DropboxApp } from './dropbox';
import { readState, signState, type Keyring, type StatePayload } from './crypto';

const AUTHORIZE = 'https://www.dropbox.com/oauth2/authorize';
const TOKEN = 'https://api.dropboxapi.com/oauth2/token';
const REVOKE = 'https://api.dropboxapi.com/2/auth/token/revoke';

/** A state works for 10 minutes: long enough to sign in to Dropbox, short enough that a leaked one soon stops. */
export const STATE_LIFETIME = 10 * 60_000;

/** Where Dropbox sends the person back: registered in the Dropbox app for each address BuildTrack runs on. */
export const redirectFor = (origin: string) => `${origin}/api/dropbox/callback`;

/** The address that starts connecting, with a state bound to this company, person, redirect and the connection as it is now. */
export function authorizeUrl(app: Pick<DropboxApp, 'key'>, ring: Keyring, bound: Omit<StatePayload, 'n' | 'e'>, now: number): string {
  const q = new URLSearchParams({
    client_id: app.key,
    response_type: 'code',
    token_access_type: 'offline', // a refresh token, so the connection outlives the 4-hour access token
    redirect_uri: bound.r,
    state: signState(ring, { ...bound, e: now + STATE_LIFETIME }),
  });
  return `${AUTHORIZE}?${q}`;
}

/**
 * Why a state can't finish connecting, or '' when it can. A state is good once: it holds the
 * connection row's `updated_at` from when connecting started, and connecting changes it.
 */
export function whyNotState(ring: Keyring, state: string, want: Omit<StatePayload, 'n' | 'e'>, now: number): string {
  const p = readState(ring, state);
  if (!p) return 'This Dropbox sign-in didn\'t come from BuildTrack. Start again from Settings → Files.';
  if (p.e < now) return 'The Dropbox sign-in took more than 10 minutes. Start again from Settings → Files.';
  if (p.c !== want.c || p.u !== want.u) return 'This Dropbox sign-in was started by someone else, or for another company. Start again from Settings → Files.';
  if (p.r !== want.r) return 'This Dropbox sign-in was started on another address. Start again from Settings → Files.';
  if (p.v !== want.v) return 'This Dropbox sign-in was already used, or the connection changed since it started. Start again from Settings → Files.';
  return '';
}

interface TokenReply { access_token: string; expires_in: number; refresh_token?: string; account_id?: string }

async function token(app: DropboxApp, form: Record<string, string>, failed: (error: string) => DropboxError): Promise<TokenReply> {
  let res: Response;
  try {
    res = await app.fetch(TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...form, client_id: app.key, client_secret: app.secret }).toString(),
    });
  } catch {
    throw new DropboxError('unavailable', 'Dropbox can\'t be reached from BuildTrack right now. Try again in a minute.');
  }
  if (res.ok) return (await res.json()) as TokenReply;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status >= 500) throw new DropboxError('unavailable', `Dropbox isn't answering right now (${res.status}). Try again in a minute.`);
  throw failed(body.error ?? String(res.status));
}

/** The code Dropbox sent back, exchanged for tokens. Each code works once. */
export function exchange(app: DropboxApp, code: string, redirectUri: string) {
  return token(app, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, (error) =>
    new DropboxError('refused', error === 'invalid_grant'
      ? 'Dropbox didn\'t accept the sign-in (it may have been used already, or taken too long). Start again from Settings → Files.'
      : `Dropbox didn't accept the sign-in (${error}). Check the Dropbox app's key, secret and redirect addresses.`));
}

/** A fresh access token. Dropbox keeps the same refresh token (it does not rotate). */
export function refresh(app: DropboxApp, refreshToken: string) {
  return token(app, { grant_type: 'refresh_token', refresh_token: refreshToken }, (error) =>
    error === 'invalid_grant' ? new DropboxError('auth', NOT_CONNECTED) : new DropboxError('refused', `Dropbox refused to renew the connection (${error}).`));
}

/** Revokes the access token and, with it, the refresh token and every other access token from it. */
export async function revoke(app: DropboxApp, accessToken: string) {
  let res: Response;
  try {
    res = await app.fetch(REVOKE, { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } });
  } catch {
    throw new DropboxError('unavailable', 'Dropbox can\'t be reached from BuildTrack right now, so the connection wasn\'t removed. Try again in a minute.');
  }
  if (res.ok || res.status === 401) return; // 401: already revoked
  throw new DropboxError('unavailable', `Dropbox didn't revoke the connection (${res.status}), so it wasn't removed. Try again in a minute.`);
}

// Dropbox's OAuth code flow, as a server that keeps the app secret
// (https://docs.dropboxapi.com/dropbox-api/docs/oauth, .../get-started/authorization):
// send the person to Dropbox with a signed `state`, exchange the code Dropbox sends back for a
// refresh token, and refresh short-lived access tokens with it (revoking is ./dropbox.ts's revoke).
//
// No PKCE: Dropbox's guide offers the code_verifier as the public client's stand-in for the app
// secret, enabled by the "Allow public clients" switch, and never says a confidential client may
// send both. The signed state (./crypto.ts) is what ties Dropbox's redirect to the person.
import { busy, DropboxError, logDropbox, NOT_CONNECTED, readJson, retryAfter, UNREACHABLE, type DropboxApp } from './dropbox';
import { readState, signState, type Keyring, type StatePayload } from './crypto';

const AUTHORIZE = 'https://www.dropbox.com/oauth2/authorize';
const TOKEN = 'https://api.dropboxapi.com/oauth2/token';

/**
 * The scopes connecting asks for: the app's registered individual scopes (docs/self-hosting.md),
 * named so Dropbox grants exactly these. With none named, Dropbox grants every scope the app has,
 * and an app that also has a team scope ticked hands a team admin a token for the whole team,
 * which BuildTrack can't use (it acts as one person and reaches team folders through them).
 */
export const SCOPES = ['account_info.read', 'files.metadata.read', 'files.metadata.write', 'files.content.read', 'files.content.write', 'sharing.read'] as const;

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
    scope: SCOPES.join(' '),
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

/** Asks the token endpoint, waiting out one short 429. `failed` turns Dropbox's OAuth error code into BuildTrack's own words. */
async function token(app: DropboxApp, form: Record<string, string>, failed: (error: string) => DropboxError): Promise<TokenReply> {
  for (let waited = false; ; waited = true) {
    let res: Response;
    try {
      res = await app.fetch(TOKEN, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...form, client_id: app.key, client_secret: app.secret }).toString(),
      });
    } catch {
      throw new DropboxError('unavailable', UNREACHABLE);
    }
    if (res.ok) return readJson<TokenReply>(`oauth2/token (${form.grant_type})`, await res.text());
    if (res.status === 429) {
      const seconds = retryAfter(res);
      if (waited || seconds > 10) throw busy(seconds);
      await app.sleep(seconds * 1000);
      continue;
    }
    const text = await res.text();
    logDropbox(`oauth2/token (${form.grant_type})`, res.status, text);
    if (res.status >= 500) throw new DropboxError('unavailable', UNREACHABLE);
    let error = '';
    try {
      error = String((JSON.parse(text) as { error?: unknown }).error ?? '');
    } catch {
      // not JSON: no OAuth error code
    }
    throw failed(error);
  }
}

/** The code Dropbox sent back, exchanged for tokens. Each code works once. */
export function exchange(app: DropboxApp, code: string, redirectUri: string) {
  return token(app, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, (error) =>
    new DropboxError('refused', error === 'invalid_grant'
      ? 'Dropbox didn\'t accept the sign-in (it may have been used already, or taken too long). Start again from Settings → Files.'
      : 'Dropbox didn\'t accept the sign-in. Check the Dropbox app\'s key, secret and redirect addresses.'));
}

/** A fresh access token. Dropbox keeps the same refresh token (it does not rotate). */
export function refresh(app: DropboxApp, refreshToken: string) {
  return token(app, { grant_type: 'refresh_token', refresh_token: refreshToken }, (error) =>
    error === 'invalid_grant' ? new DropboxError('auth', NOT_CONNECTED)
      : error === 'invalid_client' ? new DropboxError('refused', 'Dropbox doesn\'t accept this BuildTrack\'s Dropbox app any more (its key or secret changed). Whoever runs BuildTrack checks DROPBOX_APP_KEY and DROPBOX_APP_SECRET.')
        : new DropboxError('refused', 'Dropbox refused to renew the connection. The details are in the server\'s log.'));
}

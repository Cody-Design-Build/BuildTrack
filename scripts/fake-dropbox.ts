// A stand-in for Dropbox, as a `fetch` the Files service (src/files-server/) is given in tests.
// It follows Dropbox's documented requests, answers and errors for the routes BuildTrack uses,
// so the real server code runs against it unchanged:
//
//   https://www.dropbox.com/oauth2/authorize      authorize(): the person allows the app; checks client_id, the exact
//                                                 redirect_uri, response_type=code and token_access_type=offline
//   https://api.dropboxapi.com/oauth2/token       authorization_code (a code works once, with the same redirect_uri)
//                                                 and refresh_token (no new refresh token: they don't rotate); the
//                                                 app's key and secret in the form or as Basic auth
//   /2/auth/token/revoke                          revokes the refresh token and every access token from it
//   /2/users/get_current_account                  the account, its root_info and team
//   /2/files/get_metadata, list_folder, list_folder/continue
//                                                 by path or `id:`; paths are relative to the root the request uses
//
// Errors are Dropbox's: 400 for a malformed call (as text), 401 `invalid_access_token` and
// `expired_access_token`, 409 with `error_summary` (`path/not_found/..`, `reset/..`), 422
// `invalid_root` carrying the account's root_info, and 429 `too_many_requests` with Retry-After.
//
// Namespaces as Dropbox documents them (https://docs.dropboxapi.com/dropbox-api/docs/team-files):
// a personal account and an older-model team member have one namespace (root = home). A team-space
// member's home is their member folder inside the team space: without the Dropbox-API-Path-Root
// header they see only that folder; with `{".tag":"root","root":<root ns>}` they see the team space,
// their member folder as one folder in it. Ids stay the same whichever root is used.
//
// It refuses (and records) any route that deletes, so a test notices one at once.
import { randomBytes } from 'node:crypto';

export interface FakeItem { tag: 'folder' | 'file'; id: string; path: string } // path from the account's root namespace, e.g. '/Jobs/2243 Lincoln'

export interface FakeAccount {
  account_id: string;
  name: string;
  email: string;
  team?: { id: string; name: string };
  rootNs: string;
  homeNs: string;
  /** Where the home namespace sits, seen from the root: '' when root = home, '/Dana Cole' in a team space. */
  homePath: string;
  items: FakeItem[];
}

export interface FakeCall { url: string; route: string; headers: Record<string, string>; body: string }

const API = 'https://api.dropboxapi.com';
const AUTHORIZE = 'https://www.dropbox.com/oauth2/authorize';
const HOUR4 = 14_400;

const text = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** A 409 route error, shaped as Dropbox sends it (the summary ends in dots, which clients must not match exactly). */
const routeError = (summary: string, error: unknown) => json(409, { error_summary: `${summary}/..`, error });
const notFound = () => routeError('path/not_found', { '.tag': 'path', path: { '.tag': 'not_found' } });

const token = (prefix: string) => `${prefix}.${randomBytes(24).toString('base64url')}`;

export class FakeDropbox {
  readonly key = 'fake-app-key';
  readonly secret = 'fake-app-secret';
  redirectUris = ['https://app.buildtrack.run/api/dropbox/callback', 'http://localhost:5173/api/dropbox/callback'];
  accounts = new Map<string, FakeAccount>();
  calls: FakeCall[] = [];
  /** Routes that delete, if anything asked for one (it never should). */
  deleteCalls: string[] = [];
  /** Entries per list_folder page (Dropbox's `limit` is approximate); small, so paging is exercised. */
  pageSize = 2;
  /** Seconds the next calls are told to wait (429 with Retry-After), one call each. */
  rateLimits: number[] = [];
  now = () => Date.now();
  /** Answers instead of Dropbox while it returns a Response: a failure a test stages (a 5xx, a plain-text 400, a token-endpoint error). */
  intercept?: (call: FakeCall) => Response | undefined;

  private codes = new Map<string, { account: string; redirectUri: string; used: boolean }>();
  private refreshTokens = new Map<string, { account: string; revoked: boolean }>();
  private accessTokens = new Map<string, { refresh: string; expiresAt: number }>();
  private cursors = new Map<string, { account: string; root: string | null; parent: string; offset: number }>();

  add(account: FakeAccount) {
    this.accounts.set(account.account_id, account);
    return account;
  }

  /** The person signs in to Dropbox and allows the app: the address Dropbox sends them back to, or Dropbox's own error page. */
  authorize(url: string, accountId: string): { redirect: string } | { error: string } {
    const u = new URL(url);
    if (`${u.origin}${u.pathname}` !== AUTHORIZE) return { error: `not Dropbox's authorize address: ${u.origin}${u.pathname}` };
    const q = u.searchParams;
    if (q.get('client_id') !== this.key) return { error: 'invalid client_id' };
    if (q.get('response_type') !== 'code') return { error: 'response_type must be code' };
    const redirectUri = q.get('redirect_uri') ?? '';
    if (!this.redirectUris.includes(redirectUri)) return { error: `Invalid redirect_uri. It must exactly match one of the redirect URIs you've pre-configured for your app (including the path): ${redirectUri}` };
    if ((q.get('state') ?? '').length > 2000) return { error: 'state is longer than 2000 bytes' };
    const code = token('code');
    this.codes.set(code, { account: accountId, redirectUri: `${redirectUri}|${q.get('token_access_type') ?? 'online'}`, used: false });
    const back = new URL(redirectUri);
    back.searchParams.set('code', code);
    if (q.get('state')) back.searchParams.set('state', q.get('state')!);
    return { redirect: back.toString() };
  }

  /** The person clicks Cancel on Dropbox's page instead. */
  deny(url: string): string {
    const q = new URL(url).searchParams;
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('error', 'access_denied');
    back.searchParams.set('error_description', 'The user chose not to give your app access to their Dropbox account.');
    if (q.get('state')) back.searchParams.set('state', q.get('state')!);
    return back.toString();
  }

  /** Every access token expires now (refresh tokens keep working). */
  expireAccessTokens() {
    for (const t of this.accessTokens.values()) t.expiresAt = 0;
  }
  /** The person unlinks the app in Dropbox's settings: every token for the account stops working. */
  unlink(accountId: string) {
    for (const r of this.refreshTokens.values()) if (r.account === accountId) r.revoked = true;
  }
  /** Whether the app still has a live refresh token for this account (Dropbox's "connected apps" list). */
  linked(accountId: string) {
    return [...this.refreshTokens.values()].some((r) => r.account === accountId && !r.revoked);
  }
  /** How many grants (refresh tokens) are still live, for one account or all: Dropbox's "connected apps", counted. */
  liveGrants(accountId?: string) {
    return [...this.refreshTokens.values()].filter((r) => !r.revoked && (!accountId || r.account === accountId)).length;
  }
  /** Access tokens Dropbox has handed out, to check none ever reaches a reply. */
  issued() {
    return [...this.refreshTokens.keys(), ...this.accessTokens.keys()];
  }

  /** The `fetch` to give the server. */
  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const body = init.body == null ? '' : String(init.body);
    const route = url.startsWith(`${API}/2/`) ? url.slice(`${API}/2/`.length) : url.replace(API, '');
    const call = { url, route, headers, body };
    this.calls.push(call);
    const staged = this.intercept?.(call);
    if (staged) return staged;
    if (/delete/.test(route)) {
      this.deleteCalls.push(route);
      return text(400, `Error in call to API function "${route}": BuildTrack's fake Dropbox refuses deletes.`);
    }
    if (init.method !== 'POST') return text(405, 'Dropbox API calls are POST.');
    if (url === `${API}/oauth2/token`) return this.tokenEndpoint(headers, body);
    if (!url.startsWith(`${API}/2/`)) return text(404, 'Not found');

    // RPC routes: JSON in, JSON out. No arguments: no body (or `null`) and no Content-Type.
    let args: Record<string, unknown> | null = null;
    if (body) {
      if (!(headers['content-type'] ?? '').startsWith('application/json')) {
        return text(400, `Error in call to API function "${route}": Bad HTTP "Content-Type" header: "${headers['content-type'] ?? ''}".  Expecting one of "application/json", "application/json; charset=utf-8", "text/plain; charset=dropbox-cors-hack".`);
      }
      try {
        args = JSON.parse(body) as Record<string, unknown> | null;
      } catch {
        return text(400, `Error in call to API function "${route}": request body: could not decode input as JSON`);
      }
    }

    const auth = this.bearer(headers);
    if ('error' in auth) return auth.error;
    if (route === 'auth/token/revoke') {
      this.refreshTokens.get(auth.refresh)!.revoked = true;
      return json(200, null);
    }
    const limited = this.rateLimits.shift();
    if (limited !== undefined) return json(429, { error_summary: 'too_many_requests/..', error: { reason: { '.tag': 'too_many_requests' }, retry_after: limited } }, { 'retry-after': String(limited) });

    const account = this.accounts.get(auth.account)!;
    const root = this.pathRoot(headers, account);
    if (root instanceof Response) return root;

    switch (route) {
      case 'users/get_current_account':
        return json(200, this.fullAccount(account));
      case 'files/get_metadata': {
        const path = String(args?.path ?? '');
        if (path === '') return text(400, 'Error in call to API function "files/get_metadata": request body: path: The root folder is unsupported.');
        const item = this.find(account, root, path);
        return item ? json(200, this.metadata(account, root, item)) : notFound();
      }
      case 'files/list_folder': {
        const path = String(args?.path ?? '');
        if (args?.recursive) return text(400, 'recursive listing is not part of this fake');
        let parent = '';
        if (path !== '') {
          const item = this.find(account, root, path);
          if (!item) return notFound();
          if (item.tag !== 'folder') return routeError('path/not_folder', { '.tag': 'path', path: { '.tag': 'not_folder' } });
          parent = item.path;
        } else parent = root ? '' : account.homePath;
        return json(200, this.page(account, root, parent, 0));
      }
      case 'files/list_folder/continue': {
        const c = this.cursors.get(String(args?.cursor ?? ''));
        if (!c || c.account !== account.account_id) return routeError('reset', { '.tag': 'reset' });
        return json(200, this.page(account, c.root, c.parent, c.offset));
      }
      default:
        return text(400, `Unknown API function: "${route}"`);
    }
  };

  private tokenEndpoint(headers: Record<string, string>, body: string): Response {
    if (!(headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) return json(400, { error: 'invalid_request', error_description: 'expected a form body' });
    const form = new URLSearchParams(body);
    const basic = headers.authorization?.match(/^Basic (.+)$/)?.[1];
    const [id, secret] = basic ? Buffer.from(basic, 'base64').toString().split(':') : [form.get('client_id'), form.get('client_secret')];
    if (id !== this.key || secret !== this.secret) return json(400, { error: 'invalid_client', error_description: 'Invalid client_id or client_secret' });
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const code = this.codes.get(form.get('code') ?? '');
      if (!code || code.used) return json(400, { error: 'invalid_grant', error_description: 'code doesn\'t exist or has expired' });
      const [redirectUri, access] = code.redirectUri.split('|');
      if (form.get('redirect_uri') !== redirectUri) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
      code.used = true;
      const refresh = token('refresh');
      this.refreshTokens.set(refresh, { account: code.account, revoked: false });
      const at = this.mint(refresh);
      return json(200, {
        access_token: at, token_type: 'bearer', expires_in: HOUR4,
        scope: 'account_info.read files.content.read files.content.write files.metadata.read files.metadata.write sharing.read',
        uid: code.account.replace(/\D/g, '') || '1', account_id: code.account,
        ...(access === 'offline' ? { refresh_token: refresh } : {}),
      });
    }
    if (grant === 'refresh_token') {
      const r = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (!r || r.revoked) return json(400, { error: 'invalid_grant', error_description: 'refresh token is invalid or revoked' });
      return json(200, { access_token: this.mint(form.get('refresh_token')!), token_type: 'bearer', expires_in: HOUR4 });
    }
    return json(400, { error: 'unsupported_grant_type', error_description: `grant_type ${grant}` });
  }

  private mint(refresh: string) {
    const at = token('sl.access');
    this.accessTokens.set(at, { refresh, expiresAt: this.now() + HOUR4 * 1000 });
    return at;
  }

  private bearer(headers: Record<string, string>): { account: string; refresh: string } | { error: Response } {
    const at = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const held = at ? this.accessTokens.get(at) : undefined;
    const r = held ? this.refreshTokens.get(held.refresh) : undefined;
    if (!held || !r || r.revoked) return { error: json(401, { error_summary: 'invalid_access_token/..', error: { '.tag': 'invalid_access_token' } }) };
    if (held.expiresAt <= this.now()) return { error: json(401, { error_summary: 'expired_access_token/..', error: { '.tag': 'expired_access_token' } }) };
    return { account: r.account, refresh: held.refresh };
  }

  /** The root a call uses: the account's root namespace (with the header), or null for its home. */
  private pathRoot(headers: Record<string, string>, a: FakeAccount): string | null | Response {
    const raw = headers['dropbox-api-path-root'];
    if (!raw) return a.rootNs === a.homeNs ? a.rootNs : null;
    let h: { '.tag'?: string; root?: string };
    try {
      h = JSON.parse(raw);
    } catch {
      return text(400, 'Error in call to API function: Invalid value in HTTP header "Dropbox-API-Path-Root"');
    }
    if (h['.tag'] !== 'root' || h.root !== a.rootNs) {
      return json(422, { error_summary: 'invalid_root/..', error: { '.tag': 'invalid_root', invalid_root: this.rootInfo(a) } });
    }
    return a.rootNs;
  }

  private rootInfo(a: FakeAccount) {
    return a.rootNs === a.homeNs
      ? { '.tag': 'user', root_namespace_id: a.rootNs, home_namespace_id: a.homeNs }
      : { '.tag': 'team', root_namespace_id: a.rootNs, home_namespace_id: a.homeNs, home_path: a.homePath };
  }

  private fullAccount(a: FakeAccount) {
    const [given, ...rest] = a.name.split(' ');
    return {
      account_id: a.account_id,
      name: { given_name: given, surname: rest.join(' '), familiar_name: given, display_name: a.name, abbreviated_name: a.name.split(' ').map((w) => w[0]).join('') },
      email: a.email, email_verified: true, disabled: false, locale: 'en', referral_link: 'https://db.tt/fake', is_paired: false,
      account_type: { '.tag': a.team ? 'business' : 'basic' },
      root_info: this.rootInfo(a),
      country: 'US',
      ...(a.team ? { team: { id: a.team.id, name: a.team.name, sharing_policies: {}, office_addin_policy: { '.tag': 'disabled' } }, team_member_id: `dbmid:${a.account_id}` } : {}),
    };
  }

  /** An item's path as this root sees it, or undefined when it's outside what the root shows. */
  private seen(a: FakeAccount, root: string | null, item: FakeItem): string | undefined {
    if (root) return item.path;
    const p = item.path.toLowerCase();
    const home = a.homePath.toLowerCase();
    if (!home) return item.path;
    return p.startsWith(`${home}/`) ? item.path.slice(a.homePath.length) : undefined;
  }

  private find(a: FakeAccount, root: string | null, path: string): FakeItem | undefined {
    if (path.startsWith('id:')) return a.items.find((i) => i.id === path && this.seen(a, root, i) !== undefined);
    return a.items.find((i) => this.seen(a, root, i)?.toLowerCase() === path.toLowerCase());
  }

  private metadata(a: FakeAccount, root: string | null, i: FakeItem) {
    const path = this.seen(a, root, i)!;
    const name = path.split('/').pop()!;
    return i.tag === 'folder'
      ? { '.tag': 'folder', name, id: i.id, path_lower: path.toLowerCase(), path_display: path }
      : { '.tag': 'file', name, id: i.id, path_lower: path.toLowerCase(), path_display: path, client_modified: '2026-11-01T00:00:00Z', server_modified: '2026-11-01T00:00:00Z', rev: '0123456789abcdef', size: 1024, is_downloadable: true, content_hash: '0'.repeat(64) };
  }

  /** One page of a folder's children (by their path from the root namespace). */
  private page(a: FakeAccount, root: string | null, parent: string, offset: number) {
    const children = a.items.filter((i) => {
      const p = i.path.toLowerCase();
      return p.startsWith(`${parent.toLowerCase()}/`) && !p.slice(parent.length + 1).includes('/') && this.seen(a, root, i) !== undefined;
    });
    const entries = children.slice(offset, offset + this.pageSize).map((i) => this.metadata(a, root, i));
    const cursor = token('cursor');
    this.cursors.set(cursor, { account: a.account_id, root, parent, offset: offset + this.pageSize });
    return { entries, cursor, has_more: offset + this.pageSize < children.length };
  }
}

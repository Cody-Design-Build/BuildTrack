// Tests BuildTrack Desktop's loopback PKCE OAuth server, mode-0600 local secret store,
// and auto-refreshing Gmail token getter (desktop/src/mail/oauth.ts).
// Run with `node scripts/agent-test.mjs scripts/desktop-oauth.test.ts`.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pkceChallenge, GMAIL_SCOPES } from '../desktop/src/mail/gmail';
import { startAuthHandoffServer } from '../desktop/src/auth-handoff';
import {
  createLocalSecretStore,
  createRefreshingTokenGetter,
  runLoopbackOAuth,
  type SecretCryptoAdapter,
} from '../desktop/src/mail/oauth';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

async function readReqBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function startFakeGoogleServer() {
  const tokenCalls: Array<Record<string, string>> = [];
  const profileAuthHeaders: string[] = [];
  let refreshCount = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/oauth/token' && req.method === 'POST') {
      const form = new URLSearchParams(await readReqBody(req));
      const record = Object.fromEntries(form.entries());
      tokenCalls.push(record);

      if (record.grant_type === 'authorization_code') {
        if (record.code !== 'valid-auth-code') {
          writeJson(res, 400, { error: 'invalid_grant', error_description: 'Bad auth code' });
          return;
        }
        writeJson(res, 200, {
          access_token: 'fresh-access-token-1',
          refresh_token: 'refresh-token-1',
          expires_in: 3600,
          token_type: 'Bearer',
          scope: GMAIL_SCOPES.join(' '),
        });
        return;
      }

      if (record.grant_type === 'refresh_token') {
        refreshCount++;
        writeJson(res, 200, {
          access_token: `refreshed-access-token-${refreshCount}`,
          expires_in: 1800,
          token_type: 'Bearer',
        });
        return;
      }

      writeJson(res, 400, { error: 'unsupported_grant_type' });
      return;
    }

    if (url.pathname === '/gmail/v1/users/me/profile' && req.method === 'GET') {
      const auth = req.headers.authorization ?? '';
      profileAuthHeaders.push(auth);
      if (auth !== 'Bearer fresh-access-token-1') {
        writeJson(res, 401, { error: { message: 'Unauthorized' } });
        return;
      }
      writeJson(res, 200, { emailAddress: 'dana@codydesignbuild.example', historyId: '420' });
      return;
    }

    writeJson(res, 404, { error: 'not_found' });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    tokenUrl: `${baseUrl}/oauth/token`,
    tokenCalls,
    profileAuthHeaders,
    get refreshCount() {
      return refreshCount;
    },
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
        server.closeAllConnections?.();
      }),
  };
}

const root = mkdtempSync(join(tmpdir(), 'buildtrack-oauth-test-'));

try {
  // ── 1. createLocalSecretStore: permissions, save/load/delete, custom crypto adapter ────────
  {
    const secretDir = join(root, 'secrets-plain');
    const secretFile = join(secretDir, 'gmail-tokens.json');
    const store = createLocalSecretStore(secretFile);

    check(store.load() === null, 'createLocalSecretStore.load() returns null when file does not exist');

    store.save({
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      expiresAt: '2026-12-01T12:00:00.000Z',
      email: 'dana@example.com',
      clientSecret: 'sec-1',
    });

    const loaded = store.load();
    check(
      existsSync(secretFile) &&
        loaded?.accessToken === 'acc-1' &&
        loaded.refreshToken === 'ref-1' &&
        loaded.email === 'dana@example.com' &&
        loaded.clientSecret === 'sec-1',
      'createLocalSecretStore round-trips tokens and optional clientSecret',
    );
    if (process.platform !== 'win32') {
      check(
        mode(secretDir) === '700' && mode(secretFile) === '600',
        `createLocalSecretStore sets 0700 dir and 0600 file permissions (got ${mode(secretDir)}/${mode(secretFile)})`,
      );
    }

    store.delete();
    check(!existsSync(secretFile) && store.load() === null, 'createLocalSecretStore.delete() removes the token file');

    // Custom encrypt/decrypt adapter (simulating Electron safeStorage)
    const encFile = join(root, 'secrets-enc', 'gmail-tokens.json');
    const xorAdapter: SecretCryptoAdapter = {
      encrypt(plaintext: string): Buffer {
        const buf = Buffer.from(plaintext, 'utf8');
        return Buffer.from(buf.map((b) => b ^ 0x5a));
      },
      decrypt(ciphertext: Buffer | string): string {
        const buf = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext, 'base64');
        return Buffer.from(buf.map((b) => b ^ 0x5a)).toString('utf8');
      },
    };
    const encStore = createLocalSecretStore(encFile, xorAdapter);
    encStore.save({
      accessToken: 'super-secret-access',
      refreshToken: 'super-secret-refresh',
      expiresAt: '2026-12-02T00:00:00.000Z',
      email: 'dana@example.com',
    });
    const rawDisk = readFileSync(encFile, 'utf8');
    const decrypted = encStore.load();
    check(
      !rawDisk.includes('super-secret-access') &&
        !rawDisk.includes('super-secret-refresh') &&
        decrypted?.accessToken === 'super-secret-access' &&
        decrypted.refreshToken === 'super-secret-refresh' &&
        decrypted.email === 'dana@example.com',
      'createLocalSecretStore encrypts ciphertext on disk and round-trips through injected crypto adapter',
    );

    // Loading encrypted file without adapter fails clearly
    const unadaptedStore = createLocalSecretStore(encFile);
    let refusedEncrypted = false;
    try {
      unadaptedStore.load();
    } catch (err) {
      refusedEncrypted = err instanceof Error && /encrypted/i.test(err.message);
    }
    check(refusedEncrypted, 'createLocalSecretStore refuses to read encrypted store when decrypt adapter is missing');
  }

  // ── 2. runLoopbackOAuth against live fake Google token + profile HTTP server ───────────────
  const fakeGoogle = await startFakeGoogleServer();
  try {
    let openedUrl = '';
    let callbackStatus = 0;
    let callbackHtml = '';
    let loopbackOrigin = '';

    const oauthResult = await runLoopbackOAuth({
      clientId: 'desktop-client-id-123',
      clientSecret: 'desktop-client-secret-456',
      tokenUrl: fakeGoogle.tokenUrl,
      apiBaseUrl: fakeGoogle.baseUrl,
      timeoutMs: 10_000,
      openUrl: async (url) => {
        openedUrl = url;
        const parsed = new URL(url);
        const redirectUri = parsed.searchParams.get('redirect_uri') ?? '';
        const state = parsed.searchParams.get('state') ?? '';
        loopbackOrigin = new URL(redirectUri).origin;
        // Verify non-callback path returns 404 without terminating OAuth flow
        const faviconRes = await fetch(`${loopbackOrigin}/favicon.ico`);
        if (faviconRes.status !== 404) {
          throw new Error(`Expected 404 for /favicon.ico, got ${faviconRes.status}`);
        }
        // Simulate browser redirect from Google to 127.0.0.1:<port>/callback
        const cb = new URL(redirectUri);
        cb.searchParams.set('code', 'valid-auth-code');
        cb.searchParams.set('state', state);
        const cbRes = await fetch(cb.toString());
        callbackStatus = cbRes.status;
        callbackHtml = await cbRes.text();
      },
    });

    const authParsed = new URL(openedUrl);
    const tokenReq = fakeGoogle.tokenCalls[0];
    const expectedChallenge = tokenReq ? pkceChallenge(tokenReq.code_verifier ?? '') : '';

    check(
      oauthResult.email === 'dana@codydesignbuild.example' &&
        oauthResult.accessToken === 'fresh-access-token-1' &&
        oauthResult.refreshToken === 'refresh-token-1' &&
        !Number.isNaN(Date.parse(oauthResult.expiresAt)),
      'runLoopbackOAuth exchanges code, fetches Gmail profile email, and returns tokens + expiresAt',
    );
    check(
      authParsed.searchParams.get('code_challenge_method') === 'S256' &&
        authParsed.searchParams.get('code_challenge') === expectedChallenge &&
        tokenReq?.client_id === 'desktop-client-id-123' &&
        tokenReq?.client_secret === 'desktop-client-secret-456' &&
        tokenReq?.redirect_uri?.startsWith('http://127.0.0.1:') &&
        fakeGoogle.profileAuthHeaders[0] === 'Bearer fresh-access-token-1',
      'runLoopbackOAuth verifies S256 PKCE challenge matches exchanged code_verifier and passes Bearer token to profile',
    );
    check(
      callbackStatus === 200 && callbackHtml.includes('Connected to BuildTrack'),
      'runLoopbackOAuth responds with clean 200 HTML confirmation page',
    );

    // Loopback server must be closed cleanly after settling
    let serverClosed = false;
    try {
      await fetch(`${loopbackOrigin}/callback`);
    } catch {
      serverClosed = true;
    }
    check(serverClosed, 'runLoopbackOAuth closes the ephemeral loopback server cleanly after completion');

    // State mismatch rejection
    let mismatchStatus = 0;
    let mismatchRejected = false;
    try {
      await runLoopbackOAuth({
        clientId: 'desktop-client-id-123',
        tokenUrl: fakeGoogle.tokenUrl,
        apiBaseUrl: fakeGoogle.baseUrl,
        timeoutMs: 5000,
        openUrl: async (url) => {
          const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
          const cb = new URL(redirectUri);
          cb.searchParams.set('code', 'valid-auth-code');
          cb.searchParams.set('state', 'forged-wrong-state');
          const res = await fetch(cb.toString());
          mismatchStatus = res.status;
        },
      });
    } catch (err) {
      mismatchRejected = err instanceof Error && /state mismatch/i.test(err.message);
    }
    check(
      mismatchStatus === 400 && mismatchRejected,
      'runLoopbackOAuth rejects forged/mismatched OAuth state with 400 HTML and clear error',
    );

    // OAuth error parameter rejection
    let errorRejected = false;
    try {
      await runLoopbackOAuth({
        clientId: 'desktop-client-id-123',
        tokenUrl: fakeGoogle.tokenUrl,
        apiBaseUrl: fakeGoogle.baseUrl,
        timeoutMs: 5000,
        openUrl: async (url) => {
          const redirectUri = new URL(url).searchParams.get('redirect_uri')!;
          const cb = new URL(redirectUri);
          cb.searchParams.set('error', 'access_denied');
          await fetch(cb.toString());
        },
      });
    } catch (err) {
      errorRejected = err instanceof Error && /access_denied/i.test(err.message);
    }
    check(errorRejected, 'runLoopbackOAuth rejects when Google redirects back with an error query param');

    // Timeout cleanup
    let timedOut = false;
    let timeoutOrigin = '';
    try {
      await runLoopbackOAuth({
        clientId: 'desktop-client-id-123',
        tokenUrl: fakeGoogle.tokenUrl,
        apiBaseUrl: fakeGoogle.baseUrl,
        timeoutMs: 80,
        openUrl: (url) => {
          timeoutOrigin = new URL(new URL(url).searchParams.get('redirect_uri')!).origin;
        },
      });
    } catch (err) {
      timedOut = err instanceof Error && /timed out/i.test(err.message);
    }
    let timeoutServerClosed = false;
    try {
      await fetch(`${timeoutOrigin}/callback`);
    } catch {
      timeoutServerClosed = true;
    }
    check(timedOut && timeoutServerClosed, 'runLoopbackOAuth times out cleanly and closes the loopback server');

    // ── 3. createRefreshingTokenGetter ───────────────────────────────────────────────────────
    const refreshStore = createLocalSecretStore(join(root, 'refresh', 'gmail-tokens.json'));
    let clockMs = Date.parse('2026-12-01T10:00:00.000Z');
    const getToken = createRefreshingTokenGetter({
      store: refreshStore,
      clientId: 'desktop-client-id-123',
      clientSecret: 'desktop-client-secret-456',
      tokenUrl: fakeGoogle.tokenUrl,
      now: () => clockMs,
    });

    // Empty store rejects clearly
    let emptyRejected = false;
    try {
      await getToken();
    } catch (err) {
      emptyRejected = err instanceof Error && /not connected/i.test(err.message);
    }
    check(emptyRejected, 'createRefreshingTokenGetter rejects clearly when no tokens are stored');

    // Valid cached token returned without hitting tokenUrl
    refreshStore.save({
      accessToken: 'cached-valid-token',
      refreshToken: 'refresh-token-1',
      expiresAt: '2026-12-01T11:00:00.000Z',
      email: 'dana@codydesignbuild.example',
    });
    const refreshesBefore = fakeGoogle.refreshCount;
    const tok1 = await getToken();
    check(
      tok1 === 'cached-valid-token' && fakeGoogle.refreshCount === refreshesBefore,
      'createRefreshingTokenGetter returns cached valid token without hitting tokenUrl',
    );

    // Advance clock past expiry (within skew window) -> concurrent calls coalesce into ONE refresh
    clockMs = Date.parse('2026-12-01T10:59:30.000Z');
    const [tok2a, tok2b] = await Promise.all([getToken(), getToken()]);
    const persisted = refreshStore.load();
    check(
      tok2a === 'refreshed-access-token-1' &&
        tok2b === 'refreshed-access-token-1' &&
        fakeGoogle.refreshCount === refreshesBefore + 1 &&
        persisted?.accessToken === 'refreshed-access-token-1' &&
        persisted.refreshToken === 'refresh-token-1' &&
        persisted.email === 'dana@codydesignbuild.example' &&
        Date.parse(persisted.expiresAt ?? '') === clockMs + 1800 * 1000,
      'createRefreshingTokenGetter refreshes expired token once across concurrent callers and persists updated token + expiry',
    );
  } finally {
    await fakeGoogle.close();
  }

  // ── 4. startAuthHandoffServer (Desktop Google Sign-In loopback handoff) ──────────────────
  {
    const handoff = await startAuthHandoffServer({ timeoutMs: 10_000 });
    const baseUrl = `http://127.0.0.1:${handoff.port}/auth-handoff`;

    // OPTIONS preflight allows https://app.buildtrack.run (with PNA header) and preview *.vercel.app
    const allowedOpt = await fetch(baseUrl, {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.buildtrack.run' },
    });
    const vercelOpt = await fetch(baseUrl, {
      method: 'OPTIONS',
      headers: { Origin: 'https://buildtrack-pr-42.vercel.app' },
    });
    const refusedOpt = await fetch(baseUrl, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    check(
      allowedOpt.status === 204 &&
        allowedOpt.headers.get('access-control-allow-origin') === 'https://app.buildtrack.run' &&
        allowedOpt.headers.get('access-control-allow-private-network') === 'true' &&
        vercelOpt.status === 204 &&
        vercelOpt.headers.get('access-control-allow-origin') === 'https://buildtrack-pr-42.vercel.app' &&
        refusedOpt.status === 403 &&
        refusedOpt.headers.get('access-control-allow-origin') === null,
      'startAuthHandoffServer OPTIONS preflight allows app.buildtrack.run + *.vercel.app with PNA header and refuses evil.example (403)',
    );

    // POST JSON with invalid nonce returns 403 and keeps waiting
    const badNonceRes = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Origin: 'https://app.buildtrack.run',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        nonce: '0'.repeat(handoff.nonce.length),
        access_token: 'tok-a',
        refresh_token: 'tok-r',
      }),
    });
    check(
      badNonceRes.status === 403,
      'startAuthHandoffServer POST JSON with invalid nonce returns 403 and keeps server alive',
    );

    // POST JSON with valid nonce resolves tokens and closes server
    const waitPromise = handoff.waitForTokens();
    const okRes = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Origin: 'https://app.buildtrack.run',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        nonce: handoff.nonce,
        access_token: 'supa-access-123',
        refresh_token: 'supa-refresh-456',
      }),
    });
    const okJson = (await okRes.json()) as { ok?: boolean };
    const tokens = await waitPromise;
    let closedAfterJson = false;
    try {
      await fetch(baseUrl, { method: 'OPTIONS', headers: { Origin: 'https://app.buildtrack.run' } });
    } catch {
      closedAfterJson = true;
    }
    check(
      okRes.status === 200 &&
        okRes.headers.get('access-control-allow-origin') === 'https://app.buildtrack.run' &&
        okJson.ok === true &&
        tokens.accessToken === 'supa-access-123' &&
        tokens.refreshToken === 'supa-refresh-456' &&
        closedAfterJson,
      'startAuthHandoffServer POST JSON with valid nonce returns 200 {"ok":true}, resolves tokens, and closes server',
    );

    // POST application/x-www-form-urlencoded (Safari fallback) resolves tokens and returns 200 text/html
    const formHandoff = await startAuthHandoffServer({ timeoutMs: 10_000 });
    const formUrl = `http://127.0.0.1:${formHandoff.port}/auth-handoff`;
    const formWait = formHandoff.waitForTokens();
    const formBody = new URLSearchParams({
      nonce: formHandoff.nonce,
      access_token: 'form-access-789',
      refresh_token: 'form-refresh-012',
    });
    const formRes = await fetch(formUrl, {
      method: 'POST',
      headers: {
        Origin: 'https://app.buildtrack.run',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
    });
    const formHtml = await formRes.text();
    const formTokens = await formWait;
    check(
      formRes.status === 200 &&
        (formRes.headers.get('content-type') ?? '').includes('text/html') &&
        formHtml.includes('Signed in to BuildTrack Desktop') &&
        formTokens.accessToken === 'form-access-789' &&
        formTokens.refreshToken === 'form-refresh-012',
      'startAuthHandoffServer POST application/x-www-form-urlencoded resolves tokens and returns 200 text/html confirmation page',
    );

    // Timeout rejects cleanly and closes server
    const timeoutHandoff = await startAuthHandoffServer({ timeoutMs: 60 });
    let handoffTimedOut = false;
    try {
      await timeoutHandoff.waitForTokens();
    } catch (err) {
      handoffTimedOut = err instanceof Error && /timed out/i.test(err.message);
    }
    let closedAfterTimeout = false;
    try {
      await fetch(`http://127.0.0.1:${timeoutHandoff.port}/auth-handoff`);
    } catch {
      closedAfterTimeout = true;
    }
    check(
      handoffTimedOut && closedAfterTimeout,
      'startAuthHandoffServer times out cleanly and closes the loopback server',
    );

    // Explicit close() rejects waiter without unhandled rejection and closes server
    const cancelledHandoff = await startAuthHandoffServer({ timeoutMs: 10_000 });
    await cancelledHandoff.close();
    let cancelledErr = false;
    try {
      await cancelledHandoff.waitForTokens();
    } catch (err) {
      cancelledErr = err instanceof Error && /cancelled/i.test(err.message);
    }
    check(cancelledErr, 'startAuthHandoffServer close() rejects unresolved waiter cleanly');
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} desktop OAuth check(s) failed` : '\nAll desktop OAuth checks passed');
process.exit(failures ? 1 : 0);

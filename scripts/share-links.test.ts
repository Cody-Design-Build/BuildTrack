// Unit tests for /api/share (src/share/http.ts) and its bundled function (api/_share.mjs).
// Run via `node scripts/agent-test.mjs scripts/share-links.test.ts` (included in `npm run test:agent`).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  handleShareRequest,
  hashShareTokenServer,
  MAX_DRAWN_SIGNATURE_BYTES,
  type ShareRpcCaller,
} from '../src/share/http';

let failures = 0;
const check = (ok: unknown, what: string, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
  if (!ok) failures++;
};

const VALID_TOKEN = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const VALID_HASH = createHash('sha256').update(VALID_TOKEN, 'utf8').digest('hex');
// Minimal 1x1 transparent PNG
const SMALL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

check(hashShareTokenServer(VALID_TOKEN) === VALID_HASH, 'hashShareTokenServer matches node:crypto SHA-256 hex digest');

// ---- GET /api/share ----
{
  let calledFn = '';
  let calledArgs: Record<string, unknown> = {};
  const sampleView = {
    id: 'link-1',
    targetKind: 'invoice',
    targetId: 'inv-1',
    title: 'Invoice 12-1',
    recipientName: 'Maya Harper',
    allowSign: false,
    payload: { companyName: 'Build Co', jobName: 'Lincoln', documentKind: 'Invoice', invoiceTotal: 10000, pages: [] },
    livePayments: [{ id: 'p1', date: '2026-12-01', amount: 5000, method: 'Check', reference: '#100' }],
    liveStatus: 'Sent',
    signedAt: null,
    signedBy: null,
    signatureData: null,
    createdAt: '2026-12-07T00:00:00Z',
    expiresAt: null,
  };
  const rpc: ShareRpcCaller = async (fn, args) => {
    calledFn = fn;
    calledArgs = args;
    return { data: args.p_token_hash === VALID_HASH ? sampleView : null, error: null };
  };

  const res = await handleShareRequest(new Request(`https://app.example/api/share?token=${VALID_TOKEN}`), {}, { rpc });
  const body = await res.json();
  check(
    res.status === 200 && res.headers.get('cache-control') === 'no-store' && calledFn === 'read_share_link' && calledArgs.p_token_hash === VALID_HASH && body.title === 'Invoice 12-1',
    'GET valid token hashes token, calls read_share_link, and returns 200 with Cache-Control: no-store',
  );

  const missing = await handleShareRequest(new Request('https://app.example/api/share'), {}, { rpc });
  check(missing.status === 400, 'GET missing token returns 400', `got ${missing.status}`);

  const shortTok = await handleShareRequest(new Request('https://app.example/api/share?token=too-short'), {}, { rpc });
  check(shortTok.status === 400, 'GET short token returns 400', `got ${shortTok.status}`);

  const badChars = await handleShareRequest(
    new Request(`https://app.example/api/share?token=${encodeURIComponent('!'.repeat(64))}`),
    {},
    { rpc },
  );
  check(badChars.status === 400, 'GET token with disallowed characters returns 400', `got ${badChars.status}`);

  const unknown = await handleShareRequest(
    new Request(`https://app.example/api/share?token=${'f'.repeat(64)}`),
    {},
    { rpc },
  );
  check(unknown.status === 404, 'GET unknown/revoked/expired token returns 404', `got ${unknown.status}`);
}

// ---- POST /api/share ----
{
  let rpcCalls = 0;
  let signedOnce = false;
  let lastArgs: Record<string, unknown> = {};
  const rpc: ShareRpcCaller = async (fn, args) => {
    rpcCalls++;
    lastArgs = args;
    if (fn !== 'sign_share_link') return { data: null, error: { message: 'unexpected rpc' } };
    if (args.p_token_hash !== VALID_HASH) {
      return { data: null, error: { message: 'Share link not found, revoked, or expired' } };
    }
    if (signedOnce) {
      return { data: null, error: { message: 'This document has already been signed' } };
    }
    signedOnce = true;
    return {
      data: { signedAt: '2026-12-07T18:00:00Z', signedBy: args.p_signer_name, approvedBudgetId: 'bud-1' },
      error: null,
    };
  };

  const post = (payload: unknown) =>
    handleShareRequest(
      new Request('https://app.example/api/share', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      {},
      { rpc },
    );

  // Valid typed signature
  const okTyped = await post({
    token: VALID_TOKEN,
    signerName: '  Maya Harper  ',
    signature: { mode: 'typed', text: '  Maya Harper  ' },
  });
  const okTypedBody = await okTyped.json();
  check(
    okTyped.status === 200
      && okTyped.headers.get('cache-control') === 'no-store'
      && okTypedBody.signedBy === 'Maya Harper'
      && okTypedBody.approvedBudgetId === 'bud-1'
      && lastArgs.p_token_hash === VALID_HASH
      && (lastArgs.p_signature as { text?: string })?.text === 'Maya Harper',
    'POST valid typed signature trims inputs, hashes token, and returns 200',
  );

  // Double-sign conflict -> 409
  const doubleSign = await post({
    token: VALID_TOKEN,
    signerName: 'Maya Harper',
    signature: { mode: 'typed', text: 'Maya Harper' },
  });
  check(doubleSign.status === 409, 'POST double-sign returns 409 Conflict', `got ${doubleSign.status}`);

  // Reset signedOnce to test valid drawn PNG signature
  signedOnce = false;
  const okDrawn = await post({
    token: VALID_TOKEN,
    signerName: 'Maya Harper',
    signature: { mode: 'drawn', dataUrl: SMALL_PNG },
  });
  check(okDrawn.status === 200, 'POST valid drawn PNG signature returns 200', `got ${okDrawn.status}`);

  // Validation failures should reject with 400 BEFORE calling RPC
  const callsBeforeBad = rpcCalls;

  const oversized = await post({
    token: VALID_TOKEN,
    signerName: 'Maya Harper',
    signature: { mode: 'drawn', dataUrl: `data:image/png;base64,${'A'.repeat(MAX_DRAWN_SIGNATURE_BYTES + 100)}` },
  });
  check(oversized.status === 400, 'POST oversized drawn signature (>150 KB) returns 400', `got ${oversized.status}`);

  const svgDataUrl = await post({
    token: VALID_TOKEN,
    signerName: 'Maya Harper',
    signature: { mode: 'drawn', dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
  });
  check(svgDataUrl.status === 400, 'POST non-PNG data URL returns 400', `got ${svgDataUrl.status}`);

  const jsUrl = await post({
    token: VALID_TOKEN,
    signerName: 'Maya Harper',
    signature: { mode: 'drawn', dataUrl: 'javascript:alert(1)' },
  });
  check(jsUrl.status === 400, 'POST javascript: signature URL returns 400', `got ${jsUrl.status}`);

  const blankName = await post({
    token: VALID_TOKEN,
    signerName: '   ',
    signature: { mode: 'typed', text: 'Maya' },
  });
  check(blankName.status === 400, 'POST blank signerName returns 400', `got ${blankName.status}`);

  check(rpcCalls === callsBeforeBad, 'invalid POST payloads are rejected before calling Supabase RPC');

  // Unknown/revoked/expired token -> 404
  const revokedRes = await post({
    token: '9'.repeat(64),
    signerName: 'Maya Harper',
    signature: { mode: 'typed', text: 'Maya Harper' },
  });
  check(revokedRes.status === 404, 'POST revoked/expired/missing link returns 404', `got ${revokedRes.status}`);

  // Non-signable link error -> 400
  const noSignRpc: ShareRpcCaller = async () => ({
    data: null,
    error: { message: 'This share link does not allow signing' },
  });
  const noSignRes = await handleShareRequest(
    new Request('https://app.example/api/share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: VALID_TOKEN, signerName: 'Maya', signature: { mode: 'typed', text: 'Maya' } }),
    }),
    {},
    { rpc: noSignRpc },
  );
  check(noSignRes.status === 400, 'POST when allow_sign is false returns 400', `got ${noSignRes.status}`);
}

// ---- Method & config guards ----
{
  const putRes = await handleShareRequest(new Request('https://app.example/api/share', { method: 'PUT' }), {});
  check(putRes.status === 405 && putRes.headers.get('allow') === 'GET, POST', 'PUT returns 405 with Allow: GET, POST');

  const noEnvRes = await handleShareRequest(new Request(`https://app.example/api/share?token=${VALID_TOKEN}`), {});
  check(noEnvRes.status === 503, 'missing Supabase env returns 503');
}

// ---- Bundle hygiene: api/_share.mjs must not drag in Chromium, pdf-lib, React, or secret keys ----
{
  if (!existsSync('api/_share.mjs')) {
    execFileSync(process.execPath, ['scripts/build-agent.mjs'], { stdio: 'inherit' });
  }
  const bundle = readFileSync('api/_share.mjs', 'utf8');
  check(bundle.length > 0 && bundle.includes('handleShareRequest'), 'api/_share.mjs exports handleShareRequest');
  check(
    !/puppeteer|sparticuz|chromium|pdfium|pdf-lib/i.test(bundle),
    'api/_share.mjs contains no Chromium, puppeteer, pdfium, or pdf-lib',
  );
  check(
    !/from\s+["']react(-dom)?["']|createElement\(|__SECRET_INTERNALS/i.test(bundle),
    'api/_share.mjs contains no React',
  );
  check(
    !/service_role|SUPABASE_SECRET/i.test(bundle),
    'api/_share.mjs contains no Supabase service_role or secret key references',
  );
}

if (failures > 0) {
  console.error(`\n${failures} share-links test(s) failed.`);
  process.exit(1);
}
console.log('\nAll share-links tests passed.');

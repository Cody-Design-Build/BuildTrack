// Tests BuildTrack Desktop's atomic auth session persistence (desktop/src/auth-storage.ts),
// hybrid Supabase storage adapter (src/desktop-auth-storage.ts), and IPC validation (desktop/src/ipc.ts).
// Run with `node scripts/agent-test.mjs scripts/desktop-auth-storage.test.ts`.
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthSessionStore } from '../desktop/src/auth-storage';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers, IpcValidationError } from '../desktop/src/ipc';
import { createDesktopAuthStorage, type BrowserStorageLike } from '../src/desktop-auth-storage';

let passed = 0;
let failed = 0;

function check(cond: unknown, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✓ ${label}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

async function checkRejects(fn: () => Promise<unknown>, label: string, expectedClass?: new (...args: never[]) => Error): Promise<void> {
  try {
    await fn();
    check(false, label, 'expected rejection but resolved');
  } catch (err) {
    if (expectedClass && !(err instanceof expectedClass)) {
      check(false, label, `expected ${expectedClass.name} but got ${err instanceof Error ? err.name : String(err)}`);
      return;
    }
    check(true, label);
  }
}

function createMemoryBrowserStorage(initial?: Record<string, string>): BrowserStorageLike {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

const tmpDir = mkdtempSync(join(tmpdir(), 'bt-auth-storage-'));

try {
  // 1. Atomic disk store survives restarts (simulated app update / reboot)
  const storePath = join(tmpDir, 'nested', 'auth-session.json');
  const store1 = createAuthSessionStore(storePath);
  check(store1.getItem('sb-proj-auth-token') === null, 'missing key returns null before first write');

  const sessionV1 = JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1' });
  store1.setItem('sb-proj-auth-token', sessionV1);
  check(existsSync(storePath), 'auth-session.json created on first setItem');
  if (process.platform !== 'win32') {
    const mode = statSync(storePath).mode & 0o777;
    check(mode === 0o600, `auth-session.json has mode 0600 (got ${mode.toString(8)})`);
  }

  // Simulate app update / cold restart by constructing a brand new store over the same file
  const store2 = createAuthSessionStore(storePath);
  check(store2.getItem('sb-proj-auth-token') === sessionV1, 'session persists across restart / update');

  // Rotate refresh token
  const sessionV2 = JSON.stringify({ access_token: 'tok-2', refresh_token: 'ref-2' });
  store2.setItem('sb-proj-auth-token', sessionV2);
  const store3 = createAuthSessionStore(storePath);
  check(store3.getItem('sb-proj-auth-token') === sessionV2, 'rotated refresh token persists atomically');

  // Remove deletes file cleanly on sign-out
  store3.removeItem('sb-proj-auth-token');
  check(!existsSync(storePath), 'removing last key removes auth-session.json');
  check(createAuthSessionStore(storePath).getItem('sb-proj-auth-token') === null, 'removed key stays gone after restart');

  // 2. Corrupt file recovery
  const corruptPath = join(tmpDir, 'corrupt.json');
  writeFileSync(corruptPath, '{not valid json', 'utf8');
  const corruptStore = createAuthSessionStore(corruptPath);
  check(corruptStore.getItem('sb-proj-auth-token') === null, 'corrupt auth-session.json degrades safely to null');
  corruptStore.setItem('sb-proj-auth-token', sessionV2);
  check(createAuthSessionStore(corruptPath).getItem('sb-proj-auth-token') === sessionV2, 'corrupt file heals on next setItem');

  // 3. Validation & entry cap
  let threwKey = false;
  try { store3.setItem('', 'x'); } catch { threwKey = true; }
  check(threwKey, 'rejects empty key');

  let threwOversized = false;
  try { store3.setItem('sb-proj-auth-token', 'a'.repeat(70 * 1024)); } catch { threwOversized = true; }
  check(threwOversized, 'rejects oversized value (>64 KiB)');

  const cappedStore = createAuthSessionStore(join(tmpDir, 'capped.json'));
  for (let i = 0; i < 40; i++) {
    cappedStore.setItem(`key-${i}`, `val-${i}`);
  }
  check(cappedStore.getItem('key-0') === null, 'oldest key evicted beyond entry cap');
  check(cappedStore.getItem('key-39') === 'val-39', 'newest key retained within entry cap');

  // 4. Hybrid Supabase adapter: web / legacy bridge returns undefined
  check(createDesktopAuthStorage(undefined, createMemoryBrowserStorage()) === undefined, 'returns undefined without desktop bridge');
  check(createDesktopAuthStorage({}, createMemoryBrowserStorage()) === undefined, 'returns undefined on legacy desktop bridge');

  // 5. Hybrid Supabase adapter: seamless upgrade migration from localStorage
  const migrateStore = createAuthSessionStore(join(tmpDir, 'migrate.json'));
  const legacyLocal = createMemoryBrowserStorage({ 'sb-proj-auth-token': sessionV1 });
  const hybridMigrate = createDesktopAuthStorage(
    {
      authStorageGet: async (k) => migrateStore.getItem(k),
      authStorageSet: async (k, v) => { migrateStore.setItem(k, v); return { ok: true }; },
      authStorageRemove: async (k) => { migrateStore.removeItem(k); return { ok: true }; },
    },
    legacyLocal,
  )!;
  check(hybridMigrate !== undefined, 'creates hybrid adapter when desktop auth storage methods exist');
  const migratedVal = await hybridMigrate.getItem('sb-proj-auth-token');
  check(migratedVal === sessionV1, 'migrates existing localStorage session on first load after upgrade');
  check(
    createAuthSessionStore(migrateStore.path).getItem('sb-proj-auth-token') === sessionV1,
    'persisted migrated session to disk for future updates',
  );

  // 6. Hybrid Supabase adapter: disk beats stale Chromium localStorage after abrupt shutdown / update
  await hybridMigrate.setItem('sb-proj-auth-token', sessionV2);
  const staleBrowserAfterUpdate = createMemoryBrowserStorage({ 'sb-proj-auth-token': sessionV1 });
  const hybridAfterUpdate = createDesktopAuthStorage(
    {
      authStorageGet: async (k) => createAuthSessionStore(migrateStore.path).getItem(k),
      authStorageSet: async (k, v) => { migrateStore.setItem(k, v); return { ok: true }; },
      authStorageRemove: async (k) => { migrateStore.removeItem(k); return { ok: true }; },
    },
    staleBrowserAfterUpdate,
  )!;
  const recovered = await hybridAfterUpdate.getItem('sb-proj-auth-token');
  check(recovered === sessionV2, 'prefers fresh rotated token from disk over stale localStorage');
  check(staleBrowserAfterUpdate.getItem('sb-proj-auth-token') === sessionV2, 'heals stale localStorage from disk');

  await hybridAfterUpdate.removeItem('sb-proj-auth-token');
  check(staleBrowserAfterUpdate.getItem('sb-proj-auth-token') === null, 'sign-out clears localStorage');
  check(createAuthSessionStore(migrateStore.path).getItem('sb-proj-auth-token') === null, 'sign-out clears disk store');

  // 7. Hybrid Supabase adapter: graceful fallback if IPC fails
  const fallbackLocal = createMemoryBrowserStorage({ 'sb-proj-auth-token': sessionV1 });
  const failingHybrid = createDesktopAuthStorage(
    {
      authStorageGet: async () => { throw new Error('ipc boom'); },
      authStorageSet: async () => { throw new Error('ipc boom'); },
      authStorageRemove: async () => { throw new Error('ipc boom'); },
    },
    fallbackLocal,
  )!;
  check((await failingHybrid.getItem('sb-proj-auth-token')) === sessionV1, 'falls back to localStorage when IPC get fails');
  await failingHybrid.setItem('sb-proj-auth-token', sessionV2);
  check(fallbackLocal.getItem('sb-proj-auth-token') === sessionV2, 'still updates localStorage when IPC set fails');
  await failingHybrid.removeItem('sb-proj-auth-token');
  check(fallbackLocal.getItem('sb-proj-auth-token') === null, 'still clears localStorage when IPC remove fails');

  // 8. IPC handler validation & cancelAuthHandoff wiring
  const localDb = openLocalDb(join(tmpDir, 'local.db'));
  const ipcStore = createAuthSessionStore(join(tmpDir, 'ipc-auth.json'));
  let cancelledCount = 0;
  const handlers = createIpcHandlers(
    localDb,
    { version: '1.2.1', dbPath: join(tmpDir, 'local.db') },
    {
      onCancelAuthHandoff: () => { cancelledCount++; },
      onAuthStorageGet: (k) => ipcStore.getItem(k),
      onAuthStorageSet: (k, v) => ipcStore.setItem(k, v),
      onAuthStorageRemove: (k) => ipcStore.removeItem(k),
    },
  );
  await handlers.authStorageSet('sb-proj-auth-token', sessionV2);
  check((await handlers.authStorageGet('sb-proj-auth-token')) === sessionV2, 'IPC authStorageSet / Get round-trips');
  await handlers.authStorageRemove('sb-proj-auth-token');
  check((await handlers.authStorageGet('sb-proj-auth-token')) === null, 'IPC authStorageRemove clears key');
  await handlers.cancelAuthHandoff();
  check(cancelledCount === 1, 'IPC cancelAuthHandoff invokes hook');

  await checkRejects(() => handlers.authStorageGet(''), 'IPC rejects empty key', IpcValidationError);
  await checkRejects(() => handlers.authStorageSet('sb-proj-auth-token', 123), 'IPC rejects non-string value', IpcValidationError);
  await checkRejects(
    () => handlers.authStorageSet('sb-proj-auth-token', 'x'.repeat(70 * 1024)),
    'IPC rejects oversized value',
    IpcValidationError,
  );
  localDb.close();
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

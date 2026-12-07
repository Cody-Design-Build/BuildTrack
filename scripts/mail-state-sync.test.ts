// Tests for the per-user mail metadata sync engine (src/core/mail-state-sync.ts),
// LocalDb Migration 4 sync journal (desktop/src/db.ts), IMAP/Gmail sync pending state
// application (desktop/src/mail/sync.ts), and full two-computer convergence.
// Run with: node scripts/agent-test.mjs scripts/mail-state-sync.test.ts
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { openLocalDb } from '../desktop/src/db';
import { createIpcHandlers } from '../desktop/src/ipc';
import type { MailProvider, MailSyncResult } from '../desktop/src/mail/provider';
import { syncMailAccount } from '../desktop/src/mail/sync';
import {
  MAX_MAIL_STATE_ITEM_ID_LENGTH,
  canonicalLinkItemId,
  canonicalRuleItemId,
  canonicalWatermarkItemId,
  mergeMailStateItems,
  sanitizeMailStateItem,
  syncUserMailStateOnce,
  type MailStateCloudClient,
  type MailStateSupabaseError,
  type UserMailStateItem,
} from '../src/core/mail-state-sync';

let passed = 0;
let failed = 0;

function check(what: string, ok: boolean, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

// ---- 1. Canonical item ID builders ----
{
  const r1 = canonicalRuleItemId({
    action: 'ignore',
    matchType: 'sender_email',
    matchValue: '  Alerts@Vendor.COM  ',
    target: {},
  });
  const r2 = canonicalRuleItemId({
    action: 'ignore',
    matchType: 'sender_email',
    matchValue: 'alerts@vendor.com',
    target: { ignoredExtra: 'should-not-matter' },
  });
  check('canonicalRuleItemId normalizes trim + lowercase for non-auto_link rules', r1 === 'rule:ignore:sender_email:alerts@vendor.com::' && r1 === r2, r1);

  const auto1 = canonicalRuleItemId({
    action: 'auto_link',
    matchType: 'sender_domain',
    matchValue: ' AcmeSupply.com ',
    target: { collection: 'jobs', recordId: ' j-42 ' },
  });
  check('canonicalRuleItemId includes collection & recordId for auto_link', auto1 === 'rule:auto_link:sender_domain:acmesupply.com:jobs:j-42', auto1);

  const unsub = canonicalRuleItemId({
    action: 'ignore',
    matchType: 'list_unsubscribe',
    matchValue: '   ',
    target: {},
  });
  check('canonicalRuleItemId normalizes blank list_unsubscribe matchValue to *', unsub === 'rule:ignore:list_unsubscribe:*::', unsub);

  const longA = canonicalRuleItemId({
    action: 'ignore',
    matchType: 'subject_contains',
    matchValue: 'x'.repeat(600) + 'a',
    target: {},
  });
  const longB = canonicalRuleItemId({
    action: 'ignore',
    matchType: 'subject_contains',
    matchValue: 'x'.repeat(600) + 'b',
    target: {},
  });
  check(
    'canonicalRuleItemId bounds oversized values <= 512 chars deterministically without collision',
    longA.length <= MAX_MAIL_STATE_ITEM_ID_LENGTH &&
      longB.length <= MAX_MAIL_STATE_ITEM_ID_LENGTH &&
      longA !== longB &&
      longA === canonicalRuleItemId({ action: 'ignore', matchType: 'subject_contains', matchValue: 'X'.repeat(600) + 'A', target: {} }),
    `lenA=${longA.length}, lenB=${longB.length}`,
  );

  const linkId = canonicalLinkItemId('  thr-123  ', 'projects', '  proj-9  ');
  check('canonicalLinkItemId formats and trims properly', linkId === 'link:thr-123::projects::proj-9', linkId);

  const longLink = canonicalLinkItemId('t'.repeat(400), 'jobs', 'r'.repeat(200));
  check('canonicalLinkItemId bounds oversized IDs <= 512 chars', longLink.length <= MAX_MAIL_STATE_ITEM_ID_LENGTH, `len=${longLink.length}`);

  const wmId = canonicalWatermarkItemId('  gmail-thread-abc  ');
  check('canonicalWatermarkItemId formats and trims properly', wmId === 'wm:gmail-thread-abc', wmId);

  const longWm = canonicalWatermarkItemId('w'.repeat(600));
  check('canonicalWatermarkItemId bounds oversized IDs <= 512 chars', longWm.length <= MAX_MAIL_STATE_ITEM_ID_LENGTH, `len=${longWm.length}`);
}

// ---- 2. Strict boundary sanitizer (zero raw email content leakage) ----
{
  const dirtyRule = {
    kind: 'rule',
    itemId: 'rule:auto_link:sender_domain:acme.com:jobs:j-1',
    deleted: false,
    updatedAt: '2026-12-06T12:00:00+00:00',
    subject: 'TOP LEVEL SECRET SUBJECT',
    body: 'TOP LEVEL SECRET BODY',
    payload: {
      id: 'rule-1',
      matchType: 'sender_domain',
      matchValue: 'acme.com',
      action: 'auto_link',
      target: {
        collection: 'jobs',
        recordId: 'j-1',
        subject: 'NESTED SECRET SUBJECT',
        snippet: 'NESTED SECRET SNIPPET',
      },
      createdAt: '2026-12-01T08:30:00Z',
      subject: 'Invoice #999 private',
      body: 'Full email body text',
      bodyText: 'More raw email text',
      snippet: 'Preview snippet',
      fromAddr: 'ceo@acme.com',
    },
  };
  const cleanRule = sanitizeMailStateItem(dirtyRule);
  check(
    'sanitizeMailStateItem strips raw email fields from rule payload, target, and top-level',
    cleanRule !== null &&
      isDeepStrictEqual(cleanRule, {
        kind: 'rule',
        itemId: 'rule:auto_link:sender_domain:acme.com:jobs:j-1',
        deleted: false,
        updatedAt: '2026-12-06T12:00:00.000Z',
        payload: {
          id: 'rule-1',
          matchType: 'sender_domain',
          matchValue: 'acme.com',
          action: 'auto_link',
          target: { collection: 'jobs', recordId: 'j-1' },
          createdAt: '2026-12-01T08:30:00.000Z',
        },
      }),
    JSON.stringify(cleanRule),
  );

  const dirtyLink = {
    kind: 'thread_link',
    itemId: canonicalLinkItemId('t-1', 'accounts', 'a-9'),
    deleted: false,
    updatedAt: '2026-12-06T12:05:00Z',
    payload: {
      threadId: 't-1',
      collection: 'accounts',
      recordId: 'a-9',
      createdAt: '2026-12-06T12:05:00Z',
      subject: 'Confidential contract',
      body: 'Body text',
      snippet: 'Snippet text',
    },
  };
  const cleanLink = sanitizeMailStateItem(dirtyLink);
  check(
    'sanitizeMailStateItem strips raw email fields from thread_link payload',
    cleanLink !== null &&
      isDeepStrictEqual(cleanLink.payload, {
        threadId: 't-1',
        collection: 'accounts',
        recordId: 'a-9',
        createdAt: '2026-12-06T12:05:00.000Z',
      }),
    JSON.stringify(cleanLink),
  );

  const dirtyWm = {
    kind: 'triage_watermark',
    itemId: canonicalWatermarkItemId('t-2'),
    deleted: false,
    updatedAt: '2026-12-06T13:00:00Z',
    payload: {
      threadId: 't-2',
      ignored: false,
      triageStatus: 'triaged',
      lastTriagedDate: '2026-12-06T12:59:00+00:00',
      subject: 'Do not leak',
      body: 'Do not leak',
      snippet: 'Do not leak',
    },
  };
  const cleanWm = sanitizeMailStateItem(dirtyWm);
  check(
    'sanitizeMailStateItem strips raw email fields from triage_watermark payload',
    cleanWm !== null &&
      isDeepStrictEqual(cleanWm.payload, {
        threadId: 't-2',
        ignored: false,
        triageStatus: 'triaged',
        lastTriagedDate: '2026-12-06T12:59:00.000Z',
      }),
    JSON.stringify(cleanWm),
  );

  const dirtyTombstone = sanitizeMailStateItem({
    kind: 'rule',
    itemId: 'rule:ignore:sender_email:spam@x.com::',
    deleted: true,
    updatedAt: '2026-12-06T14:00:00Z',
    payload: { subject: 'leak', body: 'leak', snippet: 'leak' },
  });
  check(
    'sanitizeMailStateItem accepts tombstones and strips raw fields from tombstone payload',
    dirtyTombstone !== null && isDeepStrictEqual(dirtyTombstone.payload, {}),
    JSON.stringify(dirtyTombstone),
  );

  // Rejections
  check('rejects invalid kind', sanitizeMailStateItem({ kind: 'raw_body', itemId: 'x', deleted: false, updatedAt: '2026-12-06T00:00:00Z', payload: {} }) === null);
  check('rejects non-object payload (array)', sanitizeMailStateItem({ kind: 'rule', itemId: 'x', deleted: true, updatedAt: '2026-12-06T00:00:00Z', payload: [] }) === null);
  check('rejects blank itemId', sanitizeMailStateItem({ kind: 'rule', itemId: '   ', deleted: true, updatedAt: '2026-12-06T00:00:00Z', payload: {} }) === null);
  check('rejects oversized itemId (>512)', sanitizeMailStateItem({ kind: 'rule', itemId: 'a'.repeat(513), deleted: true, updatedAt: '2026-12-06T00:00:00Z', payload: {} }) === null);
  check('rejects invalid updatedAt', sanitizeMailStateItem({ kind: 'rule', itemId: 'x', deleted: true, updatedAt: 'not-a-date', payload: {} }) === null);
  check('rejects non-boolean deleted', sanitizeMailStateItem({ kind: 'rule', itemId: 'x', deleted: 'false', updatedAt: '2026-12-06T00:00:00Z', payload: {} }) === null);
  check(
    'rejects live auto_link rule without valid target',
    sanitizeMailStateItem({
      kind: 'rule',
      itemId: 'rule:auto_link:sender_email:a@b.com::',
      deleted: false,
      updatedAt: '2026-12-06T00:00:00Z',
      payload: { id: 'r1', matchType: 'sender_email', matchValue: 'a@b.com', action: 'auto_link', target: {}, createdAt: '2026-12-06T00:00:00Z' },
    }) === null,
  );
  check(
    'rejects live triage_watermark with transient queued status',
    sanitizeMailStateItem({
      kind: 'triage_watermark',
      itemId: 'wm:t1',
      deleted: false,
      updatedAt: '2026-12-06T00:00:00Z',
      payload: { threadId: 't1', ignored: false, triageStatus: 'queued', lastTriagedDate: null },
    }) === null,
  );
  check(
    'rejects live thread_link with invalid collection',
    sanitizeMailStateItem({
      kind: 'thread_link',
      itemId: 'link:t1::bills::b1',
      deleted: false,
      updatedAt: '2026-12-06T00:00:00Z',
      payload: { threadId: 't1', collection: 'bills', recordId: 'b1', createdAt: '2026-12-06T00:00:00Z' },
    }) === null,
  );
}

// ---- 3. Deterministic idempotent merger ----
function makeRule(id: string, email: string, updatedAt: string, deleted = false): UserMailStateItem {
  return {
    kind: 'rule',
    itemId: canonicalRuleItemId({ action: 'ignore', matchType: 'sender_email', matchValue: email, target: {} }),
    deleted,
    updatedAt,
    payload: deleted
      ? {}
      : {
          id,
          matchType: 'sender_email',
          matchValue: email,
          action: 'ignore',
          target: {},
          createdAt: '2026-12-01T00:00:00.000Z',
        },
  };
}

function makeWatermark(
  threadId: string,
  triageStatus: 'new' | 'triaged' | 'ignored',
  lastTriagedDate: string | null,
  updatedAt: string,
  deleted = false,
): UserMailStateItem {
  return {
    kind: 'triage_watermark',
    itemId: canonicalWatermarkItemId(threadId),
    deleted,
    updatedAt,
    payload: {
      threadId,
      ignored: triageStatus === 'ignored',
      triageStatus,
      lastTriagedDate,
    },
  };
}

function applyPlan(
  local: readonly UserMailStateItem[],
  remote: readonly UserMailStateItem[],
): { nextLocal: UserMailStateItem[]; nextRemote: UserMailStateItem[] } {
  const plan = mergeMailStateItems(local, remote);
  const toMap = (items: readonly UserMailStateItem[]) => {
    const m = new Map<string, UserMailStateItem>();
    for (const raw of items) {
      const s = sanitizeMailStateItem(raw);
      if (s) m.set(`${s.kind}\0${s.itemId}`, s);
    }
    return m;
  };
  const localMap = toMap(local);
  const remoteMap = toMap(remote);
  for (const item of plan.toApplyLocally) localMap.set(`${item.kind}\0${item.itemId}`, item);
  for (const item of plan.toPushToCloud) remoteMap.set(`${item.kind}\0${item.itemId}`, item);
  return { nextLocal: [...localMap.values()], nextRemote: [...remoteMap.values()] };
}

{
  // One-sided items
  const localOnly = makeRule('r-local', 'local@example.com', '2026-12-06T10:00:00.000Z');
  const remoteOnly = makeRule('r-remote', 'remote@example.com', '2026-12-06T10:00:00.000Z');
  const plan = mergeMailStateItems([localOnly], [remoteOnly]);
  check(
    'only-local goes toPushToCloud and only-remote goes toApplyLocally',
    plan.toPushToCloud.length === 1 &&
      plan.toPushToCloud[0].itemId === localOnly.itemId &&
      plan.toApplyLocally.length === 1 &&
      plan.toApplyLocally[0].itemId === remoteOnly.itemId,
  );

  // Identical items (even with reordered JSON keys & different UTC timestamp formatting) -> no-op
  const linkLocal: UserMailStateItem = {
    kind: 'thread_link',
    itemId: canonicalLinkItemId('t-same', 'jobs', 'j-1'),
    deleted: false,
    updatedAt: '2026-12-06T10:00:00.000Z',
    payload: { threadId: 't-same', collection: 'jobs', recordId: 'j-1', createdAt: '2026-12-06T09:00:00.000Z' },
  };
  const linkRemote: UserMailStateItem = {
    kind: 'thread_link',
    itemId: canonicalLinkItemId('t-same', 'jobs', 'j-1'),
    deleted: false,
    updatedAt: '2026-12-06T10:00:00+00:00',
    payload: { recordId: 'j-1', createdAt: '2026-12-06T09:00:00Z', collection: 'jobs', threadId: 't-same' },
  };
  const noopPlan = mergeMailStateItems([linkLocal], [linkRemote]);
  check('identical items with different key order and ISO offset are a no-op', noopPlan.toPushToCloud.length === 0 && noopPlan.toApplyLocally.length === 0);

  // LWW: newer updatedAt wins in both directions
  const wmOld = makeWatermark('t-lww', 'new', null, '2026-12-06T10:00:00.000Z');
  const wmNew = makeWatermark('t-lww', 'triaged', '2026-12-06T11:00:00.000Z', '2026-12-06T11:00:00.000Z');
  const pLocalNewer = mergeMailStateItems([wmNew], [wmOld]);
  check('LWW: newer local wins -> toPushToCloud', pLocalNewer.toPushToCloud.length === 1 && pLocalNewer.toApplyLocally.length === 0 && pLocalNewer.toPushToCloud[0].payload.triageStatus === 'triaged');
  const pRemoteNewer = mergeMailStateItems([wmOld], [wmNew]);
  check('LWW: newer remote wins -> toApplyLocally', pRemoteNewer.toApplyLocally.length === 1 && pRemoteNewer.toPushToCloud.length === 0 && pRemoteNewer.toApplyLocally[0].payload.triageStatus === 'triaged');

  // Tombstone delete propagation: newer delete wins
  const ruleLive = makeRule('r-del', 'del@example.com', '2026-12-06T10:00:00.000Z', false);
  const ruleDelNewer = makeRule('r-del', 'del@example.com', '2026-12-06T10:05:00.000Z', true);
  const pDelRemote = mergeMailStateItems([ruleLive], [ruleDelNewer]);
  check('tombstone: newer remote delete propagates toApplyLocally', pDelRemote.toApplyLocally.length === 1 && pDelRemote.toApplyLocally[0].deleted === true && pDelRemote.toPushToCloud.length === 0);

  // Exact timestamp tie: deleted: true wins over deleted: false in BOTH directions
  const ruleLiveTie = makeRule('r-tie', 'tie@example.com', '2026-12-06T12:00:00.000Z', false);
  const ruleDelTie = makeRule('r-tie', 'tie@example.com', '2026-12-06T12:00:00.000Z', true);
  const tieRemoteDel = mergeMailStateItems([ruleLiveTie], [ruleDelTie]);
  const tieLocalDel = mergeMailStateItems([ruleDelTie], [ruleLiveTie]);
  check(
    'exact-tie delete: deleted=true wins regardless of which side holds it',
    tieRemoteDel.toApplyLocally.length === 1 &&
      tieRemoteDel.toApplyLocally[0].deleted === true &&
      tieRemoteDel.toPushToCloud.length === 0 &&
      tieLocalDel.toPushToCloud.length === 1 &&
      tieLocalDel.toPushToCloud[0].deleted === true &&
      tieLocalDel.toApplyLocally.length === 0,
  );

  // Watermark safeguard: exact updatedAt tie between two live triaged watermarks picks newer lastTriagedDate
  const wmTriagedOlder = makeWatermark('t-wm-tie', 'triaged', '2026-12-06T09:00:00.000Z', '2026-12-06T15:00:00.000Z');
  const wmTriagedNewer = makeWatermark('t-wm-tie', 'triaged', '2026-12-06T14:30:00.000Z', '2026-12-06T15:00:00.000Z');
  const wmTriagedNull = makeWatermark('t-wm-tie', 'triaged', null, '2026-12-06T15:00:00.000Z');
  const pWm1 = mergeMailStateItems([wmTriagedOlder], [wmTriagedNewer]);
  const pWm2 = mergeMailStateItems([wmTriagedNewer], [wmTriagedOlder]);
  const pWmNull = mergeMailStateItems([wmTriagedNull], [wmTriagedOlder]);
  check(
    'watermark tie safeguard: newer lastTriagedDate wins on exact updatedAt tie (both directions)',
    pWm1.toApplyLocally.length === 1 &&
      pWm1.toApplyLocally[0].payload.lastTriagedDate === '2026-12-06T14:30:00.000Z' &&
      pWm2.toPushToCloud.length === 1 &&
      pWm2.toPushToCloud[0].payload.lastTriagedDate === '2026-12-06T14:30:00.000Z' &&
      pWmNull.toApplyLocally.length === 1 &&
      pWmNull.toApplyLocally[0].payload.lastTriagedDate === '2026-12-06T09:00:00.000Z',
  );

  // Exact timestamp + same deleted + different payload: deterministic symmetric winner across machines
  const tieA = makeRule('r-aaa', 'same@example.com', '2026-12-06T16:00:00.000Z');
  const tieB = makeRule('r-zzz', 'same@example.com', '2026-12-06T16:00:00.000Z');
  const fromMachineA = mergeMailStateItems([tieA], [tieB]);
  const fromMachineB = mergeMailStateItems([tieB], [tieA]);
  check(
    'exact-tie payload divergence picks the same deterministic winner from both perspectives',
    fromMachineA.toApplyLocally.length === 1 &&
      fromMachineA.toPushToCloud.length === 0 &&
      fromMachineB.toPushToCloud.length === 1 &&
      fromMachineB.toApplyLocally.length === 0 &&
      fromMachineA.toApplyLocally[0].payload.id === fromMachineB.toPushToCloud[0].payload.id,
  );

  // Full multi-item convergence: applying plan and merging again is an exact no-op
  const localSet: UserMailStateItem[] = [
    localOnly,
    linkLocal,
    wmOld,
    ruleLiveTie,
    wmTriagedOlder,
    tieA,
  ];
  const remoteSet: UserMailStateItem[] = [
    remoteOnly,
    linkRemote,
    wmNew,
    ruleDelTie,
    wmTriagedNewer,
    tieB,
  ];
  const { nextLocal, nextRemote } = applyPlan(localSet, remoteSet);
  const repeatPlan = mergeMailStateItems(nextLocal, nextRemote);
  const byKey = (a: UserMailStateItem, b: UserMailStateItem) => `${a.kind}\0${a.itemId}`.localeCompare(`${b.kind}\0${b.itemId}`);
  check(
    'repeat merge after applying plan converges to exact no-op with identical converged state',
    repeatPlan.toPushToCloud.length === 0 &&
      repeatPlan.toApplyLocally.length === 0 &&
      nextLocal.length === 7 &&
      nextRemote.length === 7 &&
      isDeepStrictEqual([...nextLocal].sort(byKey), [...nextRemote].sort(byKey)),
    `push=${repeatPlan.toPushToCloud.length}, apply=${repeatPlan.toApplyLocally.length}, local=${nextLocal.length}, remote=${nextRemote.length}`,
  );

  // Boundary enforcement inside mergeMailStateItems: unsanitized fields are stripped before output
  const unsanitized = {
    ...makeRule('r-leak', 'leak@example.com', '2026-12-06T18:00:00.000Z'),
    payload: {
      id: 'r-leak',
      matchType: 'sender_email',
      matchValue: 'leak@example.com',
      action: 'ignore',
      target: {},
      createdAt: '2026-12-06T18:00:00.000Z',
      subject: 'SECRET SUBJECT',
      body: 'SECRET BODY',
      snippet: 'SECRET SNIPPET',
    },
  } as UserMailStateItem;
  const leakPlan = mergeMailStateItems([unsanitized], []);
  check(
    'mergeMailStateItems strips raw email fields before emitting toPushToCloud',
    leakPlan.toPushToCloud.length === 1 &&
      !('subject' in leakPlan.toPushToCloud[0].payload) &&
      !('body' in leakPlan.toPushToCloud[0].payload) &&
      !('snippet' in leakPlan.toPushToCloud[0].payload),
  );
}

// ---- 4. End-to-End Two-Computer Simulation (Mac <-> Cloud <-> Linux) ----
type StoredCloudRow = {
  company_id: string;
  user_id: string;
  kind: string;
  item_id: string;
  payload: Record<string, unknown>;
  deleted: boolean;
  updated_at: string;
};

function createInMemoryMailStateCloud(opts?: {
  forcedError?: MailStateSupabaseError;
}): {
  client: MailStateCloudClient;
  rows: Map<string, StoredCloudRow>;
} {
  const rows = new Map<string, StoredCloudRow>();
  const keyOf = (r: Pick<StoredCloudRow, 'company_id' | 'user_id' | 'kind' | 'item_id'>) =>
    `${r.company_id}\0${r.user_id}\0${r.kind}\0${r.item_id}`;

  const client: MailStateCloudClient = {
    from(table) {
      if (table !== 'user_mail_state') throw new Error(`Unexpected table: ${table}`);
      return {
        select() {
          return {
            eq(col1, val1) {
              return {
                eq(col2, val2) {
                  const getFiltered = (): StoredCloudRow[] => {
                    const out: StoredCloudRow[] = [];
                    for (const row of rows.values()) {
                      const matches1 = col1 === 'company_id' ? row.company_id === val1 : row.user_id === val1;
                      const matches2 = col2 === 'user_id' ? row.user_id === val2 : row.company_id === val2;
                      if (matches1 && matches2) out.push(structuredClone(row));
                    }
                    return out.sort((a, b) =>
                      a.kind !== b.kind
                        ? a.kind.localeCompare(b.kind)
                        : a.item_id.localeCompare(b.item_id),
                    );
                  };
                  const builder = {
                    order() {
                      return builder;
                    },
                    async range(from: number, to: number) {
                      if (opts?.forcedError) return { data: null, error: opts.forcedError };
                      return { data: getFiltered().slice(from, to + 1), error: null };
                    },
                    then<TResult1 = { data: unknown[] | null; error: MailStateSupabaseError | null }, TResult2 = never>(
                      onfulfilled?: ((value: { data: unknown[] | null; error: MailStateSupabaseError | null }) => TResult1 | PromiseLike<TResult1>) | null,
                      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
                    ) {
                      const res = opts?.forcedError
                        ? Promise.resolve({ data: null, error: opts.forcedError })
                        : Promise.resolve({ data: getFiltered(), error: null });
                      return res.then(onfulfilled, onrejected);
                    },
                  };
                  return builder;
                },
              };
            },
          };
        },
        async upsert(incoming) {
          if (opts?.forcedError) return { error: opts.forcedError };
          for (const raw of incoming) {
            const row = structuredClone(raw) as StoredCloudRow;
            rows.set(keyOf(row), row);
          }
          return { error: null };
        },
      };
    },
  };

  return { client, rows };
}

function makeMockProvider(batches: Record<string, MailSyncResult>): MailProvider {
  return {
    kind: 'imap',
    async syncChanges(cursor) {
      const key = cursor ?? 'initial';
      const batch = batches[key];
      if (!batch) {
        return { nextCursor: key, threads: [], messages: [] };
      }
      return batch;
    },
    async sendReply() {
      throw new Error('not used in test');
    },
    async createDraft() {
      throw new Error('not used in test');
    },
  };
}

const simRoot = mkdtempSync(join(tmpdir(), 'buildtrack-mail-sync-sim-'));
try {
  const macDbPath = join(simRoot, 'mac', 'local.db');
  const linuxDbPath = join(simRoot, 'linux', 'local.db');
  const macDb = openLocalDb(macDbPath);
  const linuxDb = openLocalDb(linuxDbPath);
  const macBridge = createIpcHandlers(macDb, { version: '1.0.0-mac', dbPath: macDbPath });
  const linuxBridge = createIpcHandlers(linuxDb, { version: '1.0.0-linux', dbPath: linuxDbPath });

  const cloudStore = createInMemoryMailStateCloud();
  const companyId = '11111111-1111-1111-1111-111111111111';
  const userId = '22222222-2222-2222-2222-222222222222';

  const syncMac = () =>
    syncUserMailStateOnce({
      cloud: cloudStore.client,
      companyId,
      userId,
      bridge: macBridge,
      dispatchEvent: false,
    });
  const syncLinux = () =>
    syncUserMailStateOnce({
      cloud: cloudStore.client,
      companyId,
      userId,
      bridge: linuxBridge,
      dispatchEvent: false,
    });

  // Seed Linux with pre-existing threads before Mac rules arrive
  linuxDb.upsertThread({
    threadId: 'thr-ridge',
    accountId: 'acct-linux',
    subject: 'Ridge Wallet 40% Off Flash Sale',
    lastDate: '2026-12-06T08:00:00.000Z',
    linkedProjectId: null,
    linkedJobId: null,
    ignored: false,
  });
  linuxDb.upsertMessage({
    messageId: 'msg-ridge-1',
    sourceRef: 'msg:ridge00000000000000001',
    threadId: 'thr-ridge',
    accountId: 'acct-linux',
    fromAddr: 'Ridge <deals@ridge.com>',
    toAddrs: ['david@cdb.example'],
    ccAddrs: [],
    date: '2026-12-06T08:00:00.000Z',
    direction: 'inbound',
    snippet: 'Big sale today only',
    bodyText: 'CONFIDENTIAL RIDGE BODY',
    attachments: [],
    listUnsubscribe: '<https://ridge.com/unsub>',
  });
  linuxDb.insertTriageItem({
    id: 'tri-ridge-1',
    proposedBy: 'agent',
    messageId: 'msg-ridge-1',
    sourceRef: 'msg:ridge00000000000000001',
    kind: 'other',
    target: {},
    payload: {},
    rationale: 'Promo email',
    bucket: 'unmatched',
    summary: 'Ridge sale',
  });

  linuxDb.upsertThread({
    threadId: 'thr-finta',
    accountId: 'acct-linux',
    subject: 'Finta bank transaction digest',
    lastDate: '2026-12-06T08:10:00.000Z',
    linkedProjectId: null,
    linkedJobId: null,
    ignored: false,
  });
  linuxDb.upsertMessage({
    messageId: 'msg-finta-1',
    sourceRef: 'msg:finta00000000000000001',
    threadId: 'thr-finta',
    accountId: 'acct-linux',
    fromAddr: 'Finta <alerts@notifications.finta.io>',
    toAddrs: ['david@cdb.example'],
    ccAddrs: [],
    date: '2026-12-06T08:10:00.000Z',
    direction: 'inbound',
    snippet: '5 new bank transactions synced',
    bodyText: 'CONFIDENTIAL FINTA BODY',
    attachments: [],
    listUnsubscribe: '<https://notifications.finta.io/unsub>',
  });

  linuxDb.upsertThread({
    threadId: 'thr-richard-existing',
    accountId: 'acct-linux',
    subject: '538 Natoma framing inspection',
    lastDate: '2026-12-06T08:20:00.000Z',
    linkedProjectId: null,
    linkedJobId: null,
    ignored: false,
  });
  linuxDb.upsertMessage({
    messageId: 'msg-richard-out-1',
    sourceRef: 'msg:richard000000000000001',
    threadId: 'thr-richard-existing',
    accountId: 'acct-linux',
    fromAddr: 'David Cody <david@cdb.example>',
    toAddrs: ['Richard <richard@natoma.example>'],
    ccAddrs: [],
    date: '2026-12-06T08:20:00.000Z',
    direction: 'outbound',
    snippet: 'Sending inspection times',
    bodyText: 'CONFIDENTIAL RICHARD BODY',
    attachments: [],
  });

  // 4A. Mac adds Mute @ridge.com, Mute newsletters, Keep notifications.finta.io, and Auto-link Richard -> 538 Natoma
  const ridgeRule = await macBridge.addMailRule({
    matchType: 'sender_domain',
    matchValue: 'ridge.com',
    action: 'ignore',
  });
  await macBridge.addMailRule({
    matchType: 'list_unsubscribe',
    matchValue: '*',
    action: 'ignore',
  });
  await macBridge.addMailRule({
    matchType: 'sender_domain',
    matchValue: 'notifications.finta.io',
    action: 'keep',
  });
  await macBridge.addMailRule({
    matchType: 'sender_email',
    matchValue: 'richard@natoma.example',
    action: 'auto_link',
    target: { collection: 'jobs', recordId: 'job-538-natoma' },
  });

  const macPush1 = await syncMac();
  check(
    'Mac pushes 4 rules to cloud cleanly',
    macPush1.status === 'synced' && macPush1.pushed === 4 && macPush1.applied === 0,
    JSON.stringify(macPush1),
  );

  // Verify ZERO raw email fields in cloud store
  const serializedCloud = JSON.stringify([...cloudStore.rows.values()]);
  check(
    'cloud store contains zero raw email content (no subject/body/snippet/attachments)',
    !serializedCloud.includes('CONFIDENTIAL') &&
      !serializedCloud.includes('"bodyText"') &&
      !serializedCloud.includes('"snippet"') &&
      !serializedCloud.includes('"subject"'),
  );

  // Linux pulls rules -> retroactively ignores @ridge.com, protects finta, links Richard
  const linuxPull1 = await syncLinux();
  check(
    'Linux pulls Mac rules, immediately ignores @ridge.com & dismisses its proposal, protects notifications.finta.io, and auto-links existing Richard thread',
    linuxPull1.status === 'synced' &&
      linuxPull1.importResult.rulesAdded === 4 &&
      linuxPull1.importResult.threadsIgnored === 1 &&
      linuxPull1.importResult.proposalsDismissed === 1 &&
      linuxPull1.importResult.threadsLinked === 1 &&
      linuxDb.getThread('thr-ridge')?.ignored === true &&
      linuxDb.getThread('thr-ridge')?.triageStatus === 'ignored' &&
      linuxDb.pendingTriageCount() === 0 &&
      linuxDb.getThread('thr-finta')?.ignored === false &&
      linuxDb.getThread('thr-finta')?.triageStatus === 'new' &&
      linuxDb.getThread('thr-richard-existing')?.linkedJobId === 'job-538-natoma' &&
      linuxDb
        .listThreadLinks('thr-richard-existing')
        .some((l) => l.collection === 'jobs' && l.recordId === 'job-538-natoma'),
    JSON.stringify({
      linuxPull1,
      ridge: linuxDb.getThread('thr-ridge'),
      finta: linuxDb.getThread('thr-finta'),
      richard: linuxDb.getThread('thr-richard-existing'),
    }),
  );

  // Newly arriving thread from Richard on Linux is auto-linked by the synced rule
  const linuxProvider1 = makeMockProvider({
    initial: {
      nextCursor: 'cursor-1',
      threads: [
        {
          threadId: 'thr-richard-new',
          subject: '538 Natoma tile delivery',
          lastDate: '2026-12-06T09:00:00.000Z',
        },
      ],
      messages: [
        {
          messageId: 'msg-richard-in-2',
          sourceRef: 'msg:richard000000000000002',
          threadId: 'thr-richard-new',
          fromAddr: 'Richard <richard@natoma.example>',
          toAddrs: ['david@cdb.example'],
          ccAddrs: [],
          date: '2026-12-06T09:00:00.000Z',
          direction: 'inbound',
          snippet: 'Tile drops tomorrow at 8am',
          bodyText: 'Tile drops tomorrow at 8am.',
          attachments: [],
        },
      ],
    },
  });
  await syncMailAccount(linuxDb, linuxProvider1, { id: 'acct-linux', email: 'david@cdb.example' });
  check(
    'newly arriving thread from Richard on Linux is automatically linked to 538 Natoma via synced rule',
    linuxDb.getThread('thr-richard-new')?.linkedJobId === 'job-538-natoma' &&
      linuxDb
        .listThreadLinks('thr-richard-new')
        .some((l) => l.collection === 'jobs' && l.recordId === 'job-538-natoma'),
  );

  // 4B. Mac marks a thread triaged + linked BEFORE Linux has ever fetched it from IMAP
  macDb.upsertThread({
    threadId: 'thr-permit-early',
    accountId: 'acct-mac',
    subject: 'Permit #901 approved',
    lastDate: '2026-12-06T10:00:00.000Z',
    linkedProjectId: null,
    linkedJobId: null,
    ignored: false,
  });
  await macBridge.linkThreadRecord({
    threadId: 'thr-permit-early',
    collection: 'projects',
    recordId: 'proj-permit-901',
  });
  await macBridge.markThreadTriaged('thr-permit-early');

  await syncMac();
  await syncLinux();
  check(
    'Linux stores pending synced link + watermark before thread arrives from IMAP',
    linuxDb.getThread('thr-permit-early') === null &&
      linuxDb.getPendingSyncedThreadState('thr-permit-early').watermark?.triageStatus === 'triaged' &&
      linuxDb.getPendingSyncedThreadState('thr-permit-early').links.length === 1,
  );

  // Later Linux fetches thr-permit-early at 10:00 -> lands as triaged + linked (not re-triaged!)
  const linuxProvider2 = makeMockProvider({
    'cursor-1': {
      nextCursor: 'cursor-2',
      threads: [
        {
          threadId: 'thr-permit-early',
          subject: 'Permit #901 approved',
          lastDate: '2026-12-06T10:00:00.000Z',
        },
      ],
      messages: [
        {
          messageId: 'msg-permit-1',
          sourceRef: 'msg:permit0000000000000001',
          threadId: 'thr-permit-early',
          fromAddr: 'Building Dept <permits@city.gov>',
          toAddrs: ['david@cdb.example'],
          ccAddrs: [],
          date: '2026-12-06T10:00:00.000Z',
          direction: 'inbound',
          snippet: 'Approved!',
          bodyText: 'Permit #901 is approved.',
          attachments: [],
        },
      ],
    },
    'cursor-2': {
      nextCursor: 'cursor-3',
      threads: [
        {
          threadId: 'thr-permit-early',
          subject: 'Permit #901 approved',
          lastDate: '2026-12-06T14:30:00.000Z',
        },
      ],
      messages: [
        {
          messageId: 'msg-permit-2',
          sourceRef: 'msg:permit0000000000000002',
          threadId: 'thr-permit-early',
          fromAddr: 'Building Dept <permits@city.gov>',
          toAddrs: ['david@cdb.example'],
          ccAddrs: [],
          date: '2026-12-06T14:30:00.000Z',
          direction: 'inbound',
          snippet: 'One follow-up form needed',
          bodyText: 'Please sign the revised cover sheet.',
          attachments: [],
        },
      ],
    },
  });

  await syncMailAccount(linuxDb, linuxProvider2, { id: 'acct-linux', email: 'david@cdb.example' });
  const permitOnLinux = linuxDb.getThread('thr-permit-early');
  check(
    'thread arriving on Linux after Mac triaged & linked it lands as triaged and linked (not re-triaged)',
    permitOnLinux !== null &&
      permitOnLinux.triageStatus === 'triaged' &&
      permitOnLinux.lastTriagedDate === '2026-12-06T10:00:00.000Z' &&
      permitOnLinux.linkedProjectId === 'proj-permit-901' &&
      linuxDb
        .listThreadLinks('thr-permit-early')
        .some((l) => l.collection === 'projects' && l.recordId === 'proj-permit-901'),
    JSON.stringify(permitOnLinux),
  );

  // Newer reply at 14:30 arrives on Linux -> wakes up to 'new'
  await syncMailAccount(linuxDb, linuxProvider2, { id: 'acct-linux', email: 'david@cdb.example' });
  const permitWoken = linuxDb.getThread('thr-permit-early');
  check(
    'newer reply after synced lastTriagedDate wakes thread back up to triageStatus=new',
    permitWoken !== null &&
      permitWoken.triageStatus === 'new' &&
      permitWoken.lastTriagedDate === '2026-12-06T10:00:00.000Z',
    JSON.stringify(permitWoken),
  );

  // Importing an older remote triaged watermark onto Linux with the newer 14:30 message still keeps status='new'
  const reImportRes = linuxDb.importMailSyncState([
    {
      kind: 'triage_watermark',
      itemId: canonicalWatermarkItemId('thr-permit-early'),
      deleted: false,
      updatedAt: '2026-12-06T10:05:00.000Z',
      payload: {
        threadId: 'thr-permit-early',
        ignored: false,
        triageStatus: 'triaged',
        lastTriagedDate: '2026-12-06T10:00:00.000Z',
      },
    },
  ]);
  check(
    'importMailSyncState preserves triageStatus=new when thread.lastDate > remote.lastTriagedDate',
    linuxDb.getThread('thr-permit-early')?.triageStatus === 'new' && reImportRes.watermarksApplied === 0,
  );

  // 4C. Mac deletes Mute @ridge.com -> tombstone propagates to Linux & never resurrects
  await new Promise((r) => setTimeout(r, 10)); // ensure strictly newer timestamp than addMailRule
  await macBridge.deleteMailRule(ridgeRule.rule.id);
  const macDelSync = await syncMac();
  const linuxDelSync = await syncLinux();
  check(
    'Mac deleting a rule propagates tombstone to Linux and removes rule locally',
    macDelSync.status === 'synced' &&
      linuxDelSync.status === 'synced' &&
      linuxDelSync.importResult.rulesDeleted === 1 &&
      linuxDb.listMailRules().every((r) => r.matchValue !== 'ridge.com') &&
      macDb.listMailRules().every((r) => r.matchValue !== 'ridge.com'),
    JSON.stringify({ macDelSync, linuxDelSync, linuxRules: linuxDb.listMailRules().length }),
  );

  // 4D. Converge both computers, then assert strict zero-echo idempotency (pushed=0, applied=0)
  await syncMac();
  await syncLinux();
  await syncMac();
  const steadyMac = await syncMac();
  const steadyLinux = await syncLinux();
  const steadyPlanMac = mergeMailStateItems(
    macDb.exportMailSyncState(),
    [...cloudStore.rows.values()].map((r) => ({
      kind: r.kind as UserMailStateItem['kind'],
      itemId: r.item_id,
      payload: r.payload,
      deleted: r.deleted,
      updatedAt: r.updated_at,
    })),
  );
  const steadyPlanLinux = mergeMailStateItems(
    linuxDb.exportMailSyncState(),
    [...cloudStore.rows.values()].map((r) => ({
      kind: r.kind as UserMailStateItem['kind'],
      itemId: r.item_id,
      payload: r.payload,
      deleted: r.deleted,
      updatedAt: r.updated_at,
    })),
  );
  check(
    'zero-echo idempotency: next sync cycle on both Mac and Linux produces toPushToCloud=[] and toApplyLocally=[] without resurrecting deleted rules',
    steadyMac.status === 'synced' &&
      steadyMac.pushed === 0 &&
      steadyMac.applied === 0 &&
      steadyLinux.status === 'synced' &&
      steadyLinux.pushed === 0 &&
      steadyLinux.applied === 0 &&
      steadyPlanMac.toPushToCloud.length === 0 &&
      steadyPlanMac.toApplyLocally.length === 0 &&
      steadyPlanLinux.toPushToCloud.length === 0 &&
      steadyPlanLinux.toApplyLocally.length === 0 &&
      linuxDb.listMailRules().length === 3 &&
      macDb.listMailRules().length === 3,
    JSON.stringify({ steadyMac, steadyLinux }),
  );

  // 4E. Graceful handling of missing user_mail_state table (42P01 / PGRST205)
  const missing42P01 = createInMemoryMailStateCloud({
    forcedError: { code: '42P01', message: 'relation "public.user_mail_state" does not exist' },
  });
  const missingPgrst = createInMemoryMailStateCloud({
    forcedError: { code: 'PGRST205', message: "Could not find the table 'public.user_mail_state' in the schema cache" },
  });
  const res42 = await syncUserMailStateOnce({
    cloud: missing42P01.client,
    companyId,
    userId,
    bridge: macBridge,
    dispatchEvent: false,
  });
  const resPgrst = await syncUserMailStateOnce({
    cloud: missingPgrst.client,
    companyId,
    userId,
    bridge: macBridge,
    dispatchEvent: false,
  });
  check(
    'syncUserMailStateOnce gracefully returns migration-pending on 42P01 and PGRST205 without throwing',
    res42.status === 'migration-pending' && resPgrst.status === 'migration-pending',
    JSON.stringify({ res42, resPgrst }),
  );

  // 4F. Pre-Migration-4 upgrade backfill exports existing rules, links, and watermarks deterministically
  const v3Dir = join(simRoot, 'v3-legacy');
  mkdirSync(v3Dir, { recursive: true });
  const v3Path = join(v3Dir, 'local.db');
  const rawV3 = new DatabaseSync(v3Path);
  rawV3.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES (1, 'initial_schema', '2026-11-01T00:00:00.000Z');
    INSERT INTO schema_migrations VALUES (2, 'triage_v2_rules_links_watermarks', '2026-11-10T00:00:00.000Z');
    INSERT INTO schema_migrations VALUES (3, 'mail_rules_keep_action', '2026-11-20T00:00:00.000Z');
    CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, provider TEXT NOT NULL, email TEXT NOT NULL, sync_cursor TEXT, updated_at TEXT NOT NULL);
    CREATE TABLE mail_threads (thread_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, subject TEXT NOT NULL, last_date TEXT NOT NULL, linked_project_id TEXT, linked_job_id TEXT, ignored INTEGER NOT NULL DEFAULT 0, triage_status TEXT NOT NULL DEFAULT 'new', last_triaged_date TEXT);
    CREATE TABLE mail_thread_links (thread_id TEXT NOT NULL REFERENCES mail_threads(thread_id) ON DELETE CASCADE, collection TEXT NOT NULL, record_id TEXT NOT NULL, linked_at TEXT NOT NULL, PRIMARY KEY (thread_id, collection, record_id));
    CREATE TABLE mail_messages (message_id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, thread_id TEXT NOT NULL, account_id TEXT NOT NULL, from_addr TEXT NOT NULL, to_addrs_json TEXT NOT NULL, cc_addrs_json TEXT NOT NULL, date TEXT NOT NULL, direction TEXT NOT NULL, snippet TEXT NOT NULL, body_text TEXT NOT NULL, attachments_json TEXT NOT NULL, rfc_message_id TEXT, list_unsubscribe TEXT);
    CREATE TABLE triage_items (id TEXT PRIMARY KEY, status TEXT NOT NULL, proposed_by TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES mail_messages(message_id) ON DELETE CASCADE, source_ref TEXT NOT NULL, kind TEXT NOT NULL, target_json TEXT NOT NULL, payload_json TEXT NOT NULL, rationale TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, bucket TEXT NOT NULL DEFAULT 'action', summary TEXT NOT NULL DEFAULT '');
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE mail_rules (id TEXT PRIMARY KEY, match_type TEXT NOT NULL, match_value TEXT NOT NULL, action TEXT NOT NULL, target_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);

    INSERT INTO mail_rules VALUES ('legacy-r1', 'sender_domain', 'promo.legacy.example', 'ignore', '{}', '2026-11-25T10:00:00.000Z');
    INSERT INTO mail_threads VALUES ('legacy-t1', 'acct-1', 'Legacy triaged', '2026-11-25T11:00:00.000Z', NULL, 'job-legacy', 0, 'triaged', '2026-11-25T11:00:00.000Z');
    INSERT INTO mail_thread_links VALUES ('legacy-t1', 'jobs', 'job-legacy', '2026-11-25T11:05:00.000Z');
  `);
  rawV3.close();

  const upgradedV3 = openLocalDb(v3Path);
  const exp1 = upgradedV3.exportMailSyncState();
  const exp2 = upgradedV3.exportMailSyncState();
  check(
    'v3 -> v4 upgrade deterministically backfills pre-existing rules, links, and watermarks on exportMailSyncState',
    exp1.length === 3 &&
      isDeepStrictEqual(exp1, exp2) &&
      exp1.some((i) => i.kind === 'rule' && i.payload.id === 'legacy-r1') &&
      exp1.some((i) => i.kind === 'thread_link' && i.payload.recordId === 'job-legacy') &&
      exp1.some((i) => i.kind === 'triage_watermark' && i.payload.threadId === 'legacy-t1' && i.payload.triageStatus === 'triaged'),
    JSON.stringify(exp1),
  );
  upgradedV3.close();

  macDb.close();
  linuxDb.close();
} finally {
  rmSync(simRoot, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

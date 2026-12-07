// Tests for the pure per-user mail metadata sync engine (src/core/mail-state-sync.ts).
// Run with: node scripts/agent-test.mjs scripts/mail-state-sync.test.ts
import { isDeepStrictEqual } from 'node:util';
import {
  MAX_MAIL_STATE_ITEM_ID_LENGTH,
  canonicalLinkItemId,
  canonicalRuleItemId,
  canonicalWatermarkItemId,
  mergeMailStateItems,
  sanitizeMailStateItem,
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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);

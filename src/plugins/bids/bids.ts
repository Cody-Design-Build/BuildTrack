// Bid packages: a scope of work on a job sent to subcontractors, the bids that come back, and
// awarding one (or, for a split scope, more than one).
//
// Delivery is by email: the package prints as a PDF for subs, and each invited sub has an Email
// button that opens a ready-to-send message and records the date it went out. Bids come back by
// email too and are entered by hand: a total (required), optional prices per scope item, and
// what's included and excluded.
//
// Awarding a bid creates a Draft bill from that sub for the bid amount, linked to the bid, so it
// can be checked before it's approved to pay. More bills can be made against the same award
// (progress billing), and the package shows awarded vs billed vs paid.
import { addDays, meOf, localIso, money, round2, uid, nextDocNumber, todayYmd } from '../../model';
import { isDoNotUseVendor } from '../../contacts';
import type { Activity } from '../../data';
import type { Bid, BidItem, BidPackage, BidPackageStatus, BidStatus, BidsDb as Db } from './types';
import type { CostEntry } from '../sdk';
import type { RecordChange } from '../../core/history/types';
import type { ChangeToUndo } from '../../core/history/undo';
import { billAmount, billFromAward } from '../../core/money-out/bills';
import { costEntries, scopeGroups } from '../registry';
import { STATUS_TONE } from '../../colors';

export const PACKAGE_STATUS_COLOR: Record<BidPackageStatus, string> = {
  Draft: STATUS_TONE.draft,
  'Out for bid': STATUS_TONE.pending,
  Awarded: STATUS_TONE.done,
  Cancelled: STATUS_TONE.void,
};

export const BID_STATUS_COLOR: Record<BidStatus, string> = {
  Invited: STATUS_TONE.info,
  Received: STATUS_TONE.progress,
  Declined: STATUS_TONE.void,
  Awarded: STATUS_TONE.done,
  'Not selected': STATUS_TONE.void,
};

export const packageLabel = (p: Pick<BidPackage, 'number'>) => `Bid package ${p.number}`;
export const isPackageOpen = (p: Pick<BidPackage, 'status'>) => p.status === 'Draft' || p.status === 'Out for bid';

export const packageBids = (db: Db, packageId: string) => db.bids.filter((b) => b.packageId === packageId);

/** What a bid's status reads as in lists: an invite that hasn't gone out yet is "Not sent". */
export const bidStatusLabel = (b: Bid) => (b.status === 'Invited' && !b.invited ? 'Not sent' : b.status);

/** A bid with a price we can compare: received (or since awarded or not selected) and above zero. */
export const isPriced = (b: Bid) => (b.status === 'Received' || b.status === 'Awarded' || b.status === 'Not selected') && b.amount > 0;

/** A package at a glance: who's bidding, the low bid, what's been awarded, billed and paid. */
export function packageSummary(db: Db, p: BidPackage) {
  const bids = packageBids(db, p.id);
  const priced = bids.filter(isPriced);
  const low = priced.reduce<Bid | null>((m, b) => (!m || b.amount < m.amount ? b : m), null);
  const awarded = bids.filter((b) => b.status === 'Awarded');
  const awardIds = new Set(awarded.map((b) => b.id));
  const bills = db.bills.filter((b) => b.bidId && awardIds.has(b.bidId) && b.status !== 'Void');
  const approvedBills = bills.filter((b) => b.status === 'Open' || b.status === 'Paid');
  const paid = db.payments.filter((x) => x.billId && bills.some((b) => b.id === x.billId)).reduce((s, x) => s + x.amount, 0);
  return {
    bids,
    priced,
    invited: bids.filter((b) => b.invited).length,
    notSent: bids.filter((b) => b.status === 'Invited' && !b.invited).length,
    received: priced.length,
    waiting: bids.filter((b) => b.status === 'Invited' && b.invited).length,
    low,
    awarded,
    awardedTotal: round2(awarded.reduce((s, b) => s + b.amount, 0)),
    bills,
    billed: round2(approvedBills.reduce((s, b) => s + billAmount(b), 0)),
    paid: round2(paid),
    budget: budgetForCode(db, p.jobId, p.costCodeId),
  };
}

export const nextPackageNumber = (db: Db, jobId: string) => nextDocNumber(db.bidPackages, jobId);

function logPackage(d: Db, p: BidPackage, what: string, extra: Partial<Activity> = {}): Activity {
  const job = d.jobs.find((j) => j.id === p.jobId);
  const me = meOf(d)?.name ?? 'You';
  return {
    id: uid('a'),
    date: localIso(),
    partyId: '',
    jobId: p.jobId,
    title: p.title || packageLabel(p),
    doc: packageLabel(p),
    amount: 0,
    text: `${what} by ${me}${job ? ` on ${job.name}` : ''}`,
    color: what === 'Created' ? STATUS_TONE.draft : PACKAGE_STATUS_COLOR[p.status],
    bidPackageId: p.id,
    ...extra,
  };
}

const vendorName = (d: Db, id: string) => d.accounts.find((a) => a.id === id)?.name ?? 'a vendor';

const putPackage = (d: Db, p: BidPackage): Db => ({ ...d, bidPackages: d.bidPackages.map((x) => (x.id === p.id ? p : x)) });
const putBid = (d: Db, b: Bid): Db => ({ ...d, bids: d.bids.map((x) => (x.id === b.id ? b : x)) });
const withStatus = (p: BidPackage, status: BidPackageStatus): BidPackage => ({ ...p, status, updated: localIso(), statusDates: { ...p.statusDates, [status]: localIso() } });

/** A new draft package on a job, due back in two weeks. */
export function createPackage(d: Db, jobId: string, id = uid('bp'), init: Partial<BidPackage> = {}): Db {
  const t = localIso();
  const p: BidPackage = {
    id, jobId, number: nextPackageNumber(d, jobId), title: '', costCodeId: '', status: 'Draft', due: addDays(t.slice(0, 10), 14),
    scope: '', items: [], attachments: [], created: t, updated: t, ...init,
  };
  const next = { ...d, bidPackages: [...d.bidPackages, p] };
  return { ...next, activity: [...next.activity, logPackage(next, p, 'Created')] };
}

/** Edits a package's scope while it's a draft or out for bid. Attachments can change any time. */
export function editPackage(d: Db, id: string, fn: (p: BidPackage) => Partial<BidPackage>): Db {
  const p = d.bidPackages.find((x) => x.id === id);
  if (!p) return d;
  const patch = fn(p);
  if (!isPackageOpen(p)) {
    if (!patch.attachments) return d;
    return putPackage(d, { ...p, attachments: patch.attachments, updated: localIso() });
  }
  return putPackage(d, { ...p, ...patch, updated: localIso() });
}

export function deletePackage(d: Db, id: string): Db {
  const p = d.bidPackages.find((x) => x.id === id);
  if (!p || p.status !== 'Draft') return d;
  return { ...d, bidPackages: d.bidPackages.filter((x) => x.id !== id), bids: d.bids.filter((b) => b.packageId !== id) };
}

/** Copies budget lines (scope/v1) into the package as scope items (quantities and units, never prices). */
export function importItems(d: Db, packageId: string, lineIds: string[]): Db {
  const p = d.bidPackages.find((x) => x.id === packageId);
  if (!p) return d;
  const lines = scopeGroups(d, p.jobId).flatMap((g) => g.lines).filter((l) => lineIds.includes(l.id));
  const items: BidItem[] = lines.map((l) => ({
    id: uid('bi'),
    description: l.description ? `${l.name} — ${l.description}` : l.name,
    quantity: l.quantity,
    unit: l.unit,
    budgetLineId: l.id,
  }));
  return editPackage(d, packageId, (p) => ({ items: [...p.items, ...items], costCodeId: p.costCodeId || lines[0]?.costCodeId || '' }));
}

const NO_PACKAGE = 'That bid package no longer exists.';
const NO_BID = 'That bid no longer exists.';

/** Why these subs can't be invited ('' when they can): only open packages take invites, only subs not on it yet, and never Do Not Use vendors. */
export function whyNotInvite(d: Db, packageId: string, vendorIds: string[]): string {
  const p = d.bidPackages.find((x) => x.id === packageId);
  if (!p) return NO_PACKAGE;
  if (!isPackageOpen(p)) return `${packageLabel(p)} is ${p.status}; only open packages take new invites.`;
  const have = new Set(packageBids(d, packageId).map((b) => b.vendorId));
  const fresh = vendorIds.filter((v) => !have.has(v));
  if (!fresh.length) return 'Those subcontractors are already invited.';
  const blocked = fresh
    .map((id) => d.accounts.find((a) => a.id === id))
    .filter((a): a is NonNullable<typeof a> => !!a && isDoNotUseVendor(a));
  if (blocked.length) {
    return `Can't invite ${blocked.map((a) => a.name).join(', ')}: marked Do Not Use.`;
  }
  return '';
}

/** Adds subs to a package's invite list (not sent yet). Subs already on it are skipped. */
export function inviteVendors(d: Db, packageId: string, vendorIds: string[]): Db {
  if (whyNotInvite(d, packageId, vendorIds)) return d;
  const p = d.bidPackages.find((x) => x.id === packageId)!;
  const have = new Set(packageBids(d, packageId).map((b) => b.vendorId));
  const added: Bid[] = vendorIds.filter((v) => !have.has(v)).map((vendorId) => ({
    id: uid('bid'), packageId, jobId: p.jobId, vendorId, status: 'Invited', invited: '', received: '', amount: 0, itemPrices: {},
    inclusions: '', exclusions: '', notes: '', validUntil: '', attachments: [],
  }));
  return { ...d, bids: [...d.bids, ...added] };
}

/** Takes a sub off the invite list. Not for an awarded bid. */
export function removeBid(d: Db, bidId: string): Db {
  const b = d.bids.find((x) => x.id === bidId);
  if (!b || b.status === 'Awarded') return d;
  return { ...d, bids: d.bids.filter((x) => x.id !== bidId) };
}

/** Why the package can't be marked sent to these bids ('' when it can): it's open and one of them hasn't been sent it yet. */
export function whyNotMarkSent(d: Db, packageId: string, bidIds: string[]): string {
  const p = d.bidPackages.find((x) => x.id === packageId);
  if (!p) return NO_PACKAGE;
  if (!isPackageOpen(p)) return `${packageLabel(p)} is ${p.status}; only open packages go out to subcontractors.`;
  const waiting = packageBids(d, packageId).some((b) => bidIds.includes(b.id) && !b.invited);
  return waiting ? '' : 'Nothing to mark: no invited subcontractor is waiting to be sent this package.';
}

/** Records that the package went out to these subs today (or on `date`); the package is then Out for bid. */
export function markSent(d: Db, packageId: string, bidIds: string[], date = todayYmd()): Db {
  if (whyNotMarkSent(d, packageId, bidIds)) return d;
  let p = d.bidPackages.find((x) => x.id === packageId)!;
  let next: Db = { ...d, bids: d.bids.map((b) => (bidIds.includes(b.id) && b.packageId === packageId && !b.invited ? { ...b, invited: date } : b)) };
  const names = bidIds.map((id) => d.bids.find((b) => b.id === id)).filter((b): b is Bid => !!b && !b.invited).map((b) => vendorName(d, b.vendorId));
  if (p.status === 'Draft') {
    p = withStatus(p, 'Out for bid');
    next = putPackage(next, p);
  }
  if (!names.length) return next;
  return { ...next, activity: [...next.activity, logPackage(next, p, `Sent to ${names.join(', ')}`)] };
}

/**
 * A document package marked as sent to `vendorIds` (src/core/documents/sent.ts), by the rules above:
 * vendors not on the package yet are invited (whyNotInvite), then each vendor not yet sent it is
 * marked sent (whyNotMarkSent), and a draft goes Out for bid. Vendors sent it already are left as
 * they are, so a package sent to all of them changes nothing. Returns the bids to mark, or why not.
 */
function sendToVendors(d: Db, packageId: string, vendorIds: string[]): { d: Db; bidIds: string[] } | string {
  if (!d.bidPackages.some((p) => p.id === packageId)) return NO_PACKAGE;
  if (!vendorIds.length) return 'Choose the subcontractors it goes to.';
  const have = new Set(packageBids(d, packageId).map((b) => b.vendorId));
  const fresh = vendorIds.filter((v) => !have.has(v));
  if (fresh.length) {
    const why = whyNotInvite(d, packageId, fresh);
    if (why) return why;
    d = inviteVendors(d, packageId, fresh);
  }
  const bidIds = packageBids(d, packageId).filter((b) => vendorIds.includes(b.vendorId) && !b.invited).map((b) => b.id);
  if (!bidIds.length) return { d, bidIds };
  return whyNotMarkSent(d, packageId, bidIds) || { d, bidIds };
}

/** Why the package can't be marked as sent to these vendors, in Bids' own words ('' when it can). */
export function whyNotSendToVendors(d: Db, packageId: string, vendorIds: string[]): string {
  const r = sendToVendors(d, packageId, vendorIds);
  return typeof r === 'string' ? r : '';
}

/** Invites the vendors not on the package yet and marks it sent to each that hadn't been sent it, on `date`. */
export function sendToVendorsOn(d: Db, packageId: string, vendorIds: string[], date: string): Db {
  const r = sendToVendors(d, packageId, vendorIds);
  if (typeof r === 'string') return d;
  return r.bidIds.length ? markSent(r.d, packageId, r.bidIds, date) : d;
}

/** Who a package usually goes to: the invited vendors not sent it yet, else every vendor on it. */
export function vendorsToSend(d: Db, packageId: string): string[] {
  const bids = packageBids(d, packageId).filter((b) => b.vendorId);
  const waiting = bids.filter((b) => !b.invited);
  return (waiting.length ? waiting : bids).map((b) => b.vendorId);
}

/** Edits a sub's bid (amount, item prices, inclusions, notes, attachments…). */
export function editBid(d: Db, bidId: string, fn: (b: Bid) => Partial<Bid>): Db {
  const b = d.bids.find((x) => x.id === bidId);
  if (!b) return d;
  const patch = fn(b);
  if (patch.amount !== undefined) patch.amount = round2(Number(patch.amount) || 0);
  return putBid(d, { ...b, ...patch });
}

/** A bid's total: the amount given, else the sum of its item prices. */
export const bidTotal = (bid: Pick<Bid, 'amount' | 'itemPrices'>) =>
  round2(bid.amount || Object.values(bid.itemPrices).reduce((s, n) => s + (Number(n) || 0), 0));

/** Why a sub's price can't be recorded ('' when it can): not once awarded, and only a total above zero. */
export function whyNotRecordBid(d: Db, bidId: string, bid: Pick<Bid, 'amount' | 'itemPrices'>): string {
  const b = d.bids.find((x) => x.id === bidId);
  if (!b || !d.bidPackages.some((x) => x.id === b.packageId)) return NO_BID;
  if (b.status === 'Awarded') return 'That bid has been awarded and can no longer change.';
  if (!(bidTotal(bid) > 0)) return 'A bid needs a total above zero (or item prices that add up to one).';
  return '';
}

/** Records a sub's price as received. If only item prices are given, the total is their sum. */
export function recordBid(d: Db, bidId: string, bid: Pick<Bid, 'amount' | 'itemPrices' | 'inclusions' | 'exclusions' | 'notes' | 'validUntil' | 'received'>): Db {
  if (whyNotRecordBid(d, bidId, bid)) return d;
  const b = d.bids.find((x) => x.id === bidId)!;
  const p = d.bidPackages.find((x) => x.id === b.packageId)!;
  const amount = bidTotal(bid);
  let next = putBid(d, { ...b, ...bid, amount, status: b.status === 'Not selected' ? 'Not selected' : 'Received', invited: b.invited || bid.received });
  if (p.status === 'Draft') next = putPackage(next, withStatus(p, 'Out for bid'));
  const pk = next.bidPackages.find((x) => x.id === p.id)!;
  return { ...next, activity: [...next.activity, logPackage(next, pk, `Bid of ${money(amount)} received from ${vendorName(d, b.vendorId)}`, { partyId: b.vendorId, amount: Math.round(amount) })] };
}

/** Why a sub can't be marked as declining ('' when they can): not once awarded. */
export function whyNotDecline(d: Db, bidId: string): string {
  const b = d.bids.find((x) => x.id === bidId);
  if (!b || !d.bidPackages.some((x) => x.id === b.packageId)) return NO_BID;
  return b.status === 'Awarded' ? "An awarded bid can't be declined." : '';
}

export function declineBid(d: Db, bidId: string): Db {
  if (whyNotDecline(d, bidId)) return d;
  const b = d.bids.find((x) => x.id === bidId)!;
  const p = d.bidPackages.find((x) => x.id === b.packageId)!;
  const next = putBid(d, { ...b, status: 'Declined' });
  return { ...next, activity: [...next.activity, logPackage(next, p, `${vendorName(d, b.vendorId)} declined to bid`, { partyId: b.vendorId })] };
}

/** Why a bid can't be awarded ('' when it can): it needs a price, isn't awarded yet, and its package isn't cancelled. */
export function whyNotAward(d: Db, bidId: string): string {
  const b = d.bids.find((x) => x.id === bidId);
  const p = b && d.bidPackages.find((x) => x.id === b.packageId);
  if (!b || !p) return NO_BID;
  if (b.status === 'Awarded') return 'That bid is already awarded.';
  if (p.status === 'Cancelled') return `${packageLabel(p)} is cancelled.`;
  if (!(b.amount > 0)) return 'That bid has no price yet.';
  return '';
}

/**
 * Awards a bid: the bid becomes Awarded, the package Awarded, and a Draft bill is created from
 * the sub for the bid amount (one line per priced scope item, else one line), coded to the
 * package's cost code. With `othersNotSelected`, every other priced bid is marked Not selected.
 */
export function awardBid(d: Db, bidId: string, othersNotSelected: boolean, billId = uid('bill')): Db {
  if (whyNotAward(d, bidId)) return d;
  const b = d.bids.find((x) => x.id === bidId)!;
  const p = d.bidPackages.find((x) => x.id === b.packageId)!;
  const today = todayYmd();
  const priced = p.items.filter((i) => (b.itemPrices[i.id] ?? 0) !== 0);
  const itemSum = round2(priced.reduce((s, i) => s + b.itemPrices[i.id], 0));
  const lines = priced.length && Math.abs(itemSum - b.amount) < 0.01
    ? priced.map((i) => ({ id: uid('bl'), description: i.description, costCodeId: p.costCodeId, amount: b.itemPrices[i.id] }))
    : [{ id: uid('bl'), description: p.title || packageLabel(p), costCodeId: p.costCodeId, amount: b.amount }];
  let next: Db = {
    ...d,
    bids: d.bids.map((x) => {
      if (x.id === b.id) return { ...x, status: 'Awarded' as const, awarded: today };
      if (othersNotSelected && x.packageId === p.id && x.status === 'Received') return { ...x, status: 'Not selected' as const };
      return x;
    }),
  };
  const pk = p.status === 'Awarded' ? p : withStatus(p, 'Awarded');
  next = putPackage(next, pk);
  next = { ...next, activity: [...next.activity, logPackage(next, pk, `Awarded to ${vendorName(d, b.vendorId)} for ${money(b.amount)}`, { partyId: b.vendorId, amount: Math.round(b.amount) })] };
  return billFromAward(next, {
    jobId: p.jobId, vendorId: b.vendorId, bidId: b.id, title: p.title || packageLabel(p), costCodeId: p.costCodeId, lines,
    notes: `From ${vendorName(d, b.vendorId)}'s awarded bid on ${packageLabel(p)}. Adjust it to match their invoice before approving it to pay (e.g. for a progress bill).`,
  }, billId, 'Created from an awarded bid');
}

/** Bills made against an award that still matter (not void). */
export const awardBills = (db: Db, bidId: string) => db.bills.filter((x) => x.bidId === bidId && x.status !== 'Void');

/** Whether an award can be undone: only while its bills are all still drafts. */
export const canUnaward = (db: Db, bidId: string) => awardBills(db, bidId).every((x) => x.status === 'Draft');

/**
 * Undoes an award: deletes its draft bills and puts the bid back to Received. If nothing on the
 * package is awarded any more, the package goes back out for bid and Not selected bids are
 * back in the running.
 */
export function unawardBid(d: Db, bidId: string): Db {
  const b = d.bids.find((x) => x.id === bidId);
  const p = b && d.bidPackages.find((x) => x.id === b.packageId);
  if (!b || !p || b.status !== 'Awarded' || !canUnaward(d, bidId)) return d;
  const drop = new Set(d.bills.filter((x) => x.bidId === bidId).map((x) => x.id));
  let next: Db = { ...d, bills: d.bills.filter((x) => !drop.has(x.id)), bids: d.bids.map((x) => (x.id === bidId ? { ...x, status: 'Received' as const, awarded: undefined } : x)) };
  const stillAwarded = next.bids.some((x) => x.packageId === p.id && x.status === 'Awarded');
  let pk = p;
  if (!stillAwarded) {
    pk = withStatus(p, 'Out for bid');
    next = putPackage(next, pk);
    next = { ...next, bids: next.bids.map((x) => (x.packageId === p.id && x.status === 'Not selected' ? { ...x, status: 'Received' as const } : x)) };
  }
  return { ...next, activity: [...next.activity, logPackage(next, pk, `Award to ${vendorName(d, b.vendorId)} undone`, { partyId: b.vendorId })] };
}

/** The bids a change awarded (or, read from an undo's restored records, the awards it takes back). */
const awardedIn = (records: RecordChange[]) =>
  records.filter((r) => r.collection === 'bids' && (r.after as Bid | null)?.status === 'Awarded' && (r.before as Bid | null)?.status !== 'Awarded').map((r) => r.recordId);

/** Undoing an award unawards it: refused once its bill is approved, as the Undo award button is (canUnaward). */
export function whyNotUndoAward(d: Db, change: ChangeToUndo): string {
  return awardedIn(change.records).some((id) => !canUnaward(d, id)) ? 'Its bill has been approved, so this award can no longer be undone. Void or change the bill instead.' : '';
}

/** After an undo takes an award back, its draft bills go with it, as unawardBid does, even one edited since. */
export function dropUnawardedBills(d: Db, restored: RecordChange[]): Db {
  const gone = new Set(awardedIn(restored).filter((id) => d.bids.find((b) => b.id === id)?.status !== 'Awarded'));
  if (!gone.size) return d;
  return { ...d, bills: d.bills.filter((x) => !(x.bidId && gone.has(x.bidId) && x.status === 'Draft')) };
}

export function cancelPackage(d: Db, id: string): Db {
  const p = d.bidPackages.find((x) => x.id === id);
  if (!p || !isPackageOpen(p)) return d;
  const pk = withStatus(p, 'Cancelled');
  const next = putPackage(d, pk);
  return { ...next, activity: [...next.activity, logPackage(next, pk, 'Cancelled')] };
}

export function reopenPackage(d: Db, id: string): Db {
  const p = d.bidPackages.find((x) => x.id === id);
  if (!p || p.status !== 'Cancelled') return d;
  const pk = withStatus(p, packageBids(d, id).some((b) => b.invited) ? 'Out for bid' : 'Draft');
  const next = putPackage(d, pk);
  return { ...next, activity: [...next.activity, logPackage(next, pk, 'Reopened')] };
}

/** Where to email a sub: the account's email, else its main contact's. */
export function vendorEmail(db: Db, vendorId: string) {
  const a = db.accounts.find((x) => x.id === vendorId);
  if (a?.email) return a.email;
  const members = db.memberships.filter((m) => m.accountId === vendorId).sort((x, y) => Number(y.primary) - Number(x.primary));
  for (const m of members) {
    const person = db.people.find((x) => x.id === m.personId);
    if (person?.email) return person.email;
  }
  return '';
}

const longDate = (ymd: string) => (ymd ? new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) : '');

/** The invitation email for one sub, ready to open in their mail app. Attach the PDF and files yourself. */
export function inviteEmail(db: Db, p: BidPackage, vendorId: string) {
  const job = db.jobs.find((j) => j.id === p.jobId);
  const vendor = db.accounts.find((a) => a.id === vendorId);
  const me = meOf(db)?.name ?? '';
  const subject = `Bid request: ${p.title || packageLabel(p)}${job ? ` — ${job.name}` : ''}`;
  const lines = [
    `Hi${vendor ? ` ${vendor.name}` : ''},`,
    '',
    `We'd like your bid on ${p.title || 'the scope below'}${job ? ` at ${job.address || job.name}` : ''}.`,
    '',
    p.scope.trim(),
    ...(p.items.length ? ['', 'Scope items:', ...p.items.map((i) => `- ${i.description}${i.quantity && i.unit !== 'lump' ? ` (${i.quantity} ${i.unit})` : ''}`)] : []),
    '',
    `Please send your price${p.due ? ` by ${longDate(p.due)}` : ''}, with a total and, if you can, a price for each item, plus what's included and excluded.`,
    'The bid package and plans are attached.',
    '',
    'Thanks,',
    me,
    db.companyName,
  ];
  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  const to = vendorEmail(db, vendorId);
  return { to, subject, body, href: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` };
}

/** What the job budgeted for one cost code, from the costs/v1 contract (0 if nothing provides it). */
export function budgetForCode(db: Db, jobId: string, costCodeId: string) {
  if (!costCodeId) return 0;
  const total = costEntries(db, jobId).filter((e) => e.kind === 'budget' && e.costCodeId === costCodeId).reduce((s, e) => s + e.amount, 0);
  return round2(total);
}

/** costs/v1: each awarded bid is money committed against its package's cost code. */
export function bidCostEntries(db: Db, jobId?: string): CostEntry[] {
  const packages = new Map(db.bidPackages.filter((p) => !jobId || p.jobId === jobId).map((p) => [p.id, p] as const));
  return db.bids.flatMap((b) => {
    const p = packages.get(b.packageId);
    if (!p || b.status !== 'Awarded') return [];
    const vendor = db.accounts.find((a) => a.id === b.vendorId)?.name;
    return [{
      jobId: p.jobId, costCodeId: p.costCodeId, kind: 'committed' as const, amount: b.amount, vendorId: b.vendorId, date: b.awarded?.slice(0, 10),
      label: `Awarded bid · ${p.title || packageLabel(p)}${vendor ? ` · ${vendor}` : ''}`,
      source: { plugin: 'buildtrack.bids', id: b.id, href: `/bids/${p.id}` },
    }];
  });
}

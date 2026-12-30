// Marking a package as sent (src/core/documents/sent.ts, src/plugins/documents/packages.ts
// sendPackage, snapshot.ts, and the Documents plugin's undo hooks): each document moves by its own
// kind's rule (a draft proposal to Sent, a sent one stays, a bill never changes, an invoice that
// bills nothing refuses in its own words), a bid package to two vendors makes two copies and goes
// Out for bid, the snapshot keeps what was sent after a later edit, a sent package refuses edits,
// and one undo takes the send back unless the proposal was approved since.
//
// Run with `npm run test:documents` (bundled by scripts/agent-test.mjs).
import { seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { dataSources } from '../src/core/documents/data';
import { documentRefs } from '../src/core/documents/kinds';
import { standardLayouts } from '../src/core/documents/package';
import { budgetDocument } from '../src/core/documents/budget';
import { DEFAULT_DISPLAY } from '../src/core/money-in/types';
import { approveBudget } from '../src/core/money-in/budgets';
import { whyNotInvoiceStatus } from '../src/core/money-in/invoices';
import { diffRecords, type AnyDb } from '../src/records';
import { describeChange, recordChanges } from '../src/core/history/describe';
import { givenDescription } from '../src/core/history/described';
import { changeToUndo, planUndo, type UndoActor } from '../src/core/history/undo';
import type { ResolvedEntry } from '../src/core/history/source';
import { STANDARD } from '../src/documents/standard';
import type { StoredFile } from '../src/data';
import { partyName } from '../src/model';
import {
  addPart, customize, deletePackage, movePart, newPackage, removePart, sendPackage, setRecipients,
  whyNotAddPart, whyNotDeletePackage, whyNotMovePart, whyNotRemovePart, whyNotSend, whyNotSetRecipients, type PackageContext,
} from '../src/plugins/documents/packages';
import { drawSnapshot, makeSnapshot, readSnapshot } from '../src/plugins/documents/snapshot';
import type { DocumentsDb, PackageSent } from '../src/plugins/documents/types';

let failed = 0;
function check(what: string, ok: unknown, detail: unknown = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

const db = seed() as DocumentsDb;
const kinds = PLUGIN_BASES.flatMap((p) => p.documentKinds ?? []);
const ctx: PackageContext = { kinds, sources: dataSources(PLUGIN_BASES), files: [] };
const at = '2026-11-29T12:00:00.000Z';
const ref = (kind: string, id: string) => documentRefs(db, kinds, { kind }).find((r) => r.id === id)!;
const json = (fileId: string): StoredFile => ({ fileId, name: 'snapshot.json', type: 'application/json', size: 10, uploaded: at });
const sentAs = (copies: PackageSent['copies'], snapshot = json('fsnap')): PackageSent => ({ at, by: 'u1', bundle: 'standard', copies, snapshot });
const pkgOf = (d: DocumentsDb, id: string) => d.packages.find((p) => p.id === id)!;
/** A draft package about a document, from a layout or of the document alone, then sent to its recipients. */
const draftOf = (kind: string, id: string, pkgId: string, layout?: string) => customize(db, ctx, ref(kind, id), layout ? standardLayouts()[layout] : undefined, pkgId, at);
const send = (d: DocumentsDb, pkgId: string) => sendPackage(d, ctx, pkgId, sentAs(pkgOf(d, pkgId).to.map((to) => ({ to }))));

// ---- each kind by its own rule ----
const proposalDraft = draftOf('proposal', 'bud-j2', 'pk-p', 'proposal-contract');
const sent = send(proposalDraft, 'pk-p');
{
  const draft = proposalDraft.budgets.find(b => b.id === 'bud-j2')!;
  const review = budgetDocument(proposalDraft, draft);
  const locked = budgetDocument(sent, sent.budgets.find(b => b.id === draft.id)!);
  check('a review proposal stays unsigned when marked sent', !review.stamp && !review.signatures && !review.closing && !locked.signatures && !locked.closing);
  const signable = { ...draft, display: { ...DEFAULT_DISPLAY, proposalSignatures: true } };
  const enabled = { ...proposalDraft, budgets: proposalDraft.budgets.map(b => b.id === draft.id ? signable : b) };
  const standalone = budgetDocument(enabled, signable);
  check('opt-in adds both the acceptance sentence and signature lines', standalone.signatures?.length === 4 && !!standalone.closing);
  const packet = makeSnapshot(enabled, ctx, pkgOf(enabled, 'pk-p'), STANDARD);
  const pages = drawSnapshot(packet, 'c6', STANDARD).map(p => p.drawn && 'body' in p.drawn ? p.drawn.body : '');
  check('the frozen packet signs only on the agreement', !pages[1].includes('By signing below') && !pages[1].includes('bd-sign-grid') && pages[2].includes('bd-sign-grid'));
  check('legacy locked proposals retain signature lines', !!budgetDocument(db, { ...draft, status: 'Sent', display: undefined }).signatures);
  check('change orders can toggle acceptance', !budgetDocument(db, { ...draft, kind: 'Change Order', display:{...DEFAULT_DISPLAY,proposalSignatures:false} }).signatures && !!budgetDocument(db, { ...signable, kind: 'Change Order' }).signatures);
}

{
  check('a draft proposal moves to Sent', sent.budgets.find((b) => b.id === 'bud-j2')?.status === 'Sent', sent.budgets.find((b) => b.id === 'bud-j2')?.status);
  const pkg = pkgOf(sent, 'pk-p');
  check('… and the package is Sent, keeping who, when, the copies and the snapshot', pkg.status === 'Sent' && pkg.sent?.by === 'u1' && pkg.sent.copies.length === 1 && pkg.sent.copies[0].to === 'c6' && pkg.sent.snapshot.fileId === 'fsnap', pkg);
  check('… in one change named for history: "Sent 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1 to <party>"', givenDescription(sent) === `Sent 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1 to ${partyName(db, 'c6')}`, givenDescription(sent));
  const already = send(draftOf('proposal', 'd3', 'pk-s'), 'pk-s');
  check('a sent proposal stays Sent, and the package is still marked', already.budgets.find((b) => b.id === 'd3') === db.budgets.find((b) => b.id === 'd3') && pkgOf(already, 'pk-s').status === 'Sent');
  const bill = send(draftOf('bill', 'bill-j12-3', 'pk-b'), 'pk-b');
  check("a bill's status never changes, and the package is still marked", bill.bills.find((b) => b.id === 'bill-j12-3') === db.bills.find((b) => b.id === 'bill-j12-3') && pkgOf(bill, 'pk-b').status === 'Sent', bill.bills.find((b) => b.id === 'bill-j12-3')?.status);
}

// ---- an invoice that bills nothing ----
{
  const inv = db.invoices.find((i) => i.id === 'inv-j12-3')!;
  const empty = { ...db, invoices: [...db.invoices, { ...inv, id: 'inv-empty', number: '12-9', progress: {} }] } as DocumentsDb;
  const words = whyNotInvoiceStatus(empty, 'inv-empty', 'Sent');
  const drafted = customize(empty, ctx, documentRefs(empty, kinds, { kind: 'invoice' }).find((r) => r.id === 'inv-empty')!, undefined, 'pk-i', at);
  const why = whyNotSend(drafted, ctx, pkgOf(drafted, 'pk-i'));
  check("an invoice that bills nothing refuses, in whyNotInvoiceStatus's words", !!words && why === words, { why, words });
  check('… and nothing is saved', send(drafted, 'pk-i') === drafted);
  const billing = send(draftOf('invoice', 'inv-j12-3', 'pk-i2'), 'pk-i2');
  const moved = billing.invoices.find((i) => i.id === 'inv-j12-3')!;
  check("a draft invoice that bills something moves to Sent by its own rule, freezing what was billed before", moved.status === 'Sent' && !!moved.billedFrom, moved.status);
}

// ---- a bid package to two vendors ----
{
  const bid = newPackage(db, ctx, { id: 'pk-bid', jobId: 'j7', about: { kind: 'bid-package', id: 'bp-j7-3' }, by: 'u1', at });
  check("a bid package's draft goes to its invited vendors by default", pkgOf(bid, 'pk-bid').to.join() === 'v3,v8', pkgOf(bid, 'pk-bid').to);
  const withPart = addPart(bid, ctx, 'pk-bid', { document: 'this' });
  const snap = makeSnapshot(withPart, ctx, pkgOf(withPart, 'pk-bid'), STANDARD);
  check('… its snapshot makes one copy per vendor, each with its own merge fields (party = that vendor)', snap.copies.length === 2
    && snap.copies.map((c) => (c.fields as { party: { name: string } }).party.name).join() === ['v3', 'v8'].map((v) => db.accounts.find((a) => a.id === v)?.name).join(), snap.copies.map((c) => (c.fields as { party: unknown }).party));
  const out = send(withPart, 'pk-bid');
  const bids = out.bids.filter((b) => b.packageId === 'bp-j7-3');
  check('marking it sent makes two copies', pkgOf(out, 'pk-bid').sent?.copies.length === 2);
  check('… marks both bids invited (sent) by Bids\' rule', bids.length === 2 && bids.every((b) => b.invited === '2026-11-29'), bids.map((b) => b.invited));
  check('… and moves the bid package to Out for bid', out.bidPackages.find((p) => p.id === 'bp-j7-3')?.status === 'Out for bid');
  const third = db.accounts.find((a) => !['v3', 'v8'].includes(a.id) && a.id.startsWith('v'))!;
  const more = send(setRecipients(withPart, 'pk-bid', ['v3', third.id], at), 'pk-bid');
  check('a vendor not invited yet is invited and marked sent', more.bids.some((b) => b.packageId === 'bp-j7-3' && b.vendorId === third.id && b.invited === '2026-11-29'));
}

// ---- the snapshot keeps what was sent ----
{
  const pkg = pkgOf(proposalDraft, 'pk-p');
  const snapshot = readSnapshot(JSON.stringify(makeSnapshot(proposalDraft, ctx, pkg, STANDARD)));
  if (typeof snapshot === 'string') check('the snapshot reads back', false, snapshot);
  else {
    const old = db.jobs.find((j) => j.id === 'j2')!.address;
    const edited = { ...sent, jobs: sent.jobs.map((j) => (j.id === 'j2' ? { ...j, address: '99 Changed Road' } : j)) };
    const drawn = drawSnapshot(snapshot, 'c6', STANDARD).map((p) => (p.drawn && 'body' in p.drawn ? p.drawn.body : '')).join('');
    check("after a later edit to the job's address, the sent package's snapshot still holds the old one", !!old && drawn.includes(old) && !drawn.includes('99 Changed Road') && edited.jobs.some((j) => j.address === '99 Changed Road'), old);
    check('… and draws every part: the cover letter, the proposal and the agreement', drawSnapshot(snapshot, 'c6', STANDARD).every((p) => p.drawn), drawSnapshot(snapshot, 'c6', STANDARD).map((p) => p.warnings));
  }
}

// ---- a sent package refuses every edit ----
{
  const partId = sent.packageParts.find((p) => p.packageId === 'pk-p')!.id;
  check('a sent package refuses addPart', whyNotAddPart(sent, ctx, 'pk-p', { data: 'job_summary' }).includes('was sent') && addPart(sent, ctx, 'pk-p', { data: 'job_summary' }) === sent);
  check('… removePart, movePart and setRecipients', !!whyNotRemovePart(sent, partId) && removePart(sent, ctx, partId) === sent && !!whyNotMovePart(sent, partId, 1) && movePart(sent, partId, 1) === sent
    && !!whyNotSetRecipients(sent, 'pk-p', ['c6']) && setRecipients(sent, 'pk-p', ['c6'], at) === sent);
  check('… and delete', !!whyNotDeletePackage(sent, 'pk-p') && deletePackage(sent, 'pk-p') === sent);
  check('… and being sent again', whyNotSend(sent, ctx, pkgOf(sent, 'pk-p')).includes('was sent') && send(sent, 'pk-p') === sent);
  const nobody = setRecipients(proposalDraft, 'pk-p', [], at);
  check('a draft going to nobody can\'t be marked as sent', whyNotSend(nobody, ctx, pkgOf(nobody, 'pk-p')).startsWith('Choose who'));
}

// ---- undo ----
{
  let seq = 1;
  const owner: UndoActor = { memberId: 'someone-else', accountId: 'u-boss', admin: true };
  const changeOf = (prev: DocumentsDb, next: DocumentsDb) => {
    const [a, b] = [prev as unknown as AnyDb, next as unknown as AnyDb];
    const c = diffRecords(a, b, new Map(), 't');
    const description = givenDescription(next) ?? describeChange(a, b, c);
    const rows: ResolvedEntry[] = recordChanges(a, c).map((r) => ({ ...r, seq: seq++, at, by: 'u-dana', clientId: null, changeId: 'c-send', description, context: null, who: { memberId: 'u1', name: 'Dana Cole' }, via: { kind: 'person' as const } }));
    return changeToUndo(rows, next)!;
  };
  const change = changeOf(proposalDraft, sent);
  check('the send is one change, described as sent', change.description.startsWith('Sent 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1 to '), change.description);
  const plan = planUndo(sent, change, owner, { skipConflicts: false });
  const back = plan.next as DocumentsDb;
  check('undoing the send returns the package and the proposal to Draft', !plan.refused && !plan.conflicts.length && pkgOf(back, 'pk-p').status === 'Draft' && !pkgOf(back, 'pk-p').sent && back.budgets.find((b) => b.id === 'bud-j2')?.status === 'Draft', plan.refused || plan.conflicts);
  const approved = approveBudget(sent, 'bud-j2', { signedBy: 'Maya Harper', date: '2026-11-30' }) as DocumentsDb;
  const refused = planUndo(approved, change, owner, { skipConflicts: true });
  check('it is refused once the proposal is approved', refused.refused === "Proposal 2-1 is Approved now, so marking 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1 as sent can't be undone." && refused.next === approved, refused.refused);
  // a one-click send (the package made and sent in one change) undoes to no package at all
  const oneClick = send(customize(db, ctx, ref('proposal', 'bud-j2'), undefined, 'pk-one', at, 'Proposal 2-1'), 'pk-one');
  const undone = planUndo(oneClick, changeOf(db, oneClick), owner, { skipConflicts: false }).next as DocumentsDb;
  check('undoing a one-click send removes the package it made and returns the proposal to Draft', !undone.packages.some((p) => p.id === 'pk-one') && undone.budgets.find((b) => b.id === 'bud-j2')?.status === 'Draft');
  // with the package left alone (in conflict), afterUndo still returns it to Draft
  const partial = PLUGIN_BASES.find((p) => p.id === 'buildtrack.documents')!.afterUndo!(sent, change.records.filter((r) => r.collection === 'budgets').map((r) => ({ ...r }))) as DocumentsDb;
  check('a package not put back itself goes back to Draft when the proposal it sent does', pkgOf(partial, 'pk-p').status === 'Draft' && !pkgOf(partial, 'pk-p').sent);
}

// ---- files in use ----
{
  const withPdf = sendPackage(proposalDraft, ctx, 'pk-p', sentAs([{ to: 'c6', pdf: { ...json('pdf-abc'), name: 'x.pdf', type: 'application/pdf' } }], json('fsnap2')));
  const inUse = PLUGIN_BASES.find((p) => p.id === 'buildtrack.documents')!.filesInUse!(withPdf);
  check('filesInUse lists every snapshot and PDF', inUse.includes('fsnap2') && inUse.includes('pdf-abc'), inUse);
}

console.log(failed ? `\n${failed} failed` : '\nAll mark-as-sent checks passed');
if (failed) process.exit(1);

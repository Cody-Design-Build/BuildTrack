// Draft packages (src/plugins/documents/packages.ts, draw.ts): parts come from one job, moving a
// part changes only its place (so history records nothing), deleting a package deletes its parts,
// a data part whose source's feature is off is warned about while the rest still draws, plus the
// rules' other refusals, Customize…, the PDF request a draft makes and the sample package.
//
// Run with `npm run test:documents` (bundled by scripts/agent-test.mjs).
import { seed } from '../src/seed';
import { PLUGIN_BASES } from '../src/plugins/bases';
import { dataSources } from '../src/core/documents/data';
import { documentRefs } from '../src/core/documents/kinds';
import { standardLayouts } from '../src/core/documents/package';
import { diffRecords, type AnyDb } from '../src/records';
import { recordChanges } from '../src/core/history/describe';
import { givenDescription } from '../src/core/history/described';
import { STANDARD } from '../src/documents/standard';
import type { FileUse } from '../src/plugins/sdk';
import type { StoredFile } from '../src/data';
import {
  addPart, customize, deletePackage, fromLayout, movePart, newPackage, packageAsk, partsOf, removePart, resolvePackage, sendPackage, setPackageSignedCopy, setRecipients, updateTextPart,
  whyNotAddPart, whyNotMovePart, whyNotNewPackage, whyNotSetPackageSignedCopy, whyNotUpdateTextPart, type PackageContext,
} from '../src/plugins/documents/packages';
import { setPaymentReceipt, recordPayablePayment } from '../src/core/payable';
import { billPayable } from '../src/core/money-out/bills';
import { invoicePayable } from '../src/core/money-in/invoices';
import documentsBase from '../src/plugins/documents/base';
import billsBase from '../src/plugins/bills/base';
import invoicesBase from '../src/plugins/invoices/base';
import { drawPackage } from '../src/plugins/documents/draw';
import type { DocumentsDb, PackageSent } from '../src/plugins/documents/types';

let failed = 0;
function check(what: string, ok: unknown, detail: unknown = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${!ok && detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

const db = seed() as DocumentsDb;
const kinds = PLUGIN_BASES.flatMap((p) => p.documentKinds ?? []);
const sources = dataSources(PLUGIN_BASES);
const file = (fileId: string, name: string): StoredFile => ({ fileId, name, type: 'application/pdf', size: 1234, uploaded: '2026-11-20T10:00:00' });
const plans = file('fplans1', 'Plans.pdf');
const elsewhere = file('fother1', 'Other job.pdf');
const files: FileUse[] = [
  { file: plans, record: { collection: 'bills', id: 'b-x' }, kind: 'Bills', jobId: 'j2', label: 'Bill X', href: '/bills/b-x' },
  { file: elsewhere, record: { collection: 'bills', id: 'b-y' }, kind: 'Bills', jobId: 'j6', label: 'Bill Y', href: '/bills/b-y' },
];
const ctx: PackageContext = { kinds, sources, files };
const at = '2026-11-29T12:00:00.000Z';
const proposal = documentRefs(db, kinds, { jobId: 'j2' }).find((r) => r.id === 'bud-j2')!;
const otherJob = documentRefs(db, kinds, { jobId: 'j6' }).find((r) => r.kind === 'proposal')!;
const layout = standardLayouts()['proposal-contract'];

// ---- the sample package ----
{
  check('the sample data has a draft package with its parts in order', db.packages.some((p) => p.id === 'pk-j12' && p.status === 'Draft')
    && partsOf(db, 'pk-j12').map((p) => Object.keys(p.part)[0]).join() === 'page,document,data,page', partsOf(db, 'pk-j12'));
}

// ---- Customize… ----
const made = customize(db, ctx, proposal, layout, 'pk-test', at);
{
  const pkg = made.packages.find((p) => p.id === 'pk-test');
  check('Customize… makes a draft about the proposal, for its party, from its layout', pkg?.about?.id === 'bud-j2' && pkg.to.join() === proposal.partyId && pkg.layout === 'proposal-contract' && pkg.status === 'Draft', pkg);
  check('… with the layout\'s parts in order', JSON.stringify(partsOf(made, 'pk-test').map((p) => p.part)) === JSON.stringify(layout.parts), partsOf(made, 'pk-test'));
  const alone = customize(db, ctx, documentRefs(db, kinds).find((r) => r.kind === 'invoice')!, undefined, 'pk-inv', at);
  check('Customize… on a kind with no layout makes a draft of the document alone', JSON.stringify(partsOf(alone, 'pk-inv').map((p) => p.part)) === '[{"document":"this"}]');
  check('the change has its own words for history', givenDescription(made) === 'Created package 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1', givenDescription(made));
}

// ---- parts come from one job ----
{
  const part = { document: { kind: 'proposal', id: otherJob.id } };
  const why = whyNotAddPart(made, ctx, 'pk-test', part);
  check('a part from another job is refused with a reason', why === `${otherJob.name} is for another job: a package's parts come from one job.`, why);
  check('… and addPart changes nothing', addPart(made, ctx, 'pk-test', part) === made);
  const fileWhy = whyNotAddPart(made, ctx, 'pk-test', { file: elsewhere });
  check('a file of another job\'s records is refused', fileWhy.includes("isn't a file of this job's records"), fileWhy);
  check('a file of this job\'s records (fileUses/v1) is added', partsOf(addPart(made, ctx, 'pk-test', { file: plans }), 'pk-test').length === 4);
  const dropboxPhoto = file('dropbox:id:abc123', 'Photo.jpg');
  check('a legacy Dropbox file part is refused when adding to a package', whyNotAddPart(made, ctx, 'pk-test', { file: dropboxPhoto }).includes('Dropbox sync is disabled'));
  check('a malformed Dropbox file id (path traversal) is refused', !!whyNotAddPart(made, ctx, 'pk-test', { file: file('dropbox:id:abc/../secret', 'Secret.pdf') }));
  check('a package about another job\'s document is refused', whyNotNewPackage(db, ctx, { id: 'x', jobId: 'j2', about: { kind: 'proposal', id: otherJob.id }, by: 'u1', at }).includes('for another job'));
  const noBids = { ...ctx, kinds: kinds.filter((k) => k.id !== 'bid-package') };
  const bid = documentRefs(db, kinds).find((r) => r.kind === 'bid-package');
  if (bid) {
    const pkg = newPackage(db, noBids, { id: 'pk-b', jobId: bid.jobId, by: 'u1', at });
    check('a document part must be a kind a feature that\'s on offers', whyNotAddPart(pkg, noBids, 'pk-b', { document: { kind: 'bid-package', id: bid.id } }).startsWith('No feature that\'s on offers documents of the kind "bid-package"'));
  }
  check('a data page whose source no feature that\'s on offers is refused', whyNotAddPart(made, { ...ctx, sources: [] }, 'pk-test', { data: 'job_summary' }).includes('job_summary'));
  check('{"document": "this"} needs a package about a document', whyNotAddPart(newPackage(db, ctx, { id: 'pk-j', jobId: 'j2', by: 'u1', at }), ctx, 'pk-j', { document: 'this' }).includes("isn't about one document"));
  const sent = { ...made, packages: made.packages.map((p) => (p.id === 'pk-test' ? { ...p, status: 'Sent' as const } : p)) };
  check('a sent package refuses addPart', whyNotAddPart(sent, ctx, 'pk-test', { data: 'job_summary' }).includes("was sent, so it can't change") && addPart(sent, ctx, 'pk-test', { data: 'job_summary' }) === sent);
}

// ---- moving a part changes only its place ----
{
  const withSummary = addPart(made, ctx, 'pk-test', { data: 'job_summary' }, 'pp-summary');
  const before = withSummary as unknown as AnyDb;
  const moved = movePart(withSummary, 'pp-summary', 0);
  check('the moved part is first, the rest in their order', partsOf(moved, 'pk-test').map((p) => p.id)[0] === 'pp-summary'
    && partsOf(moved, 'pk-test').slice(1).map((p) => p.id).join() === partsOf(withSummary, 'pk-test').slice(0, -1).map((p) => p.id).join());
  check('other packages\' parts keep their places', moved.packageParts.filter((p) => p.packageId !== 'pk-test').map((p) => p.id).join() === withSummary.packageParts.filter((p) => p.packageId !== 'pk-test').map((p) => p.id).join());
  check('every record is the same object: only the list\'s order changed', moved.packageParts.every((p) => withSummary.packageParts.includes(p)) && moved.packages === withSummary.packages);
  const changes = diffRecords(before, moved as unknown as AnyDb, new Map(), 'test');
  check('the save writes places only: every row written is a package part, unchanged, with a sort', changes.upserts.length > 0 && !changes.deletes.length
    && changes.upserts.every((r) => r.collection === 'packageParts' && typeof r.sort === 'number' && JSON.stringify(r.data) === JSON.stringify(withSummary.packageParts.find((p) => p.id === r.id))), changes.upserts.map((r) => r.collection));
  const history = recordChanges(before, changes).filter((e) => e.op !== 'update' || JSON.stringify(e.before) !== JSON.stringify(e.after));
  check('so history records nothing (as the database trigger and this browser\'s history skip a sort-only update)', history.length === 0, history);
  check('a place outside the package is refused', whyNotMovePart(withSummary, 'pp-summary', 9) === 'A part\'s place is from 1 to 4.', whyNotMovePart(withSummary, 'pp-summary', 9));
}

// ---- deleting a package deletes its parts ----
{
  const two = addPart(made, ctx, 'pk-test', { data: 'job_summary' });
  const gone = deletePackage(two, 'pk-test');
  check('deleting a package deletes it and its parts', !gone.packages.some((p) => p.id === 'pk-test') && !gone.packageParts.some((p) => p.packageId === 'pk-test'));
  check('… and leaves other packages\' parts', gone.packageParts.length === db.packageParts.length && gone.packages.length === db.packages.length);
  check('… in one change, with its own words', givenDescription(gone) === 'Deleted package 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1');
}

// ---- drawing: a source whose feature is off ----
{
  const noSchedule = { ...ctx, sources: dataSources(PLUGIN_BASES.filter((p) => p.id !== 'buildtrack.schedule')) };
  const pkg = db.packages.find((p) => p.id === 'pk-j12')!;
  const drawn = drawPackage(db, noSchedule, pkg, STANDARD);
  const schedule = drawn.parts.find((p) => 'data' in p.record.part && p.record.part.data === 'schedule_milestones')!;
  check('with the Schedule off, its data part shows a warning', !schedule.drawn && schedule.warnings.some((w) => w.includes('schedule_milestones')), schedule.warnings);
  check('… and the rest of the package still draws', drawn.parts.filter((p) => p.drawn).length === 3 && drawn.parts.filter((p) => p.drawn && 'html' in p.drawn).every((p) => (p.drawn as { body: string }).body.length > 100));
  const on = drawPackage(db, ctx, pkg, STANDARD);
  check('with it on, every part draws', on.parts.every((p) => p.drawn), on.parts.map((p) => p.warnings));
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) drawPackage(db, ctx, pkg, STANDARD);
  console.log(`  (drawing the 4-part sample package: ${((performance.now() - t0) / 10).toFixed(1)} ms)`);
}

// ---- a part or document that's gone ----
{
  const withDoc = addPart(newPackage(db, ctx, { id: 'pk-g', jobId: 'j2', by: 'u1', at }), ctx, 'pk-g', { document: { kind: 'proposal', id: 'bud-j2' } });
  const deleted = { ...withDoc, budgets: withDoc.budgets.filter((b) => b.id !== 'bud-j2') };
  const drawn = drawPackage(deleted, ctx, deleted.packages.find((p) => p.id === 'pk-g')!, STANDARD);
  check('a deleted document shows as a warning on its part, which can still be removed', !drawn.parts[0].drawn && drawn.parts[0].warnings[0].includes("left out")
    && partsOf(removePart(deleted, ctx, drawn.parts[0].record.id), 'pk-g').length === 0, drawn.parts[0].warnings);
  const noJob = { ...made, jobs: made.jobs.filter((j) => j.id !== 'j2') };
  check('a package whose job was deleted still draws, saying so', drawPackage(noJob, ctx, noJob.packages.find((p) => p.id === 'pk-test')!, STANDARD).warnings[0]?.includes('job this package is for was deleted'));
}

// ---- the PDF request ----
{
  const ask = packageAsk(made, ctx, made.packages.find((p) => p.id === 'pk-test')!, true);
  check('a draft asks the PDF function for its parts, naming its document outright', typeof ask === 'object' && ask.document.id === 'bud-j2'
    && JSON.stringify(ask.parts) === JSON.stringify([{ page: 'cover-letter' }, { document: { kind: 'proposal', id: 'bud-j2' } }, { page: 'construction-agreement' }]), ask);
  const empty = newPackage(db, ctx, { id: 'pk-e', jobId: 'j2', by: 'u1', at });
  check('an empty draft has nothing to download, and says so', packageAsk(empty, ctx, empty.packages.find((p) => p.id === 'pk-e')!, true) === 'Add a part to download the package.');
  const pages = addPart(empty, ctx, 'pk-e', { data: 'job_summary' });
  check('a draft with no document says to add one', String(packageAsk(pages, ctx, pages.packages.find((p) => p.id === 'pk-e')!, true)).includes("Add one of the job's documents"));
}

// ---- recipients and layouts ----
{
  check('recipients must be people or companies', setRecipients(made, 'pk-test', ['nobody'], at) === made);
  const to = setRecipients(made, 'pk-test', ['c6', 'c6'], at).packages.find((p) => p.id === 'pk-test')!.to;
  check('recipients are kept once each', to.join() === 'c6', to);
  const changeOrder = standardLayouts()['change-order-agreement'];
  check('a layout for another kind is refused', fromLayout(made, ctx, 'pk-test', changeOrder, at) === made);
}

// ---- directly uploaded packet files vs other-job files ----
{
  const direct = file('fdirect1', 'Uploaded spec.pdf');
  check('a directly uploaded stored file passes whyNotAddPart', whyNotAddPart(made, ctx, 'pk-test', { file: direct }) === '');
  const withDirect = addPart(made, ctx, 'pk-test', { file: direct }, 'pp-direct');
  check('… and addPart adds it to the packet', partsOf(withDirect, 'pk-test').some((p) => p.id === 'pp-direct'));
  const resolved = resolvePackage(withDirect, ctx, withDirect.packages.find((p) => p.id === 'pk-test')!);
  const directPart = resolved.parts.find((p) => p.record.id === 'pp-direct');
  check('… and resolvePackage emits zero warnings for directly uploaded packet files', !!directPart && directPart.warnings.length === 0, directPart?.warnings);
  check('a file belonging to another job is still refused', whyNotAddPart(made, ctx, 'pk-test', { file: elsewhere }).includes("isn't a file of this job's records"));
}

// ---- inline written pages (updateTextPart) ----
{
  const withPage = addPart(made, ctx, 'pk-test', { title: 'Cover note', text: 'Hello {{customer.name}}' }, 'pp-note');
  check('updateTextPart updates title and body on a draft written page', (() => {
    const edited = updateTextPart(withPage, 'pp-note', 'Updated cover note', 'Hi {{customer.name}} — ready to start.');
    const part = edited.packageParts.find((p) => p.id === 'pp-note')?.part;
    return !!part && 'text' in part && part.title === 'Updated cover note' && part.text === 'Hi {{customer.name}} — ready to start.' && givenDescription(edited) === 'Edited Updated cover note in 697 Ridge - Remodel - Sam Ortiz - Proposal + contract - 2-1';
  })());
  check('updateTextPart refuses empty title', whyNotUpdateTextPart(withPage, 'pp-note', '   ', 'body').includes('title'));
  const sentPkg: PackageSent = { at, by: 'u1', bundle: 'standard', copies: [{ to: 'c6' }], snapshot: file('fsnap-text', 'snapshot.json') };
  const sentDb = sendPackage(withPage, ctx, 'pk-test', sentPkg);
  check('updateTextPart refuses on a sent packet', whyNotUpdateTextPart(sentDb, 'pp-note', 'Changed', 'Nope').includes('was sent') && updateTextPart(sentDb, 'pp-note', 'Changed', 'Nope') === sentDb);
}

// ---- executed / signed copy on sent packets (setPackageSignedCopy + filesInUse + fileUses) ----
{
  const signedPdf = file('fsigned-pkt', 'Signed Agreement.pdf');
  const sentCopyPdf = file('fsent-pkt-pdf', 'Proposal 2-1.pdf');
  check('setPackageSignedCopy refuses on a draft packet', whyNotSetPackageSignedCopy(made, 'pk-test').includes('Mark') && setPackageSignedCopy(made, 'pk-test', signedPdf) === made);
  const sentPkg: PackageSent = { at, by: 'u1', bundle: 'standard', copies: [{ to: 'c6', pdf: sentCopyPdf }], snapshot: file('fsnap-signed', 'snapshot.json') };
  const sentDb = sendPackage(made, ctx, 'pk-test', sentPkg);
  const withSigned = setPackageSignedCopy(sentDb, 'pk-test', signedPdf);
  const pkg = withSigned.packages.find((p) => p.id === 'pk-test')!;
  check('setPackageSignedCopy attaches executed copy on a sent packet', pkg.signedCopy?.fileId === 'fsigned-pkt' && givenDescription(withSigned)?.includes('Signed Agreement.pdf'));
  const inUse = documentsBase.filesInUse!(withSigned);
  check('documents filesInUse includes executed copy and sent PDF', inUse.includes('fsigned-pkt') && inUse.includes('fsent-pkt-pdf'), inUse);
  const uses = documentsBase.fileUses!(withSigned);
  check('documents fileUses exposes Sent packets and Executed packets', uses.some((u) => u.file.fileId === 'fsent-pkt-pdf' && u.kind === 'Sent packets' && u.href === '/packages/pk-test')
    && uses.some((u) => u.file.fileId === 'fsigned-pkt' && u.kind === 'Executed packets' && u.href === '/packages/pk-test'), uses);
  const cleared = setPackageSignedCopy(withSigned, 'pk-test', undefined);
  check('setPackageSignedCopy clears executed copy cleanly', !cleared.packages.find((p) => p.id === 'pk-test')?.signedCopy && !documentsBase.filesInUse!(cleared).includes('fsigned-pkt'));
}

// ---- optional payment receipts (setPaymentReceipt + bills/invoices filesInUse & fileUses) ----
{
  const openBill = db.bills.find((b) => b.status === 'Open')!;
  const openInvoice = db.invoices.find((i) => i.status === 'Sent')!;
  const billReceipt = file('frec-bill', 'Check 1048.pdf');
  const invReceipt = file('frec-inv', 'Wire Receipt.pdf');

  // Record a bill payment with receipt directly
  let payDb = recordPayablePayment(billPayable, db, {
    id: 'pay-bill-rec',
    billId: openBill.id,
    date: '2026-11-30',
    amount: 50,
    method: 'Check',
    reference: '1048',
    notes: '',
    receipt: billReceipt,
  });
  check('recordPayablePayment preserves optional receipt on bill payment', payDb.payments.find((p) => p.id === 'pay-bill-rec')?.receipt?.fileId === 'frec-bill');
  check('bills filesInUse includes bill payment receipt', billsBase.filesInUse!(payDb).includes('frec-bill'));
  check('bills fileUses exposes bill payment receipt under Payment receipts', billsBase.fileUses!(payDb).some((u) => u.file.fileId === 'frec-bill' && u.kind === 'Payment receipts' && u.jobId === openBill.jobId && u.href === `/bills/${openBill.id}`));

  // Clear receipt on bill payment
  payDb = setPaymentReceipt(payDb, 'pay-bill-rec', undefined);
  check('setPaymentReceipt clears receipt on bill payment', !payDb.payments.find((p) => p.id === 'pay-bill-rec')?.receipt && !billsBase.filesInUse!(payDb).includes('frec-bill'));

  // Record an invoice payment without receipt, then attach via setPaymentReceipt
  payDb = recordPayablePayment(invoicePayable, payDb, {
    id: 'pay-inv-rec',
    invoiceId: openInvoice.id,
    date: '2026-11-30',
    amount: 100,
    method: 'ACH',
    reference: 'WIRE-9',
    notes: '',
  });
  payDb = setPaymentReceipt(payDb, 'pay-inv-rec', invReceipt);
  check('setPaymentReceipt attaches optional receipt on invoice payment', payDb.payments.find((p) => p.id === 'pay-inv-rec')?.receipt?.fileId === 'frec-inv' && givenDescription(payDb)?.includes('Wire Receipt.pdf'));
  check('invoices filesInUse includes invoice payment receipt', invoicesBase.filesInUse!(payDb).includes('frec-inv'));
  check('invoices fileUses exposes invoice payment receipt under Payment receipts', invoicesBase.fileUses!(payDb).some((u) => u.file.fileId === 'frec-inv' && u.kind === 'Payment receipts' && u.jobId === openInvoice.jobId && u.href === `/invoices/${openInvoice.id}`));
  payDb = setPaymentReceipt(payDb, 'pay-inv-rec', undefined);
  check('setPaymentReceipt clears receipt on invoice payment', !payDb.payments.find((p) => p.id === 'pay-inv-rec')?.receipt && !invoicesBase.filesInUse!(payDb).includes('frec-inv'));
}

console.log(failed ? `\n${failed} failed` : '\nAll package checks passed');
if (failed) process.exit(1);

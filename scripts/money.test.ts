// Budgets made now are exact (the EXACT rule, src/core/money-in/rules.ts): a document's lines add up
// to its totals, a change order's figures add up, invoices billed in steps to 100% bill exactly the
// contract (voided invoices in between or not), the job's contract is the sum of its signed
// documents, and every amount is rounded from the exact decimal product of what was typed. Checked on
// the cases that used to disagree, against an integer reference, and on many random jobs, through
// the real rules and documents. Then a job mixing a budget made before (LEGACY) with one made now,
// and what a browser still running the older version can do to exact budgets and invoices.
// (scripts/money-data.test.ts checks that legacy budgets print exactly as main printed them.)
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import type { Db } from '../src/data';
import { seed } from '../src/seed';
import { money, round2 } from '../src/model';
import { buildJob, putJob } from '../src/jobs';
import { approveBudget, cloneBudget, createBudget, editBudget, jobRollup, setBudgetStatus, setPaymentSchedule, whyNotBudgetStatus } from '../src/core/money-in/budgets';
import { scheduleOf, splitTotal, whyNotSchedule } from '../src/core/money-in/schedule';
import { billedAt, createInvoice, deleteInvoice, editInvoice, invoiceMoney, invoiceTotals, jobBilling, recordPayment, setInvoiceStatus, unpaidInvoices } from '../src/core/money-in/invoices';
import { EXACT, LEGACY, moneyRule } from '../src/core/money-in/rules';
import { budgetDocument } from '../src/core/documents/budget';
import { invoiceDocument } from '../src/core/documents/invoice';
import type { DocumentModel } from '../src/core/documents/model';
import type { Budget, BudgetKind, BudgetLine, Invoice, PaymentStep } from '../src/core/money-in/types';
import { printedFigures } from './printed-figures';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

/** What the document prints for an amount (DocumentView's money cells and totals). */
const printed = (n: number) => money(n, true);
/** A printed amount back in cents. */
const centsOf = (s: string) => (s.startsWith('-') ? -1 : 1) * Math.round(Number(s.replace(/[-$,]/g, '')) * 100);
const printsMinusZero = (doc: DocumentModel) => printedFigures(doc).some((f) => /-\$0\.00(?!\d)|-\$0(?![\d.,])/.test(f.text));
const total = (doc: DocumentModel, label: string) => printed(doc.totals.find((t) => t.label === label)?.amount ?? NaN);

const base: Db = { ...seed(), budgets: [], budgetLines: [], invoices: [], payments: [] };
type Spec = { kind: BudgetKind; lines: Partial<BudgetLine>[]; legacy?: true };

/** A budget made before exact money: what createBudget made then (no money rule). */
const madeBefore = (d: Db, id: string): Db => ({ ...d, budgets: d.budgets.map((b) => (b.id === id ? (({ moneyRule: _, ...was }) => was)(b) : b)) });

/** A job whose budgets are all approved, in order, through the real rules. */
function approvedJob(budgets: Spec[]) {
  const j = buildJob({ name: 'Money', address: 'x' });
  let d = putJob(base, j);
  const ids = budgets.map(({ kind, lines, legacy }, n) => {
    const id = `${j.id}-b${n}`;
    d = createBudget(d, j.id, kind, '', id);
    if (legacy) d = madeBefore(d, id);
    d = editBudget(d, id, () => ({
      budget: { created: `2026-11-01T00:00:${String(n).padStart(2, '0')}` },
      lines: lines.map((l, i) => ({ id: `${id}-${i}`, budgetId: id, group: 'Work', costCodeId: d.costCodes[0].id, name: `Item ${i}`, description: '', costType: 'Labor', quantity: 1, unit: 'ea', unitCost: 100, markup: 0, vendorId: '', ...l } as BudgetLine)),
    }));
    d = setBudgetStatus(d, id, 'Sent');
    d = approveBudget(d, id, { signedBy: 'Pat', date: '2026-11-02' });
    return id;
  });
  return { d, jobId: j.id, ids };
}

/** Sends an invoice billing each line to `pct(line)` percent; leaves the db as it was if it would bill nothing. */
function bill(d: Db, jobId: string, pct: (l: BudgetLine) => number, detail: 'lines' | 'groups' = 'lines') {
  const id = `inv-${d.invoices.length}`;
  let w = createInvoice(d, jobId, '', id);
  w = editInvoice(w, id, (inv) => ({ detail, progress: Object.fromEntries(w.budgetLines.filter((l) => inv.budgetIds.includes(l.budgetId)).map((l) => [l.id, pct(l)])) }));
  const sent = setInvoiceStatus(w, id, 'Sent');
  return sent.invoices.find((i) => i.id === id)?.status === 'Sent' ? { d: sent, id } : { d: deleteInvoice(w, id), id: '' };
}

const docOf = (d: Db, id: string) => budgetDocument(d, d.budgets.find((b) => b.id === id)!);
const invoiceDoc = (d: Db, id: string) => invoiceDocument(d, d.invoices.find((i) => i.id === id)!);
const invoiceOf = (d: Db, id: string) => d.invoices.find((i) => i.id === id)!;
const line = (unitCost: number, markup = 0, more: Partial<BudgetLine> = {}) => ({ unitCost, markup, ...more });
/** What an invoice prints, without what payments change (the payment rows, what's owed, the closing). */
const asSent = (doc: DocumentModel) => JSON.stringify(printedFigures(doc).filter((f) => !/^(Payment received|Balance due|Credit|Closing)$/.test(f.where)));

// ── Which rule a budget is under ────────────────────────────────────────────────────────────

{
  const j = buildJob({ name: 'Rules', address: 'x' });
  let d = createBudget(putJob(base, j), j.id, 'Proposal', '', 'new');
  check('a new budget is made under the exact rule', moneyRule(d.budgets.find((b) => b.id === 'new')!) === EXACT);
  d = madeBefore(d, 'new');
  check('a budget without a money rule (made before) is under the legacy rule', moneyRule(d.budgets.find((b) => b.id === 'new')!) === LEGACY);
  d = editBudget(d, 'new', () => ({ budget: { title: 'Edited' }, lines: [{ id: 'l', budgetId: 'new', group: 'G', costCodeId: '', name: 'x', description: '', costType: 'Labor', quantity: 1, unit: 'ea', unitCost: 17.15, markup: 10, vendorId: '' }] }));
  check('editing a draft made before keeps it on the legacy rule', !('moneyRule' in d.budgets.find((b) => b.id === 'new')!));
  d = cloneBudget(d, 'new', 'copy');
  check('a copy of a budget made before is made under the exact rule', moneyRule(d.budgets.find((b) => b.id === 'copy')!) === EXACT);
  check("the copy prints the exact price ($18.87), the original keeps the legacy one's", total(docOf(d, 'copy'), 'Total') === '$18.87' && total(docOf(d, 'new'), 'Total') === printed(LEGACY.linePrice({ quantity: 1, unitCost: 17.15, markup: 10 })));
  check('the sample data is all made before exact money', seed().budgets.every((b) => moneyRule(b) === LEGACY));
}

// ── The cases that used to disagree, on budgets made now ────────────────────────────────────

{
  const { d, jobId, ids } = approvedJob([{ kind: 'Proposal', lines: [line(17.15, 10)] }]);
  const { d: w, id } = bill(d, jobId, () => 100);
  const inv = invoiceDoc(w, id);
  const figures = [total(docOf(w, ids[0]), 'Total'), total(inv, 'Contract total'), total(inv, 'This invoice'), printed(jobBilling(w, jobId).contract)];
  check('one line of $17.15 at 10%: proposal, its invoice at 100% and the job all say $18.87, and $0.00 is left', figures.every((f) => f === '$18.87') && total(inv, 'Balance to finish') === '$0.00' && printed(jobBilling(w, jobId).left) === '$0.00', figures.join(' / '));
}
for (const [what, lines] of [
  ['ten lines of $1.01 at 25%', Array.from({ length: 10 }, () => line(1.01, 25))],
  ['forty lines of $10.01 at 33.3% in four groups', Array.from({ length: 40 }, (_, i) => line(10.01, 33.3, { group: `G${i % 4}` }))],
] as const) {
  const { d, jobId, ids } = approvedJob([{ kind: 'Proposal', lines: [...lines] }]);
  const { d: w, id } = bill(d, jobId, () => 100);
  const inv = invoiceDoc(w, id);
  const signed = total(docOf(w, ids[0]), 'Total');
  const b = jobBilling(w, jobId);
  const ok = [total(inv, 'Contract total'), total(inv, 'This invoice'), printed(b.contract), printed(b.billed)].every((f) => f === signed) && total(inv, 'Balance to finish') === '$0.00' && printed(b.left) === '$0.00';
  check(`${what}: the invoice at 100% bills the signed total and leaves $0.00`, ok, `signed ${signed}, contract ${total(inv, 'Contract total')}, billed ${total(inv, 'This invoice')}, balance to finish ${total(inv, 'Balance to finish')}, job left ${printed(b.left)}`);
}
{
  const { d, jobId, ids } = approvedJob([{ kind: 'Proposal', lines: [line(10.004)] }, { kind: 'Proposal', lines: [line(10.004)] }]);
  const { d: w, id } = bill(d, jobId, () => 100);
  const sum = ids.reduce((s, b) => s + centsOf(total(docOf(w, b), 'Total')), 0);
  const figures = [printed(jobBilling(w, jobId).contract), total(invoiceDoc(w, id), 'Contract total')];
  check('two proposals of $10.004: the job contract and the invoice are the sum of the printed totals', figures.every((f) => centsOf(f) === sum), `${figures.join(' / ')} vs ${printed(sum / 100)}`);
}
{
  const { d, ids } = approvedJob([{ kind: 'Proposal', lines: [line(0.01, 20)] }, { kind: 'Proposal', lines: [line(0.01, 20)] }, { kind: 'Change Order', lines: [line(0.01, 20)] }]);
  const co = docOf(d, ids[2]);
  const [before, now, after] = ['Previously approved', 'This change order', 'New approved total'].map((l) => total(co, l));
  check('a change order: previously approved + this change order = new approved total', centsOf(before) + centsOf(now) === centsOf(after), `${before} + ${now} = ${after}`);
}
{
  const { d, ids } = approvedJob([{ kind: 'Proposal', lines: [line(0.3), line(-0.1), line(-0.2)] }]);
  check('lines adding up to nothing print $0.00, never -$0.00', !printsMinusZero(docOf(d, ids[0])), total(docOf(d, ids[0]), 'Total'));
}

// ── Voiding an invoice midway ───────────────────────────────────────────────────────────────

for (const [what, unitCost] of [['one $0.03 line', 0.03], ['one $100.01 line', 100.01], ['one $0.35 line at 90% first', 0.35]] as const) {
  const { d, jobId } = approvedJob([{ kind: 'Proposal', lines: [line(unitCost)] }]);
  const first = bill(d, jobId, () => (unitCost === 0.35 ? 90 : 50));
  const second = bill(first.d, jobId, () => 100);
  const voided = setInvoiceStatus(second.d, first.id, 'Void');
  const secondPrinted = invoiceTotals(voided, invoiceOf(voided, second.id)).amount;
  const third = bill(voided, jobId, () => 100);
  const t = invoiceTotals(third.d, invoiceOf(third.d, third.id));
  const b = jobBilling(third.d, jobId);
  check(`${what}: billed in two steps to 100%, the first voided, then to 100% again: the job is billed exactly its contract`, b.billed === b.contract && b.left === 0, `contract ${printed(b.contract)}, billed ${printed(b.billed)}, left ${printed(b.left)}`);
  check(`${what}: the third invoice's previously billed is what the second actually billed, and its figures add up`, t.previous === secondPrinted && round2(t.previous + t.amount) === t.toDate && round2(t.value - t.toDate) === t.remaining && t.remaining === 0, `previously ${printed(t.previous)} (the second billed ${printed(secondPrinted)}), this ${printed(t.amount)}, to date ${printed(t.toDate)}, to finish ${printed(t.remaining)}`);
  check(`${what}: voiding the first changes nothing the second invoice prints`, asSent(invoiceDoc(second.d, second.id)) === asSent(invoiceDoc(third.d, second.id)));
}

// ── Money is exact ──────────────────────────────────────────────────────────────────────────

{
  // The reference: integers only. A line of quantity Q/1000 at unit cost C/100 and markup Mk/10
  // percent costs C·Q/1000 cents and is priced C·Q·(1000 + Mk)/1,000,000 cents; P cents at T/10
  // percent is P·T/1000 cents. Each rounded half away from zero.
  const halfAway = (n: number, d: number) => {
    const a = Math.abs(n), r = a % d, q = (a - r) / d + (2 * r >= d ? 1 : 0);
    return n < 0 ? -q : q;
  };
  const toCents = (dollars: number) => Math.round(dollars * 100);
  let lines = 0, halves = 0;
  const wrong: string[] = [];
  const t0 = Date.now();
  for (const Q of [1000, 250, 333, 1500, 12750, -1000, -333]) {
    for (let C = 1; C <= 3000; C++) {
      if (toCents(EXACT.lineCost({ quantity: Q / 1000, unitCost: C / 100 })) !== halfAway(C * Q, 1000)) wrong.push(`cost of ${Q / 1000} × $${C / 100}`);
      for (let Mk = 0; Mk <= 600; Mk++) {
        lines++;
        const N = C * Q * (1000 + Mk);
        if (N % 1e6 && Math.abs(N) % 1e6 === 5e5) halves++;
        const got = toCents(EXACT.linePrice({ quantity: Q / 1000, unitCost: C / 100, markup: Mk / 10 }));
        if (got !== halfAway(N, 1e6)) wrong.push(`${Q / 1000} × $${(C / 100).toFixed(2)} at ${Mk / 10}%: ${got}¢, exact ${halfAway(N, 1e6)}¢`);
      }
    }
  }
  check(`exact line prices and costs over ${lines.toLocaleString()} lines (${halves.toLocaleString()} exactly on a half cent; $0.01–$30.00 × 0–60.0% × 7 quantities), ${Date.now() - t0} ms`, !wrong.length, `${wrong.length} wrong, e.g. ${wrong.slice(0, 4).join('; ')}`);

  const billed: string[] = [];
  for (let P = 1; P <= 3000; P++) for (let T = 1; T < 1000; T++) {
    const got = toCents(billedAt(P / 100, T / 10));
    if (got !== halfAway(P * T, 1000)) billed.push(`$${(P / 100).toFixed(2)} at ${T / 10}%: ${got}¢, exact ${halfAway(P * T, 1000)}¢`);
  }
  check('billedAt is exact for every price $0.01–$30.00 at every percent 0.1–99.9', !billed.length, `${billed.length} wrong, e.g. ${billed.slice(0, 4).join('; ')}`);

  // Bigger and finer inputs, against BigInt: unit costs to $10,000,000 with up to 4 decimals,
  // quantities with up to 4, markups with up to 3.
  let s = 9;
  const rand = (n: number) => ((s = (s * 48271) % 2147483647) % n);
  const big: string[] = [];
  for (let i = 0; i < 100000; i++) {
    const [cs, qs, ms] = [rand(5), rand(5), rand(4)];
    const C = BigInt(rand(1e9) + 1) * (rand(10) ? 1n : 100n), Q = BigInt(rand(1e6) - 1e5), Mk = BigInt(rand(1e5));
    const num = C * Q * (100n * 10n ** BigInt(ms) + Mk) * 100n, den = 10n ** BigInt(cs + qs + ms + 2);
    const neg = num < 0n, a = neg ? -num : num, q = a / den + (2n * (a % den) >= den ? 1n : 0n);
    if (q >= 10n ** 15n) continue; // over $10 trillion a dollar amount no longer holds every cent
    const want = Number(neg ? -q : q);
    const l = { quantity: Number(Q) / 10 ** qs, unitCost: Number(C) / 10 ** cs, markup: Number(Mk) / 10 ** ms };
    if (toCents(EXACT.linePrice(l)) !== want) big.push(`${l.quantity} × ${l.unitCost} at ${l.markup}%: ${toCents(EXACT.linePrice(l))}¢, exact ${want}¢`);
  }
  check('exact line prices on random bigger and finer lines up to $10 trillion (checked with BigInt)', !big.length, `${big.length} wrong, e.g. ${big.slice(0, 3).join('; ')}`);

  // Inputs are read as the decimal they were typed as; noise from arithmetic on them is dropped.
  check('a quantity stored as 0.1 + 0.2 (0.30000000000000004) is read as 0.3', EXACT.linePrice({ quantity: 0.1 + 0.2, unitCost: 0.05, markup: 10 }) === 0.02 && EXACT.lineCost({ quantity: 0.1 + 0.2, unitCost: 25.05 }) === 7.52);
}

// ── Many random jobs made now ───────────────────────────────────────────────────────────────

let s = Number(process.env.MONEY_SEED ?? 20261128);
const rand = () => ((s = (s * 48271) % 2147483647) / 2147483647);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const dp = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const randomLine = (): Partial<BudgetLine> => ({
  group: pick(['Demolition', 'Framing', 'Electrical']),
  quantity: pick([1, 1, 2, 0.5, 1.25, 3.333, dp(rand() * 50, 2), dp(rand() * 20, 3)]),
  unitCost: (rand() < 0.15 ? -1 : 1) * pick([dp(rand() * 2000, 2), dp(rand() * 200, 3), dp(rand() * 5, 2), 10.004, 17.15, 1.01, 0.03, 0.35, 2915.25]),
  markup: pick([0, 10, 15, 25, 33.3, 7.25, 12.345, dp(rand() * 50, 1)]),
});
{
  const problems = new Map<string, string[]>();
  const fail = (what: string, detail: string) => problems.set(what, [...(problems.get(what) ?? []), detail]);
  const CASES = Number(process.env.MONEY_CASES ?? 400);
  let voids = 0;
  for (let c = 0; c < CASES; c++) {
    const specs: Spec[] = [
      ...Array.from({ length: 1 + Math.floor(rand() * 2) }, () => ({ kind: 'Proposal' as const, lines: Array.from({ length: 1 + Math.floor(rand() * 12) }, randomLine) })),
      ...Array.from({ length: Math.floor(rand() * 4) }, () => ({ kind: 'Change Order' as const, lines: Array.from({ length: 1 + Math.floor(rand() * 6) }, randomLine) })),
    ];
    let { d, jobId, ids } = approvedJob(specs);
    const where = `case ${c}`;

    // Each document's printed lines add up to its printed totals, and nothing prints -$0.00.
    let signed = 0;
    for (const [n, id] of ids.entries()) {
      const b = d.budgets.find((x) => x.id === id)!;
      for (const detail of ['lines', 'groups'] as const) {
        const doc = budgetDocument(d, { ...b, display: { detail, quantities: true } });
        const body = doc.body?.kind === 'table' ? doc.body : null;
        let all = 0;
        for (const section of body?.sections ?? []) {
          const rows = section.filter((r) => r.kind === 'line' || r.kind === 'group');
          const sum = rows.reduce((t, r) => t + centsOf(printed(Number((r as { cells: unknown[] }).cells.at(-1)))), 0);
          all += sum;
          const sub = section.find((r) => r.kind === 'subtotal');
          if (sub && sub.kind === 'subtotal' && centsOf(printed(Number(sub.cells[0]))) !== sum) fail('a group subtotal is not the sum of its printed lines', `${where} ${b.kind} ${n}`);
        }
        const own = total(doc, b.kind === 'Proposal' ? 'Total' : 'This change order');
        if (centsOf(own) !== all) fail("a document's printed lines do not add up to its total", `${where} ${b.kind} ${n} (${detail}): lines ${printed(all / 100)}, total ${own}`);
        if (b.kind === 'Change Order') {
          const [before, now, after] = ['Previously approved', 'This change order', 'New approved total'].map((l) => centsOf(total(doc, l)));
          if (before + now !== after) fail("a change order's figures do not add up", `${where} CO ${n}: ${before} + ${now} ≠ ${after}`);
          if (id === ids.at(-1) && after !== centsOf(printed(jobBilling(d, jobId).contract))) fail("the last change order's new approved total is not the job's contract", `${where}`);
        }
        if (printsMinusZero(doc)) fail('a document prints -$0', `${where} ${b.kind} ${n}`);
        if (detail === 'lines') signed += centsOf(own);
      }
    }
    const contract = centsOf(printed(jobBilling(d, jobId).contract));
    if (contract !== signed) fail("the job's contract is not the sum of its signed documents' printed totals", `${where}: ${contract} vs ${signed}`);

    // Invoices billed in steps to 100%. Some are paid (in full or in part), and at any point an
    // unpaid one may be voided. Each, when sent, prints as previously billed what the invoices
    // that counted then had billed, and keeps printing what it printed when sent.
    const steps = 1 + Math.floor(rand() * 5);
    const progress = new Map<string, number>();
    const whenSent = new Map<string, { previous: number; printed: string }>();
    for (let step = 1; step <= steps; step++) {
      const pct = (l: BudgetLine) => {
        const was = progress.get(l.id) ?? 0;
        const to = step === steps ? 100 : Math.min(99.9, dp(was + pick([0, 5, 10, 12.5, 25, 33.3, 50, rand() * 40]), 1));
        progress.set(l.id, to);
        return to;
      };
      const counting = d.invoices.filter((i) => i.jobId === jobId && (i.status === 'Sent' || i.status === 'Paid'));
      const billedSoFar = counting.reduce((t, i) => t + centsOf(total(invoiceDoc(d, i.id), 'This invoice')), 0);
      const r = bill(d, jobId, pct, rand() < 0.5 ? 'lines' : 'groups');
      if (r.id) {
        d = r.d;
        const inv = invoiceDoc(d, r.id);
        whenSent.set(r.id, { previous: billedSoFar, printed: asSent(inv) });
        const t = (l: string) => centsOf(total(inv, l));
        const rows = (inv.body?.kind === 'table' ? inv.body.sections.flat() : []).filter((x) => x.kind === 'line') as { cells: unknown[] }[];
        const col = (i: number) => rows.reduce((s2, x) => s2 + centsOf(printed(Number(x.cells[i]))), 0);
        if (col(1) !== t('Contract total')) fail("an invoice's contract column does not add up to its contract total", `${where} step ${step}`);
        if (col(2) !== t('Previously billed')) fail("an invoice's previously billed column does not add up", `${where} step ${step}`);
        if (col(4) !== t('This invoice')) fail("an invoice's lines do not add up to what it bills", `${where} step ${step}: ${col(4)} vs ${t('This invoice')}`);
        if (t('Previously billed') + t('This invoice') !== t('Billed to date')) fail('previously billed + this invoice ≠ billed to date', `${where} step ${step}`);
        if (t('Contract total') - t('Billed to date') !== t('Balance to finish')) fail('contract total − billed to date ≠ balance to finish', `${where} step ${step}`);
        if (t('Contract total') !== contract) fail("an invoice's contract total is not the job's contract", `${where} step ${step}`);
        if (t('Previously billed') !== billedSoFar) fail('previously billed is not what the invoices that count had billed', `${where} step ${step}: ${t('Previously billed')} vs ${billedSoFar}`);
        if (printsMinusZero(inv)) fail('an invoice prints -$0', `${where} step ${step}`);
        const owed = invoiceMoney(d, invoiceOf(d, r.id)).balance;
        const pay = rand();
        if (owed > 0 && pay < 0.4) d = recordPayment(d, { invoiceId: r.id, date: '2026-11-20', amount: owed, method: 'Check', reference: '', notes: '' });
        else if (owed > 0.02 && pay < 0.55) d = recordPayment(d, { invoiceId: r.id, date: '2026-11-20', amount: dp(owed * rand(), 2) || 0.01, method: 'Check', reference: '', notes: '' });
      }
      // void an unpaid sent invoice, any of them, now and then (never the last step's)
      const unpaid = d.invoices.filter((i) => i.jobId === jobId && i.status === 'Sent' && !d.payments.some((p) => p.invoiceId === i.id));
      if (step < steps && unpaid.length && rand() < 0.35) {
        d = setInvoiceStatus(d, pick(unpaid).id, 'Void');
        voids++;
      }
    }
    const b = jobBilling(d, jobId);
    if (centsOf(printed(b.billed)) !== contract || centsOf(printed(b.left)) !== 0) fail('invoices billed in steps to 100% do not bill exactly the contract', `${where}: contract ${printed(contract / 100)}, billed ${printed(b.billed)}, left ${printed(b.left)}`);
    for (const [id, was] of whenSent) {
      const inv = invoiceDoc(d, id);
      if (asSent(inv) !== was.printed) fail('a sent invoice prints something different later (after other invoices were voided or paid)', `${where} ${id}`);
      if (centsOf(total(inv, 'Previously billed')) !== was.previous) fail('previously billed is not what the invoices that count had billed', `${where} ${id}`);
    }
    if (d.invoices.some((i) => i.status === 'Sent' && invoiceMoney(d, i).balance <= 0 && invoiceMoney(d, i).amount > 0)) fail('an invoice paid in full is not Paid', where);
    if (d.invoices.some((i) => i.status === 'Paid' && invoiceMoney(d, i).balance !== 0)) fail('a Paid invoice owes something or shows a credit', where);
  }
  const all = ['a group subtotal is not the sum of its printed lines', "a document's printed lines do not add up to its total", "a change order's figures do not add up", "the last change order's new approved total is not the job's contract", 'a document prints -$0', "the job's contract is not the sum of its signed documents' printed totals", "an invoice's contract column does not add up to its contract total", "an invoice's previously billed column does not add up", "an invoice's lines do not add up to what it bills", 'previously billed + this invoice ≠ billed to date', 'contract total − billed to date ≠ balance to finish', "an invoice's contract total is not the job's contract", 'previously billed is not what the invoices that count had billed', 'an invoice prints -$0', 'invoices billed in steps to 100% do not bill exactly the contract', 'a sent invoice prints something different later (after other invoices were voided or paid)', 'an invoice paid in full is not Paid', 'a Paid invoice owes something or shows a credit'];
  for (const what of all) {
    const p = problems.get(what) ?? [];
    check(`${CASES} random jobs made now (${voids} invoices voided midway): never "${what}"`, !p.length, `${p.length} times, e.g. ${p.slice(0, 3).join('; ')}`);
  }
}

// ── A job with budgets under both rules ─────────────────────────────────────────────────────

/** What each budget on an invoice billed, in cents, by budget id. */
const billedByBudget = (d: Db, inv: Invoice) => new Map(invoiceTotals(d, inv).sections.map((s) => [s.budget.id, centsOf(printed(s.thisAmount))]));
/** What the legacy rule bills for a budget's lines taken from nothing to 100% on one invoice, in cents. */
const legacyAtFull = (d: Db, budgetId: string) => d.budgetLines.filter((l) => l.budgetId === budgetId).reduce((t, l) => t + Math.round(round2(LEGACY.linePrice(l)) * 100), 0);

for (const [what, lines] of [
  ['whole-cent lines', [line(1200), line(345.5, 10), line(-80.25)]],
  ['forty $10.01 lines at 33.3%, whose legacy total is a few cents off its lines', Array.from({ length: 40 }, () => line(10.01, 33.3))],
] as const) {
  // A proposal made before exact money, billed and paid as it was, then a change order made now.
  const { d: start, jobId, ids } = approvedJob([{ kind: 'Proposal', lines: [...lines], legacy: true }]);
  const legacyJob = { billing: jobBilling(start, jobId), rollup: jobRollup(start, jobId) };
  let d = createBudget(start, jobId, 'Change Order', '', 'co');
  d = editBudget(d, 'co', () => ({ budget: { created: '2026-11-03T00:00:00' }, lines: [{ id: 'co-0', budgetId: 'co', group: 'Extra', costCodeId: d.costCodes[0].id, name: 'Extra', description: '', costType: 'Labor', quantity: 3, unit: 'ea', unitCost: 17.15, markup: 10, vendorId: '' }] }));
  d = setBudgetStatus(d, 'co', 'Sent');
  const sentOnly = { billing: jobBilling(d, jobId), rollup: jobRollup(d, jobId) };
  check(`${what}: making and sending a change order now leaves the job's contract and billing as they were`, JSON.stringify(sentOnly.billing) === JSON.stringify(legacyJob.billing) && JSON.stringify(sentOnly.rollup.contract) === JSON.stringify(legacyJob.rollup.contract));
  d = approveBudget(d, 'co', { signedBy: 'Pat', date: '2026-11-04' });
  const proposal = total(docOf(d, ids[0]), 'Total'), co = docOf(d, 'co');
  check(`${what}: the change order made now prints $56.60 (3 × $17.15 at 10%), and its previously approved is the proposal as printed`, total(co, 'This change order') === '$56.60' && total(co, 'Previously approved') === proposal && centsOf(total(co, 'New approved total')) === centsOf(proposal) + 5660, `${total(co, 'Previously approved')} + ${total(co, 'This change order')} = ${total(co, 'New approved total')} (proposal ${proposal})`);
  check(`${what}: approving it moves the job's contract by exactly $56.60`, centsOf(printed(jobBilling(d, jobId).contract)) === centsOf(printed(legacyJob.billing.contract)) + 5660 && centsOf(printed(jobRollup(d, jobId).contract.price)) === centsOf(printed(legacyJob.rollup.contract.price)) + 5660);
  check(`${what}: the job's contract is the change order's new approved total`, printed(jobBilling(d, jobId).contract) === total(co, 'New approved total'));

  // Both billed together on one invoice to 100%, after a voided one.
  const first = bill(d, jobId, () => 40);
  d = setInvoiceStatus(first.d, first.id, 'Void');
  const full = bill(d, jobId, () => 100);
  d = full.d;
  const inv = invoiceOf(d, full.id);
  const byBudget = billedByBudget(d, inv);
  check(`${what}: on one invoice to 100%, the change order made now bills exactly what its document says ($56.60)`, byBudget.get('co') === 5660, `${byBudget.get('co')}¢`);
  check(`${what}: and the proposal made before bills what the legacy rule bills for it (${printed(legacyAtFull(d, ids[0]) / 100)}; its document says ${proposal})`, byBudget.get(ids[0]) === legacyAtFull(d, ids[0]), `${byBudget.get(ids[0])}¢`);
  check(`${what}: the invoice froze the change order's lines only, and prints the same after another void`, Object.keys(inv.billedCents ?? {}).join() === 'co-0' && asSent(invoiceDoc(d, full.id)) === asSent(invoiceDoc(setInvoiceStatus(d, full.id, 'Void'), full.id)));
}

// ── A browser still running the older version ───────────────────────────────────────────────
// It knows neither field. It spreads a record it changes, so it keeps them; it works every budget
// out under the legacy rule, and sends an invoice without billedCents.

{
  const { d: start, jobId, ids } = approvedJob([{ kind: 'Proposal', lines: [line(17.15, 10), line(1.01, 25)] }]);
  // It sends an invoice to 50% on an exact budget: what it froze is billedFrom alone.
  const first = createInvoice(start, jobId, '', 'old');
  let d = editInvoice(first, 'old', (inv) => ({ progress: Object.fromEntries(first.budgetLines.filter((l) => inv.budgetIds.includes(l.budgetId)).map((l) => [l.id, 50])) }));
  d = setInvoiceStatus(d, 'old', 'Sent');
  d = { ...d, invoices: d.invoices.map((i) => (i.id === 'old' ? (({ billedCents: _, ...was }) => was)(i) : i)) };
  const old = invoiceTotals(d, invoiceOf(d, 'old'));
  const asOldVersion = d.budgetLines.filter((l) => l.budgetId === ids[0]).reduce((t, l) => t + round2((LEGACY.linePrice(l) * 50) / 100), 0);
  check('an invoice an older browser sent on an exact budget prints what that browser showed (the legacy rule)', old.amount === round2(asOldVersion) && old.value === round2(d.budgetLines.filter((l) => l.budgetId === ids[0]).reduce((t, l) => t + LEGACY.linePrice(l), 0)), `${printed(old.amount)} vs ${printed(asOldVersion)}`);
  const rest = bill(d, jobId, () => 100);
  const b = jobBilling(rest.d, jobId);
  check('the next invoice to 100% bills the rest, so the job is billed exactly its exact contract', b.billed === b.contract && b.left === 0 && printed(b.contract) === total(docOf(rest.d, ids[0]), 'Total'), `contract ${printed(b.contract)}, billed ${printed(b.billed)}`);

  // It voids or pays an invoice this version sent: it keeps billedCents, so the invoice prints the same.
  const sent = rest.d;
  const kept = { ...sent, invoices: sent.invoices.map((i) => (i.id === rest.id ? { ...i, status: 'Void' as const } : i)) };
  check('an invoice this version sent, voided by an older browser, prints what it printed', asSent(invoiceDoc(kept, rest.id)) === asSent(invoiceDoc(sent, rest.id)));

  // It records a payment of what it shows as owed: the legacy figure, a cent off what this version sent.
  const exactOwed = invoiceMoney(sent, invoiceOf(sent, rest.id)).balance;
  const legacyOwed = round2(sent.budgetLines.filter((l) => l.budgetId === ids[0]).reduce((t, l) => t + round2((LEGACY.linePrice(l) * 50) / 100), 0));
  const paid = recordPayment(sent, { invoiceId: rest.id, date: '2026-11-20', amount: legacyOwed, method: 'Check', reference: '', notes: '' });
  const markedPaid = { ...paid, invoices: paid.invoices.map((i) => (i.id === rest.id ? { ...i, status: 'Paid' as const } : i)) };
  const m = invoiceMoney(markedPaid, invoiceOf(markedPaid, rest.id));
  check(`an invoice it marked Paid at its own figure (${printed(legacyOwed)}) keeps what it billed (${printed(exactOwed)}), shows the difference as owed (${printed(m.balance)}) and stays off Home's unpaid list`, legacyOwed !== exactOwed && m.amount === exactOwed && m.balance === round2(exactOwed - legacyOwed) && !unpaidInvoices(markedPaid).some((u) => u.id === rest.id), `amount ${m.amount}, balance ${m.balance}`);

  // It clones an exact budget: the copy keeps the rule, because it spreads the budget it copies.
  const src = sent.budgets.find((b2) => b2.id === ids[0])!;
  const copy: Budget = { ...src, id: 'old-copy', number: '1-9', status: 'Draft', statusDates: {}, approval: undefined, clonedFromId: src.id };
  check('a copy an older browser makes of an exact budget is exact too', moneyRule(copy) === EXACT);
}

// ── Payment schedules (src/core/money-in/schedule.ts) ───────────────────────────────────────
// A proposal's payments add up to exactly the total its document prints, under either money rule:
// percents are of the whole total, rounded to the cent, and the balance (or else the last percent
// step) takes the rounding. Through the real rules, on drafts made now and made before exact money.

/** A draft proposal with these lines, made now or (legacy) before exact money. */
function draft(lines: Partial<BudgetLine>[], legacy = false) {
  const j = buildJob({ name: 'Schedule', address: 'x' });
  const id = `${j.id}-p`;
  let d = createBudget(putJob(base, j), j.id, 'Proposal', '', id);
  if (legacy) d = madeBefore(d, id);
  d = editBudget(d, id, () => ({ lines: lines.map((l, i) => ({ id: `${id}-${i}`, budgetId: id, group: 'Work', costCodeId: d.costCodes[0].id, name: `Item ${i}`, description: '', costType: 'Labor', quantity: 1, unit: 'ea', unitCost: 100, markup: 0, vendorId: '', ...l } as BudgetLine)) }));
  return { d, id };
}
const budgetOf = (d: Db, id: string) => d.budgets.find((b) => b.id === id)!;
const pctSteps = (...ps: number[]): PaymentStep[] => ps.map((percent, i) => ({ id: `s${i}`, label: `Step ${i + 1}`, when: '', percent }));
const sumOf = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
{
  const problems: string[] = [];
  const CASES = Number(process.env.MONEY_CASES ?? 400);
  let fixed = 0, balances = 0, negative = 0;
  for (let c = 0; c < CASES; c++) {
    const legacy = c % 2 === 1;
    const { d, id } = draft(Array.from({ length: 1 + Math.floor(rand() * 10) }, randomLine), legacy);
    const printedTotal = centsOf(total(docOf(d, id), 'Total'));
    // percents with up to two decimals that add up to 100, sometimes after a fixed deposit and ending on the balance
    const n = 1 + Math.floor(rand() * 6);
    const cuts = Array.from({ length: n - 1 }, () => Math.floor(rand() * 10000)).sort((a, b) => a - b);
    const percents = [...cuts, 10000].map((x, i) => (x - (i ? cuts[i - 1] : 0)) / 100).filter((p) => p > 0);
    let steps = pctSteps(...percents);
    if (rand() < 0.4 && printedTotal > 100) {
      const deposit = Math.floor(rand() * (printedTotal / 2)) / 100 || 0.01;
      steps = [{ id: 'dep', label: 'Deposit', when: 'At signing', amount: deposit }, ...pctSteps(...percents.map((p) => dp(p / 2, 2))), { id: 'bal', label: 'Balance', when: '', balance: true }];
      fixed++;
      balances++;
    } else if (rand() < 0.3) {
      steps = [...steps.slice(0, -1), { id: 'bal', label: 'Balance', when: '', balance: true }];
      balances++;
    }
    const split = scheduleOf(setPaymentSchedule(d, id, steps), budgetOf(setPaymentSchedule(d, id, steps), id));
    const where = `case ${c} (${legacy ? 'legacy' : 'exact'}, total ${printedTotal}¢, ${steps.map((st) => ('percent' in st ? `${st.percent}%` : 'amount' in st ? `$${st.amount}` : 'balance')).join(' ')})`;
    if (printedTotal <= 0) {
      if (!split.why.startsWith('There is nothing to pay')) problems.push(`${where}: a total of $0.00 or less is not refused`);
      negative++;
      continue;
    }
    if (split.why) problems.push(`${where}: refused: ${split.why}`);
    if (!split.why && sumOf(split.amounts) !== printedTotal) problems.push(`${where}: payments add to ${sumOf(split.amounts)}¢`);
    if (split.total !== printedTotal) problems.push(`${where}: total ${split.total}¢ is not the printed ${printedTotal}¢`);
    // every percent step but the one taking the rounding is its own share, rounded to the cent
    const taker = steps.some((st) => 'balance' in st) ? -1 : steps.map((st) => 'percent' in st).lastIndexOf(true);
    const off = steps.flatMap((st, i) => ('percent' in st && i !== taker && split.amounts[i] !== Math.round((printedTotal * st.percent) / 100 + (printedTotal < 0 ? -1e-9 : 1e-9)) ? [`${st.percent}% → ${split.amounts[i]}`] : []));
    if (off.length) problems.push(`${where}: ${off.join(', ')}`);
    if (taker >= 0 && Math.abs(split.amounts[taker] - (printedTotal * (steps[taker] as { percent: number }).percent) / 100) > steps.length) problems.push(`${where}: the last percent step took ${split.amounts[taker]}¢`);
  }
  check(`${CASES} random proposals, half made before exact money (${fixed} with a fixed deposit, ${balances} ending on the balance, ${negative} with nothing to pay refused): the payments add up to exactly the total the document prints`, !problems.length, `${problems.length} wrong, e.g. ${problems.slice(0, 3).join('; ')}`);
}
{
  // A total that doesn't split evenly: the last percent step takes the cent.
  const split = splitTotal(1000001, pctSteps(33.33, 33.33, 33.34));
  check(`$10,000.01 as 33.33%, 33.33%, 33.34% is ${split.amounts.map((a) => a / 100).join(', ')}, exactly the total`, !split.why && JSON.stringify(split.amounts) === JSON.stringify([333300, 333300, 333401]));
  const thirds = splitTotal(10000, [...pctSteps(33.33, 33.33), { id: 'b', label: 'Rest', when: '', balance: true }]);
  check(`$100.00 as 33.33%, 33.33% and the balance is ${thirds.amounts.map((a) => a / 100).join(', ')}`, !thirds.why && JSON.stringify(thirds.amounts) === JSON.stringify([3333, 3333, 3334]));
  const short = splitTotal(6471300, pctSteps(10, 40, 40));
  check(`steps that don't add up are refused with the difference ("${short.why}")`, short.why === 'The payments come to $58,241.70, $6,471.30 short of the total $64,713.00.' && short.left === 647130);
  const over = splitTotal(6471300, pctSteps(10, 40, 40, 20));
  check(`steps that come to more are refused with the difference ("${over.why}")`, over.why === 'The payments come to $71,184.30, $6,471.30 more than the total $64,713.00.' && over.left === -647130);
  const fixedOnly = (a: number, b: number) => splitTotal(1000000, [{ id: 'a', label: 'Deposit', when: '', amount: a }, { id: 'b', label: 'Final', when: '', amount: b }]);
  check('fixed amounts alone must add up to the total to the cent', !fixedOnly(2500, 7500).why && fixedOnly(2500, 7499.99).why === 'The payments come to $9,999.99, $0.01 short of the total $10,000.00.');
  const mixed = splitTotal(1000000, [{ id: 'a', label: 'Deposit', when: '', amount: 1000 }, ...pctSteps(45, 45)]);
  check(`a fixed deposit and percents of the whole total add up when they do ($1,000 + 45% + 45% of $10,000: ${mixed.amounts.map((a) => a / 100).join(', ')})`, !mixed.why && JSON.stringify(mixed.amounts) === JSON.stringify([100000, 450000, 450000]));
  const overBalance = splitTotal(1000000, [{ id: 'a', label: 'Deposit', when: '', amount: 12000 }, { id: 'b', label: 'Rest', when: '', balance: true }]);
  check(`a balance can't be negative ("${overBalance.why}")`, overBalance.why.includes('$2,000.00 more than the total'));
  const twoBalances = splitTotal(1000000, [{ id: 'a', label: 'A', when: '', balance: true }, { id: 'b', label: 'B', when: '', balance: true }]);
  check('only one payment can be the balance', twoBalances.why === 'Only one payment can be the balance.');
  check('a payment needs a name, and a percent above 0 and at most 100 or an amount above 0', splitTotal(100, [{ id: 'a', label: ' ', when: '', percent: 100 }]).why === 'Payment 1 needs a name.' && splitTotal(100, pctSteps(0, 100)).why.includes('more than 0%') && splitTotal(100, pctSteps(150)).why.includes('at most 100%') && splitTotal(100, [{ id: 'a', label: 'A', when: '', amount: -5 }]).why.includes('more than $0.00'));
  check('no steps is no schedule, and fine', splitTotal(100, []).why === '' && splitTotal(100, []).amounts.length === 0);
}
{
  // Percent steps follow the total when a line changes; fixed ones don't, and then it can't be sent.
  for (const legacy of [false, true]) {
    const rule = legacy ? 'made before exact money' : 'made now';
    let { d, id } = draft([{ unitCost: 1234.57, markup: 17.5 }, { quantity: 3.333, unitCost: 45.15, markup: 33.3 }], legacy);
    d = setPaymentSchedule(d, id, pctSteps(10, 40, 40, 10));
    const before = scheduleOf(d, budgetOf(d, id));
    d = editBudget(d, id, (_, ls) => ({ lines: ls.map((l, i) => (i === 0 ? { ...l, unitCost: 2000.01 } : l)) }));
    const after = scheduleOf(d, budgetOf(d, id));
    check(`a proposal ${rule}: percent steps follow the total when a line changes (${before.amounts.map((a) => a / 100).join(', ')} → ${after.amounts.map((a) => a / 100).join(', ')}, total ${after.total / 100})`, !after.why && after.total !== before.total && sumOf(after.amounts) === after.total && after.total === centsOf(total(docOf(d, id), 'Total')));
    const sendable = setBudgetStatus(d, id, 'Sent');
    check(`a proposal ${rule} whose schedule adds up can be sent, and its schedule is then locked`, budgetOf(sendable, id).status === 'Sent' && setPaymentSchedule(sendable, id, []) === sendable);
  }
  let { d, id } = draft([{ unitCost: 10000 }]);
  d = setPaymentSchedule(d, id, [{ id: 'a', label: 'Deposit', when: '', amount: 2500 }, { id: 'b', label: 'Final', when: '', amount: 7500 }]);
  d = editBudget(d, id, (_, ls) => ({ lines: ls.map((l) => ({ ...l, unitCost: 10500 })) }));
  const why = whyNotBudgetStatus(d, id, 'Sent');
  check(`fixed amounts that no longer add up after a line changes keep the proposal from being sent ("${why}")`, why.includes('$500.00 short of the total $10,500.00') && budgetOf(setBudgetStatus(d, id, 'Sent'), id).status === 'Draft');
}
{
  // Only a draft proposal's schedule changes; a clone copies it; a budget saved before has none.
  let { d, id } = draft([{ unitCost: 1000, markup: 10 }], true);
  const co = createBudget(d, budgetOf(d, id).jobId, 'Change Order', '', 'co-x');
  check('a change order has no payment schedule', setPaymentSchedule(co, 'co-x', pctSteps(100)) === co && whyNotSchedule(co, budgetOf(co, 'co-x'), pctSteps(100)).startsWith('Only a proposal'));
  d = setPaymentSchedule(d, id, [{ id: 'a', label: 'Deposit', when: 'At signing', amount: 100 }, { id: 'b', label: 'Rest', when: 'At completion', balance: true }]);
  const copy = cloneBudget(d, id, 'clone-x');
  const cb = budgetOf(copy, 'clone-x');
  check('cloning a proposal copies its schedule, which still adds up under the clone\'s exact rule', JSON.stringify(cb.paymentSchedule) === JSON.stringify(budgetOf(d, id).paymentSchedule) && moneyRule(cb) === EXACT && !scheduleOf(copy, cb).why);
  const old: Budget = (({ paymentSchedule: _, ...was }) => was)(budgetOf(d, id));
  const none = scheduleOf(d, old);
  check('a budget saved before payment schedules reads as having none, and can still be sent', !('paymentSchedule' in old) && !none.why && none.amounts.length === 0 && whyNotSchedule(d, old) === '');
  check('removing every payment removes the schedule', !('paymentSchedule' in JSON.parse(JSON.stringify(budgetOf(setPaymentSchedule(d, id, []), id)))));
}

console.log(failed ? `\n${failed} money check(s) failed` : '\nAll money checks passed');
if (failed) process.exit(1);

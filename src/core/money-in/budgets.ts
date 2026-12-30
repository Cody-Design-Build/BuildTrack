import { budgetSeries, nextNumber } from './numbering';
// Budget rules, core's: the Budgets screens and tools, Invoices, Bids and job costing all use them.
import { meOf, localIso, uid } from '../../model';
import type { Activity, Db, StoredFile } from '../../data';
import { isJobClosed } from '../../jobs';
import { DEFAULT_DISPLAY } from './types';
import type { Budget, BudgetKind, BudgetLine, BudgetStatus, PaymentStep } from './types';
import { addUp, LEGACY, moneyRule, NEW_BUDGET_RULE, type Totals } from './rules';
import { whyNotSchedule } from './schedule';
import type { CostEntry, ScopeGroup, WaitingItem } from '../../plugins/sdk';
import { STATUS_TONE } from '../../colors';

export const BUDGET_STATUS_COLOR: Record<BudgetStatus, string> = {
  Draft: STATUS_TONE.draft,
  Sent: STATUS_TONE.pending,
  Approved: STATUS_TONE.done,
  Declined: STATUS_TONE.alert,
  Void: STATUS_TONE.void,
};

/** Only drafts can be edited. Once sent, a budget is locked; clone it to make changes. */
export const isEditable = (b: Pick<Budget, 'status'>) => b.status === 'Draft';

/** What a budget in each status can be moved to. */
export const NEXT_STATUSES: Record<BudgetStatus, BudgetStatus[]> = {
  Draft: ['Sent'],
  Sent: ['Approved', 'Declined', 'Void'],
  Approved: ['Void'],
  Declined: [],
  Void: [],
};

export const budgetLabel = (b: Pick<Budget, 'kind' | 'number'>) => `${b.kind} ${b.number}`;

/** Human-facing display name: leads with the budget's own title, falling back to `Proposal 12-1` when untitled. */
export const budgetDisplayName = (b: Pick<Budget, 'kind' | 'number' | 'title'>) => b.title.trim() || budgetLabel(b);

/** Lines for every budget, looked up once. */
export function linesByBudget(db: Db) {
  const m = new Map<string, BudgetLine[]>();
  for (const l of db.budgetLines) m.set(l.budgetId, [...(m.get(l.budgetId) ?? []), l]);
  return m;
}

type LinesByBudget = ReturnType<typeof linesByBudget>;

/** A budget's cost, price, profit and margin, under its own money rule. */
export const budgetTotals = (byBudget: LinesByBudget, b: Budget): Totals => moneyRule(b).totals(byBudget.get(b.id) ?? []);

/** Budgets' prices (or costs) added up, in the order given (addUp in rules.ts). */
export const addBudgets = (byBudget: LinesByBudget, budgets: Budget[], pick: 'cost' | 'price', exact = false) =>
  addUp(budgets.map((b) => ({ rule: moneyRule(b), amount: budgetTotals(byBudget, b)[pick] })), exact);

/**
 * Cost, price, profit and margin of several budgets together, e.g. a section of the Budgets list:
 * the legacy budgets' lines all summed as one (as main summed them), then the exact budgets added (addUp).
 */
export function combinedTotals(byBudget: LinesByBudget, budgets: Budget[]): Totals {
  const legacy = LEGACY.totals(budgets.filter((b) => !moneyRule(b).exact).flatMap((b) => byBudget.get(b.id) ?? []));
  const exact = budgets.filter((b) => moneyRule(b).exact);
  if (!exact.length) return legacy;
  const add = (k: 'cost' | 'price') => addUp([{ rule: LEGACY, amount: legacy[k] }, ...exact.map((b) => ({ rule: moneyRule(b), amount: budgetTotals(byBudget, b)[k] }))]);
  const cost = add('cost'), price = add('price');
  return { cost, price, profit: (Math.round(price * 100) - Math.round(cost * 100)) / 100, margin: price ? ((price - cost) / price) * 100 : NaN };
}

/** The job's money picture: everything approved (every signed proposal and change order), awaiting signature, and spent. */
export function jobRollup(db: Db, jobId: string) {
  const byBudget = linesByBudget(db);
  const sum = (bs: Budget[]) => ({ cost: addBudgets(byBudget, bs, 'cost'), price: addBudgets(byBudget, bs, 'price') });
  const budgets = db.budgets.filter((b) => b.jobId === jobId);
  const approved = budgets.filter((b) => b.status === 'Approved');
  const pending = sum(budgets.filter((b) => b.status === 'Sent'));
  const spent = db.expenses.filter((e) => e.jobId === jobId).reduce((s, e) => s + e.amount, 0);
  return {
    contract: sum(approved), // the job's contract: all approved budgets together
    pending,
    pendingCount: budgets.filter((b) => b.status === 'Sent').length,
    draftCount: budgets.filter((b) => b.status === 'Draft').length,
    approvedCount: approved.length,
    spent,
  };
}

const nowIso = () => localIso();

/** An activity-feed entry for something that happened to a budget. */
export function logBudget(d: Db, b: Budget, what: string): Activity {
  const p = d.people.find((x) => x.id === b.partyId);
  const who = p ? `${p.firstName} ${p.lastName}`.trim() : d.accounts.find((a) => a.id === b.partyId)?.name ?? '';
  const job = d.jobs.find((j) => j.id === b.jobId);
  const me = meOf(d)?.name ?? 'You';
  return {
    id: uid('a'),
    date: nowIso(),
    partyId: b.partyId,
    jobId: b.jobId,
    title: who,
    doc: budgetLabel(b),
    amount: Math.round(moneyRule(b).totals(d.budgetLines.filter((l) => l.budgetId === b.id)).price),
    text: `${what} by ${me}${job ? ` on ${job.name}` : ''}`,
    color: what === 'Created' || what.startsWith('Cloned') ? STATUS_TONE.draft : BUDGET_STATUS_COLOR[b.status],
    budgetId: b.id,
  };
}

/** Sets a signed job's contract total to the sum of its approved budgets. */
export function syncJobTotal(d: Db, jobId: string): Db {
  const r = jobRollup(d, jobId);
  if (r.approvedCount === 0) return d;
  return { ...d, jobs: d.jobs.map((j) => (j.id === jobId ? { ...j, total: Math.round(r.contract.price) } : j)) };
}

/** Adds a new draft budget to a job. Pass the id in so callers can open it straight away. */
export function createBudget(d: Db, jobId: string, kind: BudgetKind, partyId: string, id = uid('bud')): Db {
  const t = nowIso();
  const b: Budget = { id, jobId, kind, ...(kind === 'Change Order' ? {display:{...DEFAULT_DISPLAY,proposalSignatures:false}} : {}), number: nextNumber(d, budgetSeries(kind)), title: '', status: 'Draft', partyId, notes: '', created: t, updated: t, ...NEW_BUDGET_RULE };
  const next = { ...d, budgets: [...d.budgets, b] };
  return { ...next, activity: [...next.activity, logBudget(next, b, 'Created')] };
}

/** Copies a budget and its lines as a new draft, e.g. to make an alternate or revise a sent one. Like any new budget, the copy is priced under the exact money rule. */
export function cloneBudget(d: Db, id: string, newId = uid('bud')): Db {
  const src = d.budgets.find((b) => b.id === id);
  if (!src) return d;
  const t = nowIso();
  const b: Budget = {
    ...src,
    id: newId,
    number: nextNumber(d, budgetSeries(src.kind)),
    title: src.title ? `${src.title} (copy)` : '',
    status: 'Draft',
    created: t,
    updated: t,
    clonedFromId: src.id,
    contract: undefined,
    display: { ...(src.display ?? DEFAULT_DISPLAY), proposalSignatures: false },
    statusDates: {},
    approval: undefined,
    signedCopy: undefined,
    signatureRequest: undefined,
    ...NEW_BUDGET_RULE,
  };
  const lines = d.budgetLines.filter((l) => l.budgetId === id).map((l) => ({ ...l, id: uid('bl'), budgetId: b.id }));
  const next = { ...d, budgets: [...d.budgets, b], budgetLines: [...d.budgetLines, ...lines] };
  return { ...next, activity: [...next.activity, logBudget(next, b, `Cloned from ${budgetLabel(src)}`)] };
}

/** Why a budget can't move to `status` ('' when it can): only along NEXT_STATUSES, and sent only with a payment schedule that adds up. */
export function whyNotBudgetStatus(d: Db, id: string, status: BudgetStatus): string {
  const b = d.budgets.find((x) => x.id === id);
  if (!b) return 'That budget no longer exists.';
  if (status === 'Approved' && b.signatureRequest && (b.signatureRequest.state !== 'completed' || !b.signedCopy)) return 'Refresh the signature request and review the signed copy first.';
  if (NEXT_STATUSES[b.status].includes(status)) {
    const why = status === 'Sent' ? whyNotSchedule(d, b) : '';
    return why && `Fix ${budgetLabel(b)}'s payment schedule before sending it, since sending locks it. ${why}`;
  }
  if (status === 'Approved') return `${budgetLabel(b)} is ${b.status}; only a sent budget can be approved.`;
  return `${budgetLabel(b)} is ${b.status}; it can move to ${NEXT_STATUSES[b.status].join(', ') || 'nothing else'}.`;
}

export function setBudgetStatus(d: Db, id: string, status: BudgetStatus): Db {
  if (whyNotBudgetStatus(d, id, status)) return d;
  const src = d.budgets.find((b) => b.id === id)!;
  const t = nowIso();
  const b = { ...src, status, updated: t, statusDates: { ...src.statusDates, [status]: t } };
  // Older locked proposals predate the option and always included acceptance lines.
  if (src.kind === 'Proposal' && src.status === 'Draft' && src.display?.proposalSignatures === undefined) {
    b.display = { ...(src.display ?? DEFAULT_DISPLAY), proposalSignatures: false };
  }
  const next = { ...d, budgets: d.budgets.map((x) => (x.id === id ? b : x)) };
  return syncJobTotal({ ...next, activity: [...next.activity, logBudget(next, b, `Marked as ${status.toLowerCase()}`)] }, b.jobId);
}

/** Other proposals on the same job still out with the customer, i.e. alternates to decline when one is signed. */
export const openAlternates = (db: Db, b: Budget) =>
  b.kind === 'Proposal' ? db.budgets.filter((x) => x.jobId === b.jobId && x.id !== b.id && x.kind === 'Proposal' && x.status === 'Sent') : [];

/**
 * Records the customer's signature: who signed and when, optionally the signed copy, and
 * optionally declines the alternates that weren't chosen.
 */
export function approveBudget(d: Db, id: string, opts: { signedBy: string; date: string; signedCopy?: StoredFile; declineIds?: string[] }): Db {
  if (whyNotBudgetStatus(d, id, 'Approved')) return d;
  const src = d.budgets.find((b) => b.id === id)!;
  const t = nowIso();
  const signedAt = `${opts.date}T12:00:00`;
  const b: Budget = {
    ...src,
    status: 'Approved',
    updated: t,
    statusDates: { ...src.statusDates, Approved: signedAt },
    approval: { signedBy: opts.signedBy.trim(), date: opts.date },
    signedCopy: src.signatureRequest ? src.signedCopy : opts.signedCopy ?? src.signedCopy,
  };
  let next: Db = { ...d, budgets: d.budgets.map((x) => (x.id === id ? b : x)) };
  const who = opts.signedBy.trim();
  next = { ...next, activity: [...next.activity, logBudget(next, b, `Marked as approved${who ? ` (signed by ${who})` : ''}`)] };
  if (opts.signedCopy) next = { ...next, activity: [...next.activity, logBudget(next, b, `Signed copy attached (${opts.signedCopy.name})`)] };
  for (const other of opts.declineIds ?? []) {
    if (other !== id) next = setBudgetStatus(next, other, 'Declined');
  }
  return syncJobTotal(next, b.jobId);
}

/** Attaches, replaces or removes the signed copy of a sent or approved budget. */
export function setSignedCopy(d: Db, id: string, file: StoredFile | undefined): Db {
  const src = d.budgets.find((b) => b.id === id);
  if (!src || src.signatureRequest || (src.status !== 'Sent' && src.status !== 'Approved')) return d;
  const b: Budget = { ...src, signedCopy: file, updated: nowIso() };
  const next = { ...d, budgets: d.budgets.map((x) => (x.id === id ? b : x)) };
  const what = file ? `Signed copy ${src.signedCopy ? 'replaced' : 'attached'} (${file.name})` : 'Signed copy removed';
  return { ...next, activity: [...next.activity, logBudget(next, b, what)] };
}

/** Deletes a draft budget and its lines. Sent and signed budgets can't be deleted, only voided. */
export function deleteBudget(d: Db, id: string): Db {
  const b = d.budgets.find((x) => x.id === id);
  if (!b || !isEditable(b)) return d;
  const lineIds = new Set(d.budgetLines.filter((l) => l.budgetId === id).map((l) => l.id));
  return {
    ...d,
    budgets: d.budgets.filter((x) => x.id !== id),
    budgetLines: d.budgetLines.filter((l) => l.budgetId !== id),
    expenses: d.expenses.map((e) => (e.budgetLineId && lineIds.has(e.budgetLineId) ? { ...e, budgetLineId: undefined } : e)),
  };
}

/**
 * What was approved on the job before this budget: every approved proposal and change order
 * created before it. Gives a change-order document its "previously approved / this / new" summary.
 */
export function approvedBefore(db: Db, b: Budget) {
  const earlier = db.budgets.filter((x) => x.jobId === b.jobId && x.id !== b.id && x.status === 'Approved' && x.created < b.created);
  return addBudgets(linesByBudget(db), earlier, 'price', moneyRule(b).exact);
}

/** Why a budget can't be edited ('' when it can): only drafts change. */
export function whyNotEditBudget(d: Db, id: string): string {
  const b = d.budgets.find((x) => x.id === id);
  if (!b) return 'That budget no longer exists.';
  return isEditable(b) ? '' : `${budgetLabel(b)} is ${b.status} and locked. Clone it to make an editable copy.`;
}

/** Edits a draft budget's own fields or lines; refuses anything locked. Its money rule never changes. */
export function editBudget(d: Db, id: string, fn: (b: Budget, lines: BudgetLine[]) => { budget?: Partial<Omit<Budget, 'moneyRule'>>; lines?: BudgetLine[] }): Db {
  if (whyNotEditBudget(d, id)) return d;
  const b = d.budgets.find((x) => x.id === id)!;
  const own = d.budgetLines.filter((l) => l.budgetId === id);
  const res = fn(b, own);
  const patch = { ...res.budget };
  if (b.contract && (res.lines || patch.paymentSchedule || 'paymentSchedule' in patch || 'partyId' in patch || 'title' in patch || 'notes' in patch))
    patch.contract = { ...(patch.contract ?? b.contract), reviewed: false };
  const budgets = d.budgets.map((x) => (x.id === id ? { ...x, ...patch, updated: nowIso() } : x));
  if (!res.lines) return { ...d, budgets };
  // keep the budget's lines together, in their new order, where the first one used to be
  const first = d.budgetLines.findIndex((l) => l.budgetId === id);
  const previous = new Map(own.map((line) => [line.id, line.description]));
  const edited = res.lines.map((line) =>
    line.description !== previous.get(line.id) && /[\r\n]/.test(line.description)
      ? { ...line, preserveLineBreaks: true }
      : line);
  const others = d.budgetLines.filter((l) => l.budgetId !== id);
  const at = first < 0 ? others.length : d.budgetLines.slice(0, first).filter((l) => l.budgetId !== id).length;
  return { ...d, budgets, budgetLines: [...others.slice(0, at), ...edited, ...others.slice(at)] };
}

/**
 * Sets a draft proposal's payment schedule (schedule.ts) as it is being written: steps that don't
 * add up yet are kept, so the card can say what's left, but the proposal can't be sent with them.
 */
export function setPaymentSchedule(d: Db, id: string, steps: PaymentStep[]): Db {
  if (d.budgets.find((x) => x.id === id)?.kind !== 'Proposal') return d;
  return editBudget(d, id, () => ({ budget: { paymentSchedule: steps.length ? steps : undefined } }));
}

/** costs/v1: each line of an approved proposal or change order is budgeted cost (and price). */
export function budgetCostEntries(db: Db, jobId?: string): CostEntry[] {
  const approved = new Map(db.budgets.filter((b) => b.status === 'Approved' && (!jobId || b.jobId === jobId)).map((b) => [b.id, b] as const));
  return db.budgetLines.flatMap((l) => {
    const b = approved.get(l.budgetId);
    if (!b) return [];
    const rule = moneyRule(b);
    return [{
      jobId: b.jobId, costCodeId: l.costCodeId, kind: 'budget' as const, amount: rule.lineCost(l), price: rule.linePrice(l),
      vendorId: l.vendorId || undefined, label: `${budgetLabel(b)} · ${l.name}`,
      source: { plugin: 'buildtrack.budgets', id: l.id, href: `/budgets/${b.id}` },
    }];
  });
}

/** waiting/v1: proposals and change orders sent to the customer and not yet signed. */
export function unsignedBudgets(db: Db): WaitingItem[] {
  const byBudget = linesByBudget(db);
  const jobById = new Map(db.jobs.map((j) => [j.id, j] as const));
  return db.budgets
    .filter((b) => {
      if (b.status !== 'Sent') return false;
      const job = jobById.get(b.jobId);
      return !(job && isJobClosed(job));
    })
    .map((b) => ({ id: b.id, partyId: b.partyId, label: budgetLabel(b), ...(b.title.trim() ? { title: b.title.trim() } : {}), amount: budgetTotals(byBudget, b).price, href: `/budgets/${b.id}` }));
}

/** scope/v1: the lines of a job's live budgets (not void or declined), budget by budget. */
export function budgetScopeGroups(db: Db, jobId: string): ScopeGroup[] {
  const byBudget = linesByBudget(db);
  return db.budgets
    .filter((b) => b.jobId === jobId && b.status !== 'Void' && b.status !== 'Declined')
    .map((b) => ({
      id: b.id,
      label: `${budgetDisplayName(b)} · ${b.status}`,
      lines: (byBudget.get(b.id) ?? []).map((l) => ({ id: l.id, name: l.name, group: l.group, description: l.description, costCodeId: l.costCodeId, quantity: l.quantity, unit: l.unit, cost: moneyRule(b).lineCost(l) })),
    }));
}

export function recordSignature(d: Db, id: string, request: NonNullable<Budget['signatureRequest']>, file?: StoredFile): Db {
  const b = d.budgets.find(x => x.id === id);
  if (!b || b.status !== 'Sent' || b.signedCopy) return d;
  const prior = b.signatureRequest;
  if (prior && (prior.id !== request.id || prior.state === request.state || prior.state === 'completed')) return d;
  if (request.state === 'completed' ? !file || !request.certificate : !!file) return d;
  const changed = { ...b, updated: nowIso(), signatureRequest: request, signedCopy: file };
  return { ...d, budgets: d.budgets.map(x => x === b ? changed : x),
    activity: [...d.activity, logBudget(d, changed, file ? 'Signed copy and certificate received for review' : 'Signature request: ' + request.state)] };
}

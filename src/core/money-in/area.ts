// Money in's core records (see src/core/areas.ts): budgets with their lines, invoices, and cost codes.
import type { Db } from '../../data';
import type { CoreArea } from '../areas';
import { settleAfterUndo, whyNotUndoStatus } from '../payable';
import type { ChangeToUndo } from '../history/undo';
import type { Budget } from './types';
import { budgetLabel, syncJobTotal } from './budgets';
import { scheduleWords } from './schedule';
import { invoiceLabel, invoicePayable } from './invoices';
import { sampleBudgets, sampleCostCodes, sampleInvoices } from './sample';

/** Undoing an approval would leave an invoice billing a budget that isn't approved: refused while any invoice (not void) bills it. */
function whyNotUndoApproval(db: Db, change: ChangeToUndo): string {
  for (const r of change.records) {
    if (r.collection !== 'budgets' || r.op !== 'update') continue;
    const [was, left] = [r.before as Budget, r.after as Budget];
    if (left.status !== 'Approved' || was.status === 'Approved') continue;
    const billed = db.invoices.find((i) => i.status !== 'Void' && i.budgetIds.includes(r.recordId));
    if (billed) return `${budgetLabel(left)} is billed on ${invoiceLabel(billed)}, so its approval can't be undone. Void or delete that invoice first.`;
  }
  return '';
}

export const budgetsArea: CoreArea = {
  id: 'core.budgets',
  sample: sampleBudgets,
  // a change to a draft's payment schedule alone: say what it is now, e.g. "Changed the payment schedule of Proposal 2-2: Deposit 10%, …"
  describe: (e) => {
    if (e.collection !== 'budgets' || e.op !== 'update') return undefined;
    const [was, now] = [e.before as Budget, e.after as Budget];
    const changed = Object.keys({ ...was, ...now }).filter((k) => k !== 'updated' && JSON.stringify(was[k as keyof Budget]) !== JSON.stringify(now[k as keyof Budget]));
    if (changed.join() !== 'paymentSchedule') return undefined;
    const steps = now.paymentSchedule ?? [];
    return steps.length ? `Changed the payment schedule of ${budgetLabel(now)}: ${scheduleWords(steps)}` : `Removed the payment schedule from ${budgetLabel(now)}`;
  },
  filesInUse: (db) => db.budgets.flatMap((b) => [b.signedCopy, b.signatureRequest?.certificate].flatMap(f => f ? [f.fileId] : [])),
  removeParty: (d, id) => ({
    ...d,
    budgets: d.budgets.map((x) => (x.partyId === id ? { ...x, partyId: '' } : x)),
    budgetLines: d.budgetLines.map((x) => (x.vendorId === id ? { ...x, vendorId: '' } : x)),
  }),
  whyNotUndo: whyNotUndoApproval,
  // a budget back to Sent (or approved again) changes its job's contract total
  afterUndo: (d, restored) => {
    const jobs = new Set(restored.filter((r) => r.collection === 'budgets').map((r) => ((r.before ?? r.after) as Budget).jobId));
    return [...jobs].reduce(syncJobTotal, d);
  },
};

/** After budgets: sample invoices bill the sample budgets' lines. */
export const invoicesArea: CoreArea = {
  id: 'core.invoices',
  sample: sampleInvoices,
  whyNotUndo: (db, change) => whyNotUndoStatus(invoicePayable, db, change),
  afterUndo: (d, restored) => settleAfterUndo(invoicePayable, d, restored),
};

/** After budgets: the sample cost codes include the ones the sample budget lines use. */
export const costCodesArea: CoreArea = { id: 'core.cost-codes', sample: sampleCostCodes };

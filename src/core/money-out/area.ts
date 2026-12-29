// Money out's core records (see src/core/areas.ts): vendor bills and expenses.
import type { CoreArea } from '../areas';
import { settleAfterUndo, whyNotUndoStatus } from '../payable';
import { billPayable } from './bills';
import { sampleBills, sampleExpenses } from './sample';

/** After invoices: sample bills' payments follow sample invoices' in `payments`. */
export const billsArea: CoreArea = {
  id: 'core.bills',
  sample: sampleBills,
  filesInUse: (db) => db.bills.flatMap((b) => b.attachments.map((f) => f.fileId)),
  // bills are financial records: keep them, just without the vendor
  removeParty: (d, id) => ({ ...d, bills: d.bills.map((x) => (x.vendorId === id ? { ...x, vendorId: '' } : x)) }),
  whyNotUndo: (db, change) => whyNotUndoStatus(billPayable, db, change),
  afterUndo: (d, restored) => settleAfterUndo(billPayable, d, restored),
};

/** After budgets: sample expenses are spent against the sample budgets' lines. */
export const expensesArea: CoreArea = {
  id: 'core.expenses',
  sample: sampleExpenses,
  removeParty: (d, id) => ({ ...d, expenses: d.expenses.map((x) => (x.vendorId === id ? { ...x, vendorId: '' } : x)) }),
};

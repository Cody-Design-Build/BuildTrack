// Money in's core records (see src/core/areas.ts): budgets with their lines, invoices, and cost codes.
import type { CoreArea } from '../areas';
import { sampleBudgets, sampleCostCodes, sampleInvoices } from './sample';

export const budgetsArea: CoreArea = {
  id: 'core.budgets',
  sample: sampleBudgets,
  filesInUse: (db) => db.budgets.flatMap((b) => (b.signedCopy ? [b.signedCopy.fileId] : [])),
  removeParty: (d, id) => ({
    ...d,
    budgets: d.budgets.map((x) => (x.partyId === id ? { ...x, partyId: '' } : x)),
    budgetLines: d.budgetLines.map((x) => (x.vendorId === id ? { ...x, vendorId: '' } : x)),
  }),
};

/** After budgets: sample invoices bill the sample budgets' lines. */
export const invoicesArea: CoreArea = { id: 'core.invoices', sample: sampleInvoices };

/** After budgets: the sample cost codes include the ones the sample budget lines use. */
export const costCodesArea: CoreArea = { id: 'core.cost-codes', sample: sampleCostCodes };

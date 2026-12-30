// A proposal or change order as the customer's document. It shows prices only (never cost or
// markup), as much detail as the budget's display setting allows, and lines to sign.
import type { Db } from '../../data';
import { DEFAULT_DISPLAY, type Budget, type BudgetDisplay, type BudgetLine } from '../money-in/types';
import { approvedBefore, budgetLabel } from '../money-in/budgets';
import { moneyRule } from '../money-in/rules';
import { companyOf, localYmd, partyOf, projectOf, type DocBody, type DocRow, type DocumentModel } from './model';

const qty = (l: BudgetLine) => `${Number.isInteger(l.quantity) ? l.quantity : l.quantity.toFixed(2)} ${l.unit}`.trim();

/** Whether the document shows each line's quantity: when asked to, unless it prices whole groups (which list their lines by name only). */
export const showsQuantities = (display: BudgetDisplay) => display.quantities && display.detail !== 'groups';

// Existing locked proposals were rendered with acceptance lines before the option existed.
export const includesAcceptance = (budget: Budget) =>
  budget.display?.proposalSignatures ?? (budget.kind === 'Change Order' || budget.status !== 'Draft');

export function budgetDocument(db: Db, budget: Budget): DocumentModel {
  const display = budget.display ?? DEFAULT_DISPLAY;
  const lines = db.budgetLines.filter((l) => l.budgetId === budget.id);
  const party = partyOf(db, budget.partyId);
  const groups = [...new Set(lines.map((l) => l.group))];
  const inGroup = (g: string) => lines.filter((l) => l.group === g);
  const rule = moneyRule(budget);
  const total = rule.totals(lines).price;
  const isCO = budget.kind === 'Change Order';
  const approvedOn = budget.approval?.date ? `${budget.approval.date}T12:00:00` : budget.statusDates?.Approved ?? (budget.status === 'Approved' ? budget.updated : undefined);
  const approved = approvedOn && budget.status === 'Approved' ? localYmd(approvedOn) : undefined;
  const signable = includesAcceptance(budget);
  const linesToSign = [
    { caption: 'Customer signature', name: party?.name },
    { caption: 'Date', date: approved },
    { caption: db.companyName },
    { caption: 'Date' },
  ];
  const before = isCO ? approvedBefore(db, budget) : 0;

  const showQty = showsQuantities(display);
  const table = (): DocBody => {
    return {
      kind: 'table',
      columns: [{ label: 'Description', type: 'text' }, ...(showQty ? [{ label: 'Qty', type: 'quantity' as const }] : []), { label: 'Amount', type: 'money' }],
      sections: groups.map((g): DocRow[] => {
        const gl = inGroup(g);
        const gt = rule.totals(gl).price;
        if (display.detail === 'groups') return [{ kind: 'group', name: g, items: gl.map((l) => l.name), cells: [gt] }];
        return [
          { kind: 'heading', text: g },
          ...gl.map((l): DocRow => ({ kind: 'line', cells: [l.name, ...(showQty ? [qty(l)] : []), rule.linePrice(l)], sub: l.description || undefined, ...(l.preserveLineBreaks && { multiline: true }) })),
          ...(groups.length > 1 ? [{ kind: 'subtotal' as const, of: g, cells: [gt] }] : []),
        ];
      }),
    };
  };

  return {
    kind: isCO ? 'change-order' : 'proposal',
    name: budgetLabel(budget),
    type: budget.kind,
    stamp: budget.status === 'Void' || budget.status === 'Declined' ? budget.status : undefined,
    company: companyOf(db),
    meta: [
      { label: 'Number', text: budget.number },
      { label: 'Date', date: localYmd(budget.statusDates?.Sent ?? budget.updated) },
      ...(approved ? [{ label: 'Approved', date: approved }] : []),
    ],
    parties: [
      { label: 'Prepared for', name: party?.name || '—', address: party?.address },
      projectOf(db, budget.jobId),
    ],
    title: budget.title,
    notes: budget.notes,
    body: !lines.length
      ? { kind: 'empty', text: 'No line items yet.' }
      : display.detail === 'total'
        ? { kind: 'scope', groups: groups.map((g) => ({ name: g, items: inGroup(g).map((l) => ({ name: l.name, quantity: showQty ? qty(l) : undefined, description: l.description || undefined, ...(l.preserveLineBreaks && { multiline: true }) })) })) }
        : table(),
    totals: isCO
      ? [
          { label: 'Previously approved', amount: before },
          { label: 'This change order', amount: total },
          { label: 'New approved total', amount: before + total, grand: true },
        ]
      : [{ label: 'Total', amount: total, grand: true }],
    closing: !signable ? '' : isCO
      ? 'By signing below, the customer authorizes this change to the contract scope and price.'
      : 'By signing below, the customer accepts this proposal and authorizes the work described above.',
    approval: approved && budget.approval ? { by: budget.approval.signedBy, date: approved } : undefined,
    signatures: signable ? linesToSign : undefined,
    agreementSignatures: signable ? undefined : linesToSign,
  };
}

// Unified chronological cash ledger merging customer invoice payments, vendor bill payments,
// and direct expenses. Pure core logic: zero React and zero plugin imports.
import type { Db } from '../data';
import { partyName, round2 } from '../model';
import { invoiceDisplayName } from './money-in/invoices';
import { billDisplayName } from './money-out/bills';

export type TransactionKind = 'in' | 'bill_payment' | 'expense';
export type TransactionDirection = 'in' | 'out';

export interface TransactionRow {
  id: string;
  kind: TransactionKind;
  direction: TransactionDirection;
  date: string; // yyyy-mm-dd
  sortKey: string;
  amount: number; // positive dollar figure
  signedAmount: number; // +amount for money in, -amount for money out
  jobId: string;
  jobName: string;
  partyId: string;
  partyName: string;
  costCodeId: string;
  costCodeLabel: string;
  label: string;
  detail: string;
  method: string;
  reference: string;
  href: string;
  uncoded: boolean;
}

export interface TransactionsLedger {
  rows: TransactionRow[];
  totalIn: number;
  totalOut: number;
  net: number;
}

const KIND_LABELS: Record<TransactionKind, string> = {
  in: 'Customer payment',
  bill_payment: 'Bill payment',
  expense: 'Direct expense',
};

export function transactionKindLabel(kind: TransactionKind): string {
  return KIND_LABELS[kind];
}

/**
 * Merges customer invoice payments (`in`), vendor bill payments (`bill_payment`),
 * and direct expenses (`expense`) into one chronological cash ledger (newest first).
 */
export function buildTransactionsLedger(db: Db): TransactionsLedger {
  const jobById = new Map(db.jobs.map((j) => [j.id, j.name] as const));
  const invoiceById = new Map(db.invoices.map((i) => [i.id, i] as const));
  const billById = new Map(db.bills.map((b) => [b.id, b] as const));
  const codeById = new Map(db.costCodes.map((c) => [c.id, `${c.number} ${c.name}`] as const));

  const rows: TransactionRow[] = [];
  let totalIn = 0;
  let totalOut = 0;

  for (const p of db.payments) {
    const amt = round2(p.amount);
    if (p.invoiceId) {
      const inv = invoiceById.get(p.invoiceId);
      const jobId = p.jobId || inv?.jobId || '';
      const partyId = inv?.partyId ?? '';
      const detail = [p.method, p.reference ? `#${p.reference}` : '', p.notes].filter(Boolean).join(' · ');
      totalIn += amt;
      rows.push({
        id: `pay-${p.id}`,
        kind: 'in',
        direction: 'in',
        date: p.date,
        sortKey: p.created || p.date,
        amount: amt,
        signedAmount: amt,
        jobId,
        jobName: jobId ? jobById.get(jobId) ?? '' : '',
        partyId,
        partyName: partyId ? partyName(db, partyId) : '',
        costCodeId: '',
        costCodeLabel: '',
        label: inv ? invoiceDisplayName(inv) : 'Invoice payment',
        detail,
        method: p.method,
        reference: p.reference,
        href: inv ? `/invoices/${inv.id}` : '/money?tab=invoices',
        uncoded: false,
      });
    } else if (p.billId) {
      const bill = billById.get(p.billId);
      const jobId = p.jobId || bill?.jobId || '';
      const partyId = bill?.vendorId ?? '';
      const detail = [p.method, p.reference ? `#${p.reference}` : '', p.notes].filter(Boolean).join(' · ');
      totalOut += amt;
      rows.push({
        id: `pay-${p.id}`,
        kind: 'bill_payment',
        direction: 'out',
        date: p.date,
        sortKey: p.created || p.date,
        amount: amt,
        signedAmount: round2(-amt),
        jobId,
        jobName: jobId ? jobById.get(jobId) ?? '' : '',
        partyId,
        partyName: partyId ? partyName(db, partyId) : '',
        costCodeId: '',
        costCodeLabel: '',
        label: bill ? billDisplayName(bill) : 'Bill payment',
        detail,
        method: p.method,
        reference: p.reference,
        href: bill ? `/bills/${bill.id}` : '/money?tab=bills',
        uncoded: false,
      });
    }
  }

  for (const e of db.expenses) {
    const amt = round2(e.amount);
    const codeLabel = e.costCodeId ? codeById.get(e.costCodeId) ?? '' : '';
    const uncoded = !e.jobId || !e.costCodeId;
    totalOut += amt;
    rows.push({
      id: `exp-${e.id}`,
      kind: 'expense',
      direction: 'out',
      date: e.date,
      sortKey: `${e.date}T00:00:00`,
      amount: amt,
      signedAmount: round2(-amt),
      jobId: e.jobId,
      jobName: e.jobId ? jobById.get(e.jobId) ?? '' : '',
      partyId: e.vendorId,
      partyName: e.vendorId ? partyName(db, e.vendorId) : '',
      costCodeId: e.costCodeId,
      costCodeLabel: codeLabel,
      label: e.description || 'Direct expense',
      detail: codeLabel || 'Needs coding',
      method: 'Direct',
      reference: '',
      href: uncoded ? '/expenses?filter=uncoded' : '/expenses',
      uncoded,
    });
  }

  rows.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      b.sortKey.localeCompare(a.sortKey) ||
      b.id.localeCompare(a.id),
  );

  const roundedIn = round2(totalIn);
  const roundedOut = round2(totalOut);
  return {
    rows,
    totalIn: roundedIn,
    totalOut: roundedOut,
    net: round2(roundedIn - roundedOut),
  };
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** RFC-4180 CSV export of transactions ledger rows. */
export function transactionsToCsv(rows: readonly TransactionRow[]): string {
  const lines = ['Date,Type,Direction,Job,Party,Label,Detail,Method,Reference,Amount'];
  for (const r of rows) {
    lines.push(
      [
        csvCell(r.date),
        csvCell(transactionKindLabel(r.kind)),
        csvCell(r.direction === 'in' ? 'Money in' : 'Money out'),
        csvCell(r.jobName || (r.uncoded ? 'Needs coding' : '')),
        csvCell(r.partyName),
        csvCell(r.label),
        csvCell(r.detail),
        csvCell(r.method),
        csvCell(r.reference),
        csvCell(r.signedAmount.toFixed(2)),
      ].join(','),
    );
  }
  return lines.join('\r\n');
}

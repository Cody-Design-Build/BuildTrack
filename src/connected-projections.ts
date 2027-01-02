import { z } from 'zod';
import type { ConnectedRow } from './connected';
import type { Db } from './data';
import { partyName } from './model';
import { linesByBudget } from './core/money-in/budgets';
import { invoiceLabel, invoiceMoney, invoiceStage } from './core/money-in/invoices';
import { billLabel, billMoney, billStage } from './core/money-out/bills';

const entry = z.object({
  id: z.string().min(1),
  merchant: z.string().nullable(),
  description: z.string(),
  date: z.string().date(),
  amount: z
    .string()
    .regex(/^-?\d+(\.\d+)?$/)
    .transform(Number)
    .pipe(z.number().finite()),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  pending: z.boolean(),
});
const batch = z.object({
  access: z.enum(['reader', 'owner']),
  items: entry.array(),
  next: z.string().min(1).nullable(),
});
type Entry = z.infer<typeof entry>;

// A duplicate, cursor cycle or role change invalidates the whole aggregate.
export async function registerPages(read: (cursor?: string) => Promise<unknown>) {
  const rows: Entry[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  let role: 'owner' | 'reader' | undefined;
  let cursor: string | undefined;
  do {
    const page = batch.parse(await read(cursor));
    if (role && role !== page.access) throw Error('Access changed');
    role = page.access;
    for (const item of page.items) {
      if (ids.has(item.id)) throw Error('Register changed');
      ids.add(item.id);
      rows.push(item);
    }
    cursor = page.next ?? undefined;
    if (cursor && seen.has(cursor)) throw Error('Invalid bank cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { rows, role };
}

export function bankRows(entries: Entry[], coding: Record<string, { job: string | null }> | null) {
  const rows: ConnectedRow[] = entries.map((t) => {
    const job = !t.pending && coding?.[t.id]?.job;
    // Preserve Plaid's debit-positive sign. Never guess a currency, job or merchant.
    return {
      id: t.id,
      name: t.description,
      status: t.pending ? 'Pending' : 'Posted',
      date: t.date,
      jobIds: job ? [job] : [],
      vendor: t.merchant || undefined,
      amount: t.amount,
      currency: t.currency ?? undefined,
      href: '/banking',
    };
  });
  return {
    rows,
    jobLinks: coding !== null,
    warning: coding
      ? 'Job links use draft coding. Positive amounts are outflows.'
      : 'Job coding unavailable. Positive amounts are outflows.',
  };
}

export function collectionRows(fields: string[], rows: { id: string; values: string[] }[]): ConnectedRow[] {
  return rows.map(({ id, values }) => {
    if (fields.length !== values.length) throw Error('Collection changed');
    return {
      id,
      name: values[0] || 'Untitled',
      status: '',
      jobIds: [],
      detail: fields
        .slice(1)
        .map((label, index) => label + ': ' + values[index + 1])
        .join(' · '),
    };
  });
}

const selection = z.object({
  id: z.string(),
  title: z.string(),
  orderStatus: z.string(),
  jobId: z.string().optional(),
  supplierName: z.string().optional(),
  neededOnSite: z.string().optional(),
});
export function procurementRows(values: unknown): ConnectedRow[] {
  return selection
    .array()
    .parse(values)
    .map((item) => ({
      id: item.id,
      name: item.title,
      status: item.orderStatus,
      vendor: item.supplierName,
      jobIds: item.jobId ? [item.jobId] : [],
      date: item.neededOnSite,
      href: '/procurement',
    }));
}

export function financialRows(source: 'expenses' | 'invoices' | 'bills', db: Db, today: string): ConnectedRow[] {
  if (source === 'expenses')
    return db.expenses.map((e) => ({
      id: e.id,
      name: e.description || 'Expense',
      status: 'Recorded',
      jobIds: e.jobId ? [e.jobId] : [],
      date: e.date,
      vendor: partyName(db, e.vendorId) || undefined,
      amount: e.amount,
      currency: 'USD',
      href: '/expenses',
    }));
  if (source === 'bills')
    return db.bills
      .filter((b) => b.status === 'Open')
      .map((b) => ({
        id: b.id,
        name: billLabel(b),
        status: billStage(db, b, today),
        jobIds: [b.jobId],
        date: b.date,
        vendor: partyName(db, b.vendorId) || undefined,
        amount: billMoney(db, b).balance,
        currency: 'USD',
        href: '/bills/' + encodeURIComponent(b.id),
      }))
      .filter((row) => row.amount > 0);
  const lines = linesByBudget(db);
  return db.invoices
    .filter((i) => i.status === 'Sent')
    .map((i) => ({
      id: i.id,
      name: invoiceLabel(i),
      status: invoiceStage(db, i, lines, today),
      jobIds: [i.jobId],
      date: i.date,
      amount: invoiceMoney(db, i, lines).balance,
      currency: 'USD',
      href: '/invoices/' + encodeURIComponent(i.id),
    }))
    .filter((row) => row.amount > 0);
}

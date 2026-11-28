// Helpers for the plugins' sample data (each plugin's sample.ts).
import { round2 } from '../model';
import type { Payment, PaymentMethod } from '../data';

/** A sample payment: when, how, its reference and the amount ('rest' pays whatever is left). */
export type SamplePay = [date: string, method: PaymentMethod, reference: string, amount: number | 'rest'];

/**
 * The payments on one document of `amount` (an invoice or a bill), with how much they cover and
 * the date of the last one. Ids are `${id}-1`, `${id}-2`…
 */
export function samplePayments(id: string, jobId: string, on: { invoiceId: string } | { billId: string }, amount: number, pays: SamplePay[] = []) {
  let paid = 0;
  const payments = pays.map(([date, method, reference, amt], i): Payment => {
    const a = amt === 'rest' ? round2(amount - paid) : amt;
    paid = round2(paid + a);
    return { id: `${id}-${i + 1}`, jobId, ...on, date, amount: a, method, reference, notes: '', created: `${date}T12:00:00` };
  });
  return { payments, paid, lastPaid: pays[pays.length - 1]?.[0] };
}

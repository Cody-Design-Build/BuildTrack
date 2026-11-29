// A proposal's payment schedule: the payments the customer is asked for, which add up to exactly the
// total the proposal's document prints. Core's: the Budgets card and tool and the payment_schedule source.
//
// Everything is in whole cents. The total is the budget's own price under its own money rule
// (rules.ts), as money() prints it. A percent step is that share of the whole total, rounded to the
// cent; a fixed step is its amount; the balance is whatever the others leave. One step takes the
// rounding, so the payments add up to the total exactly: the balance when there is one, otherwise
// the last percent step. Without either, the fixed amounts must add up to the total on their own.
// A total of $0.00 or less has nothing to pay, so no schedule.
import { cents, money } from '../../model';
import type { Db } from '../../data';
import { moneyRule, printedCents } from './rules';
import type { Budget, PaymentStep } from './types';

export interface Split {
  total: number; // cents: the total as the proposal prints it
  amounts: number[]; // cents for each step, in order
  left: number; // cents not yet assigned, negative when the steps come to more: 0 when they add up
  why: string; // why the schedule can't go on a contract; '' when it can (no steps: no schedule)
}

const usd = (c: number) => money(c / 100, true);
const isBalance = (s: PaymentStep): s is Extract<PaymentStep, { balance: true }> => 'balance' in s;

/** Why one step is not a payment ('' when it is): it needs a name and a positive share or amount. */
function whyNotStep(s: PaymentStep, i: number): string {
  const name = s.label.trim();
  if (!name) return `Payment ${i + 1} needs a name.`;
  if ('percent' in s && !(Number.isFinite(s.percent) && s.percent > 0 && s.percent <= 100)) return `${name} must be more than 0% and at most 100% of the total.`;
  if ('amount' in s && !(Number.isFinite(s.amount) && s.amount > 0)) return `${name} must be more than $0.00.`;
  return '';
}

/** `steps` against a total in cents: each step's amount, what's left to assign, and whether they add up. */
export function splitTotal(total: number, steps: PaymentStep[]): Split {
  if (!steps.length) return { total, amounts: [], left: 0, why: '' };
  const amounts = steps.map((s) => ('percent' in s ? cents([total / 100], [s.percent]) : 'amount' in s ? cents([s.amount]) : 0));
  const balances = steps.filter(isBalance).length;
  const pick = steps.findIndex(isBalance);
  const taker = pick >= 0 ? pick : steps.map((s) => 'percent' in s).lastIndexOf(true);
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
  let left: number;
  if (pick >= 0) {
    left = total - sum(amounts); // the balance step's own amount is 0 so far
    if (left >= 0) [amounts[pick], left] = [left, 0];
  } else {
    // the percents' combined share, rounded once: it plus the fixed amounts must be the total
    const fixed = sum(amounts.filter((_, i) => 'amount' in steps[i]));
    const percents = steps.reduce((p, s) => p + ('percent' in s ? s.percent : 0), 0);
    left = total - fixed - (taker >= 0 ? cents([total / 100], [percents]) : 0);
    if (!left && taker >= 0) amounts[taker] = total - (sum(amounts) - amounts[taker]);
  }
  const why =
    (total <= 0 ? `There is nothing to pay: the total is ${usd(total)}.` : '') ||
    steps.map(whyNotStep).find(Boolean) ||
    (balances > 1 ? 'Only one payment can be the balance.' : '') ||
    (left > 0 ? `The payments come to ${usd(total - left)}, ${usd(left)} short of the total ${usd(total)}.` : '') ||
    (left < 0 ? `The payments come to ${usd(total - left)}, ${usd(-left)} more than the total ${usd(total)}.` : '');
  return { total, amounts, left, why };
}

/** A budget's payment schedule (or `steps` in its place) against its own total, under its own money rule. */
export function scheduleOf(db: Pick<Db, 'budgetLines'>, b: Budget, steps: PaymentStep[] = b.paymentSchedule ?? []): Split {
  const total = printedCents(moneyRule(b).totals(db.budgetLines.filter((l) => l.budgetId === b.id)).price);
  return splitTotal(total, steps);
}

/** Why `steps` can't be the budget's payment schedule on a contract ('' when they can): only a proposal has one, and it adds up. */
export function whyNotSchedule(db: Pick<Db, 'budgetLines'>, b: Budget, steps: PaymentStep[] = b.paymentSchedule ?? []): string {
  if (!steps.length) return '';
  if (b.kind !== 'Proposal') return `Only a proposal has a payment schedule; a ${b.kind.toLowerCase()} is due as it is billed.`;
  return scheduleOf(db, b, steps).why;
}

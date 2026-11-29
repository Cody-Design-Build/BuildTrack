// A proposal's payment schedule: the payments the customer is asked for, which add up to exactly the
// total the proposal's document prints. Core's: the Budgets card and tool and the payment_schedule source.
//
// Everything is in whole cents. The total is the budget's own price under its own money rule
// (rules.ts), as money() prints it, and percents are of that whole total. A schedule can go on a
// contract in one of three shapes:
// - With a balance step: each percent is its share rounded to the cent, each fixed step its amount,
//   and the balance whatever they leave.
// - Percents alone, adding up to exactly 100 as typed: they share the total by largest remainder,
//   each its exact share rounded down, then a cent each to the biggest remainders (the earlier step
//   on a tie). So each is within a cent of its share, and equal percents are a cent apart at most.
// - Fixed amounts alone, adding up to the total.
// Fixed amounts and percents together need a balance: percents of the whole total only land on what
// the fixed amounts leave by chance. Every payment comes to more than $0.00, so a total of $0.00 or
// less has nothing to pay.
import { cents, decimal, money } from '../../model';
import type { Db } from '../../data';
import { moneyRule, printedCents } from './rules';
import type { Budget, PaymentStep } from './types';

export interface Split {
  total: number; // cents: the total as the proposal prints it
  amounts: number[]; // cents for each step, in order
  left: number; // cents not yet assigned: the total less the amounts, negative when they come to more
  problem: string; // what's wrong with it, as a sent proposal's card says; '' when it can go on a contract (no steps: no schedule)
  why: string; // the problem and how to fix it on a draft; '' when there is none
}

const usd = (c: number) => money(c / 100, true);
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const isBalance = (s: PaymentStep): s is Extract<PaymentStep, { balance: true }> => 'balance' in s;
const P10 = (k: number) => 10n ** BigInt(k);

/** Percents read as the decimals typed, over one power of ten: [numerators, decimals]. */
function decimals(percents: number[]): [bigint[], number] {
  const ds = percents.map((p) => decimal(Number.isFinite(p) ? p : 0));
  const k = Math.max(0, ...ds.map(([, d]) => d));
  return [ds.map(([m, d]) => m * P10(k - d)), k];
}

/** num / den rounded to a whole number, half away from zero (den > 0). */
function rounded(num: bigint, den: bigint): bigint {
  const q = ((num < 0n ? -num : num) * 2n + den) / (2n * den);
  return num < 0n ? -q : q;
}

/** `total` cents shared by percents adding up to 100: by largest remainder, ties to the earlier. */
function largestRemainder(total: number, percents: number[]): number[] {
  const [ms, k] = decimals(percents);
  const den = 100n * P10(k);
  const nums = ms.map((m) => BigInt(Math.round(total)) * m);
  const down = nums.map((n) => (n >= 0n ? n / den : -((-n + den - 1n) / den)));
  const extra = Number(rounded(nums.reduce((a, b) => a + b, 0n), den) - down.reduce((a, b) => a + b, 0n));
  const out = down.map(Number);
  const byRemainder = nums.map((n, i) => ({ rest: n - down[i] * den, i })).sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1));
  for (const { i } of byRemainder.slice(0, Math.max(0, extra))) out[i]++;
  return out;
}

/** The percents added up exactly, as a decimal: "99.9996". */
function percentTotal(percents: number[]): string {
  const [ms, k] = decimals(percents);
  const all = ms.reduce((a, b) => a + b, 0n);
  const digits = (all < 0n ? -all : all).toString().padStart(k + 1, '0');
  const whole = digits.slice(0, digits.length - k), frac = digits.slice(digits.length - k).replace(/0+$/, '');
  return `${all < 0n ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/** Why one step is not a payment ('' when it is): it needs a name and a positive share or amount. */
function whyNotStep(s: PaymentStep, i: number): string {
  const name = s.label.trim();
  if (!name) return `Payment ${i + 1} needs a name.`;
  if ('percent' in s && !(Number.isFinite(s.percent) && s.percent > 0 && s.percent <= 100)) return `${name} must be more than 0% and at most 100% of the total.`;
  if ('amount' in s && !(Number.isFinite(s.amount) && s.amount > 0)) return `${name} must be more than $0.00.`;
  return '';
}

/** What's wrong with `steps` coming to `amounts`, and how to fix it on a draft: [problem, fix], or undefined when nothing is. */
function trouble(total: number, steps: PaymentStep[], amounts: number[], left: number): [string, string] | undefined {
  if (total <= 0) return [`There is nothing to pay: the total is ${usd(total)}.`, 'Price the lines first, or remove the payments.'];
  const step = steps.map(whyNotStep).find(Boolean);
  if (step) return [step, ''];
  if (steps.filter(isBalance).length > 1) return ['Only one payment can be the balance.', 'Make the others a percent or a fixed amount.'];
  const balance = steps.findIndex(isBalance);
  const percents = steps.flatMap((s) => ('percent' in s ? [s.percent] : []));
  const fixed = steps.find((s) => 'amount' in s);
  if (balance < 0 && fixed && percents.length) {
    return [`${fixed.label.trim()} is a fixed amount and other payments are percents of the whole total, so they only add up to it by chance.`, 'Make one payment The balance, so the payments always come to the total.'];
  }
  const typed = percentTotal(percents);
  if (balance < 0 && !fixed && typed !== '100') {
    // equal percents just short of or over 100: someone splitting the total evenly, e.g. twelve 8.3333%
    const n = percents.length, even = Math.floor(10000 / n) / 100;
    const equal = n > 1 && percents.every((p) => p === percents[0]) && Math.abs(Number(typed) - 100) < 1 && Math.round(even * 100) * n !== 10000;
    return [`The percents add up to ${typed}%, not 100%.`, `Make them add up to exactly 100%, or make the last payment The balance.${equal ? ` For ${n} equal payments, make ${n - 1} of them ${even}% and the last The balance.` : ''}`];
  }
  const come = `The payments come to ${usd(total - left)}`;
  if (left > 0) return [`${come}, ${usd(left)} short of the total ${usd(total)}.`, 'Add the difference to a payment, or make one payment The balance.'];
  if (left < 0) return [`${come}, ${usd(-left)} more than the total ${usd(total)}.`, balance >= 0 ? 'Lower the other payments so something is left for the balance.' : 'Take the difference off a payment.'];
  const zero = amounts.findIndex((a) => a <= 0);
  if (zero < 0) return undefined;
  const s = steps[zero], name = s.label.trim();
  if (isBalance(s)) return [`${name}, the balance, comes to ${usd(amounts[zero])}: the other payments already make the total.`, `Remove ${name}, or lower another payment.`];
  if ('percent' in s) return [`${name} (${s.percent}%) comes to ${usd(amounts[zero])} on a total of ${usd(total)}.`, 'Raise its percent or remove it.'];
  return [`${name} comes to ${usd(amounts[zero])}.`, 'Make it at least $0.01 or remove it.'];
}

/** `steps` against a total in cents: each step's amount, what's left to assign, and whether they can go on a contract. */
export function splitTotal(total: number, steps: PaymentStep[]): Split {
  if (!steps.length) return { total, amounts: [], left: 0, problem: '', why: '' };
  const balance = steps.findIndex(isBalance);
  const at = steps.flatMap((s, i) => ('percent' in s ? [i] : []));
  const percents = at.map((i) => (steps[i] as { percent: number }).percent);
  const amounts = steps.map((s) => ('amount' in s && Number.isFinite(s.amount) ? cents([s.amount]) : 0));
  const own = balance >= 0 ? percents.map((p) => cents([total / 100], [Number.isFinite(p) ? p : 0])) : largestRemainder(total, percents);
  at.forEach((i, n) => (amounts[i] = own[n]));
  if (balance >= 0 && total >= sum(amounts)) amounts[balance] = total - sum(amounts);
  const left = total - sum(amounts);
  const [problem, fix] = trouble(total, steps, amounts, left) ?? ['', ''];
  return { total, amounts, left, problem, why: [problem, fix].filter(Boolean).join(' ') };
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

/**
 * What's wrong with a proposal's own schedule ('' when nothing is, or it has none). A draft can't be
 * sent with one, but an older version of the app could send it: the page shows it, and approval goes
 * ahead, since the customer may already have signed.
 */
export const scheduleProblem = (db: Pick<Db, 'budgetLines'>, b: Budget) => (b.kind === 'Proposal' && b.paymentSchedule?.length ? scheduleOf(db, b).problem : '');

/** A schedule in a few words, for history: "Deposit 10%, Rough-in $5,000.00, Completion the balance". */
export const scheduleWords = (steps: PaymentStep[]) =>
  steps.map((s, i) => `${s.label.trim() || `Payment ${i + 1}`} ${'percent' in s ? `${s.percent}%` : 'amount' in s ? money(s.amount, true) : 'the balance'}`).join(', ');

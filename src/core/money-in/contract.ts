import type { Db } from '../../data';
import { uid } from '../../model';
import { moneyRule, printedCents } from './rules';
import { scheduleOf } from './schedule';
import type { Budget, PaymentStep } from './types';

export type Billing = 'progress' | 'milestone' | 'completion';
export interface ContractDetails {
  billing: Billing;
  days?: 3 | 5 | 7;
  transaction?: string;
  receipt?: string;
  start?: string;
  end?: string;
  commencement?: string;
  subcontractors?: 'yes' | 'no';
  salesperson?: string;
  reviewed?: boolean;
}

export function validDate(value = '') {
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

// California Civil Code §1689.5(e). Saturdays count. Use civil dates, independent of the host timezone.
export function cancellationDeadline(from = '', days?: ContractDetails['days']) {
  if (!validDate(from) || !days || ![3, 5, 7].includes(days)) return '';
  const date = new Date(from);
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay(),
      month = date.getUTCMonth() + 1,
      day = date.getUTCDate();
    const holiday =
      ['1-1', '7-4', '11-11', '12-25'].includes(month + '-' + day) ||
      (weekday === 1 &&
        ((month === 2 && day >= 15 && day <= 21) ||
          (month === 5 && day >= 25) ||
          (month === 9 && day <= 7) ||
          (month === 10 && day >= 8 && day <= 14))) ||
      (month === 11 && weekday === 4 && day >= 22 && day <= 28);
    if (weekday && !holiday) left--;
  }
  return date.toISOString().slice(0, 10);
}

export function suggestSchedule(db: Db, b: Budget, billing: Billing): PaymentStep[] {
  if (billing === 'completion')
    return [{ id: uid('ps'), label: 'Full scope in the attached proposal', when: 'Upon completion', balance: true }];
  const rule = moneyRule(b);
  const lines = db.budgetLines.filter((l) => l.budgetId === b.id);
  const steps = lines.map((l) => ({
    id: uid('ps'),
    label: [l.group, l.name].filter(Boolean).join(' — ') + ' (' + l.quantity + ' ' + l.unit + ')',
    when:
      billing === 'progress' ? 'Weekly, for completed work or delivered materials' : 'Upon completion of this phase',
    amount: printedCents(rule.linePrice(l)) / 100,
  }));
  // Credits, zero lines and legacy rounding require an explicit allocation.
  return scheduleOf(db, b, steps).why ? [] : steps;
}

export function contractProblem(db: Db, b: Budget) {
  const c = b.contract;
  if (!c?.days) return 'Choose the applicable cancellation period.';
  if (!validDate(c.transaction) || !validDate(c.receipt) || c.receipt! < c.transaction!)
    return 'Confirm the signing and signed-copy delivery dates.';
  if (!validDate(c.start) || !validDate(c.end) || c.start! > c.end!) return 'Check the start and completion dates.';
  if (!c.subcontractors || !c.commencement?.trim()) return 'Describe commencement and confirm subcontractor use.';
  const steps = b.paymentSchedule ?? [];
  if (!steps.length || steps.some((s) => !s.when.trim())) return 'Complete the payment phases and due terms.';
  const split = scheduleOf(db, b);
  if (split.why) return split.why;
  if (c.billing === 'completion' && (steps.length !== 1 || steps[0].when !== 'Upon completion'))
    return 'Reset the completion payment.';
  if (steps.some((s) => /\b(deposit|down\s*payment|at signing|advance payment)\b/i.test(s.label + ' ' + s.when)))
    return 'This plan is for earned payments only. Remove any advance or deposit.';
  if (!c.reviewed) return 'Review the scope, amounts, dates and billing terms.';
  return '';
}

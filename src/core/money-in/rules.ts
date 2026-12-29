// The money rules a budget is priced and billed under. Each budget keeps the rule it was made
// under (`moneyRule` on the budget), so nothing a customer was sent ever prints differently:
//
//   - LEGACY, a budget with no `moneyRule`: every budget made before exact money. A line's cost
//     and price stay unrounded in binary floating point, a total is their unrounded sum, and each
//     invoice rounds its own share of a line to the cent (invoices.ts). These are main's formulas
//     at 5d0192d, unchanged, and scripts/money-data.test.ts pins them to what main printed. Never
//     make anything new with them.
//   - EXACT, `moneyRule: 2`: every budget made since, new or cloned (createBudget, cloneBudget). A
//     line's cost and price are worked out exactly from the figures as typed and rounded to the
//     cent once (cents() in src/model.ts), a total is the sum of its lines' cents, and invoices bill
//     exact cents that add up to the price at 100% (invoices.ts).
//
// Nothing moves a budget from one rule to the other: to reprice a budget under the exact rule,
// clone it. Figures that add up several budgets (a job's contract) use addUp below.
import { cents, money } from '../../model';
import type { Budget, BudgetLine } from './types';

type Costed = Pick<BudgetLine, 'quantity' | 'unitCost'>;
type Priced = Pick<BudgetLine, 'quantity' | 'unitCost' | 'markup'>;

export interface Totals {
  cost: number;
  price: number;
  profit: number;
  margin: number; // percent of price; NaN when the price is 0
}

export interface MoneyRule {
  /** Whole cents everywhere (EXACT), or main's binary floating point (LEGACY). */
  exact: boolean;
  lineCost(l: Costed): number;
  linePrice(l: Priced): number;
  /** Cost, price, profit and margin of some of one budget's lines. */
  totals(lines: Priced[]): Totals;
}

const legacyCost = (l: Costed) => l.quantity * l.unitCost;
const legacyPrice = (l: Priced) => legacyCost(l) * (1 + l.markup / 100);

export const LEGACY: MoneyRule = {
  exact: false,
  lineCost: legacyCost,
  linePrice: legacyPrice,
  totals(lines) {
    const cost = lines.reduce((s, l) => s + legacyCost(l), 0);
    const price = lines.reduce((s, l) => s + legacyPrice(l), 0);
    return { cost, price, profit: price - cost, margin: price ? ((price - cost) / price) * 100 : NaN };
  },
};

const costCents = (l: Costed) => cents([l.quantity, l.unitCost]);
// quantity × unit cost × (100 + markup)%, from the exact cost, not the rounded one
const priceCents = (l: Priced) => cents([l.quantity, l.unitCost], [100 + l.markup]);

export const EXACT: MoneyRule = {
  exact: true,
  lineCost: (l) => costCents(l) / 100,
  linePrice: (l) => priceCents(l) / 100,
  totals(lines) {
    const cost = lines.reduce((s, l) => s + costCents(l), 0);
    const price = lines.reduce((s, l) => s + priceCents(l), 0);
    return { cost: cost / 100, price: price / 100, profit: (price - cost) / 100, margin: price ? ((price - cost) / price) * 100 : NaN };
  },
};

/** The rule a budget was made under. */
export const moneyRule = (b: Pick<Budget, 'moneyRule'>): MoneyRule => (b.moneyRule === 2 ? EXACT : LEGACY);

/** What every budget made from now on is made under. */
export const NEW_BUDGET_RULE = { moneyRule: 2 } as const satisfies Pick<Budget, 'moneyRule'>;

/** An amount in whole cents, as money() prints it. */
export const printedCents = (n: number) => Math.round(Number(money(n, true).replace(/[$,]/g, '')) * 100);

/**
 * Figures of several budgets added up, e.g. a job's contract. With no figure from an EXACT budget
 * it is main's sum: the figures added in the order given, unrounded. Once one is EXACT, or when
 * `exact` asks for it (a figure an EXACT document prints beside its own), the LEGACY figures' sum
 * is rounded to the cent as money() prints it and the EXACT figures are added in whole cents, so an
 * EXACT budget moves the sum by exactly what its own document prints.
 */
export function addUp(parts: { rule: MoneyRule; amount: number }[], exact = false): number {
  let legacy = 0, whole = 0;
  for (const p of parts) {
    if (!p.rule.exact) legacy += p.amount;
    else {
      whole += Math.round(p.amount * 100);
      exact = true;
    }
  }
  return exact ? (printedCents(legacy) + whole) / 100 : legacy;
}

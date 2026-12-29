// Sample money in.
//
// Proposals and change orders. Each job's original proposal, then on 2243 Lincoln three
// change orders and a credit line, and on 697 Ridge two alternate proposals. Budgets for jobs
// that aren't there are skipped.
import { addDays, round2 } from '../../model';
import type { Db } from '../../data';
import { samplePayments, type SamplePay } from '../samples';
import { LEGACY } from './rules';
import { DEFAULT_COST_CODES, type Budget, type BudgetLine, type CostCode, type CostType, type Invoice, type PaymentStep } from './types';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

type Row = [id: string, group: string, name: string, costType: CostType, quantity: number, unit: string, unitCost: number, markup: number, vendorId?: string, more?: { code?: string; description?: string; allowance?: true }];

/** A budget's lines. Each is costed to the code named like its group unless `more.code` says otherwise. */
const on = (budgetId: string, rows: Row[]): BudgetLine[] =>
  rows.map(([id, group, name, costType, quantity, unit, unitCost, markup, vendorId = '', more = {}]) => ({
    id, budgetId, group, costCodeId: more.code ?? `cc-${slug(group)}`, name, description: more.description ?? '', costType, quantity, unit, unitCost, markup, vendorId,
    ...(more.allowance && { allowance: true }),
  }));

/** The usual schedule: a tenth at signing, four tenths at rough-in and at drywall, the last tenth at the walkthrough. */
const TENTHS = (p: string): PaymentStep[] => [
  { id: `${p}-1`, label: 'Deposit', when: 'At signing', percent: 10 },
  { id: `${p}-2`, label: 'Rough-in', when: 'When rough-in inspections pass', percent: 40 },
  { id: `${p}-3`, label: 'Drywall', when: 'When drywall is finished', percent: 40 },
  { id: `${p}-4`, label: 'Completion', when: 'At the final walkthrough', percent: 10 },
];

const BUDGETS: Budget[] = [
  { id: 'bud-j2', jobId: 'j2', kind: 'Proposal', number: '2-1', title: '697 Ridge - Remodel — Option A (stock cabinets)', status: 'Draft', partyId: 'c6', notes: '', created: '2026-11-22T10:00:00', updated: '2026-11-22T10:00:00' },
  { id: 'bud-j3', jobId: 'j3', kind: 'Proposal', number: '3-1', title: '235 Cedar - Pocket Door', status: 'Draft', partyId: 'c8', notes: '', created: '2026-12-14T00:00:00', updated: '2026-11-20T10:00:00' },
  { id: 'bud-j6', jobId: 'j6', kind: 'Proposal', number: '6-1', title: 'Oak Avenue Bathrooms', status: 'Approved', partyId: 'c2', notes: '', created: '2026-12-01T00:00:00', updated: '2026-11-20T10:00:00',
    paymentSchedule: [
      { id: 'ps-j6-1', label: 'Deposit', when: 'At signing', amount: 5000 },
      { id: 'ps-j6-2', label: 'Rough-in', when: 'When rough plumbing and electrical pass inspection', percent: 45 },
      { id: 'ps-j6-3', label: 'Completion', when: 'At the final walkthrough', balance: true },
    ] },
  { id: 'bud-j7', jobId: 'j7', kind: 'Proposal', number: '7-1', title: '87th St. ADU', status: 'Approved', partyId: 'c4', notes: '', created: '2026-11-02T00:00:00', updated: '2026-11-20T10:00:00' },
  { id: 'd9', jobId: 'j8', kind: 'Proposal', number: '135-4', title: '538 Market - Bathroom', status: 'Approved', partyId: 'c6', notes: '', created: '2026-10-19T00:00:00', updated: '2026-11-20T10:00:00' },
  { id: 'bud-j9', jobId: 'j9', kind: 'Proposal', number: '9-1', title: '2200 Mesa - Northgate ADU', status: 'Approved', partyId: 'c3', notes: '', created: '2026-09-14T00:00:00', updated: '2026-11-20T10:00:00' },
  { id: 'bud-j11', jobId: 'j11', kind: 'Proposal', number: '11-1', title: '1448 Elm - Full Remodel', status: 'Approved', partyId: 'c5', notes: '', created: '2026-06-01T00:00:00', updated: '2026-11-20T10:00:00' },
  { id: 'bud-j12', jobId: 'j12', kind: 'Proposal', number: '12-1', title: '2243 Lincoln - Remodel', status: 'Approved', partyId: 'c1', notes: '', created: '2026-10-10T00:00:00', updated: '2026-11-20T10:00:00', paymentSchedule: TENTHS('ps-j12') },
  { id: 'd3', jobId: 'j5', kind: 'Proposal', number: '144-1', title: '', status: 'Sent', partyId: 'c10', notes: '', created: '2027-01-04T00:00:00', updated: '2026-11-20T10:00:00' },
  { id: 'co-j12-1', jobId: 'j12', kind: 'Change Order', number: '12-2', title: 'Pantry cabinets', status: 'Approved', partyId: 'c1', notes: 'Adds a full-height pantry wall next to the refrigerator.', created: '2026-11-06T10:00:00', updated: '2026-11-06T10:00:00' },
  { id: 'co-j12-2', jobId: 'j12', kind: 'Change Order', number: '12-3', title: 'Heated bathroom floor and shower niches', status: 'Sent', partyId: 'c1', notes: '', created: '2026-11-18T10:00:00', updated: '2026-11-18T10:00:00' },
  { id: 'co-j12-3', jobId: 'j12', kind: 'Change Order', number: '12-4', title: 'Garage outlet relocation', status: 'Draft', partyId: 'c1', notes: '', created: '2026-11-25T10:00:00', updated: '2026-11-25T10:00:00' },
  { id: 'alt-j2-b', jobId: 'j2', kind: 'Proposal', number: '2-2', title: '697 Ridge - Remodel — Option B (custom cabinets)', status: 'Draft', partyId: 'c6', notes: 'Same scope as Option A with custom cabinetry and quartz counters.', clonedFromId: 'bud-j2', created: '2026-11-24T10:00:00', updated: '2026-11-24T10:00:00', paymentSchedule: TENTHS('ps-j2b') },
];

const LINES: BudgetLine[] = [
  ...on('bud-j2', [
    ['b14', 'Demolition', 'Selective demolition', 'Labor', 40, 'hr', 85, 25],
    ['b15', 'Kitchen', 'Cabinets', 'Materials', 1, 'lump', 18850, 20],
    ['b16', 'Kitchen', 'Countertops', 'Subcontractor', 1, 'lump', 9350, 15],
  ]),
  ...on('bud-j3', [
    ['b17', 'Doors', 'Pocket door frame kit & slab', 'Materials', 1, 'ea', 845, 20],
    ['b18', 'Doors', 'Install & patch drywall', 'Labor', 18, 'hr', 90, 25],
  ]),
  ...on('bud-j6', [
    ['j6-1', 'Demolition', 'Demo existing bathrooms', 'Labor', 40, 'hr', 85, 25],
    ['j6-2', 'Plumbing', 'Rough & finish plumbing', 'Subcontractor', 1, 'lump', 18200, 15],
    ['j6-3', 'Tile', 'Tile install, two baths', 'Subcontractor', 1, 'lump', 20150, 15, 'v1'],
    ['j6-4', 'Fixtures', 'Vanities, toilets & fixtures', 'Materials', 1, 'lump', 12750, 20, '', { allowance: true }],
    ['j6-5', 'Electrical', 'Lighting & fans', 'Subcontractor', 1, 'lump', 5450, 15, 'v4'],
    ['j6-6', 'Painting', 'Paint both baths', 'Labor', 60, 'hr', 80, 25],
    ['j6-7', 'Project Management', 'Project management', 'Labor', 80, 'hr', 100, 20],
  ]),
  ...on('bud-j7', [
    ['j7-1', 'Foundation & Structure', 'Foundation & slab', 'Subcontractor', 1, 'lump', 49400, 15],
    ['j7-2', 'Framing', 'Framing labor', 'Labor', 360, 'hr', 90, 25],
    ['j7-3', 'Framing', 'Lumber package', 'Materials', 1, 'lump', 28600, 20],
    ['j7-4', 'Roofing', 'Roof', 'Subcontractor', 1, 'lump', 24050, 15],
    ['j7-5', 'Electrical', 'Electrical', 'Subcontractor', 1, 'lump', 20800, 15, 'v4'],
    ['j7-6', 'Plumbing', 'Plumbing', 'Subcontractor', 1, 'lump', 22750, 15],
    ['j7-7', 'HVAC', 'Mini-split heating & cooling', 'Subcontractor', 1, 'lump', 15600, 15],
    ['j7-8', 'Drywall', 'Drywall', 'Subcontractor', 1, 'lump', 14300, 15],
    ['j7-9', 'Cabinets & Finishes', 'Kitchenette & finishes', 'Materials', 1, 'lump', 18200, 20],
    ['j7-10', 'Project Management', 'Project management', 'Labor', 160, 'hr', 100, 20],
  ]),
  ...on('d9', [
    ['b29', 'Walls', 'Drywall repair & paint', 'Subcontractor', 1, 'lump', 9750, 15, 'v2'],
    ['b30', 'Electrical', 'Lighting & fan', 'Subcontractor', 1, 'lump', 7550, 15, 'v4'],
    ['b31', 'Fixtures', 'Glass shower door', 'Materials', 1, 'ea', 3100, 20],
    ['b9', 'Demolition', 'Remove existing bathroom', 'Labor', 16, 'hr', 85, 25],
    ['b10', 'Plumbing', 'Rough & finish plumbing', 'Subcontractor', 1, 'lump', 11950, 15, 'v5'],
    ['b11', 'Tile', 'Shower & floor tile', 'Subcontractor', 1, 'lump', 11300, 15, 'v1'],
    ['b12', 'Fixtures', 'Vanity, toilet, fixtures', 'Materials', 1, 'lump', 8300, 20],
    ['b13', 'Fixtures', 'Install fixtures', 'Labor', 24, 'hr', 90, 25],
  ]),
  ...on('bud-j9', [
    ['j9-1', 'Foundation & Structure', 'Foundation & slab', 'Subcontractor', 1, 'lump', 27300, 15],
    ['j9-2', 'Framing', 'Framing labor', 'Labor', 200, 'hr', 90, 25],
    ['j9-3', 'Framing', 'Lumber package', 'Materials', 1, 'lump', 15600, 20],
    ['j9-4', 'Roofing', 'Roof', 'Subcontractor', 1, 'lump', 12350, 15],
    ['j9-5', 'Electrical', 'Electrical', 'Subcontractor', 1, 'lump', 11450, 15, 'v4'],
    ['j9-6', 'Plumbing', 'Plumbing', 'Subcontractor', 1, 'lump', 11950, 15],
    ['j9-7', 'Drywall', 'Drywall', 'Subcontractor', 1, 'lump', 8450, 15],
    ['j9-8', 'Project Management', 'Project management', 'Labor', 120, 'hr', 100, 20],
  ]),
  ...on('bud-j11', [
    ['j11-1', 'Demolition', 'Demolition', 'Labor', 220, 'hr', 85, 25],
    ['j11-2', 'Demolition', 'Dumpsters & haul-away', 'Other', 8, 'ea', 845, 15],
    ['j11-3', 'Foundation & Structure', 'Foundation & structural work', 'Subcontractor', 1, 'lump', 80600, 15],
    ['j11-4', 'Framing', 'Framing labor', 'Labor', 600, 'hr', 90, 25],
    ['j11-5', 'Framing', 'Lumber package', 'Materials', 1, 'lump', 49400, 20],
    ['j11-6', 'Electrical', 'Rough & finish electrical', 'Subcontractor', 1, 'lump', 59800, 15, 'v4'],
    ['j11-7', 'Plumbing', 'Rough & finish plumbing', 'Subcontractor', 1, 'lump', 67600, 15],
    ['j11-8', 'HVAC', 'New heating & cooling', 'Subcontractor', 1, 'lump', 49400, 15],
    ['j11-9', 'Roofing', 'Re-roof', 'Subcontractor', 1, 'lump', 44200, 15],
    ['j11-10', 'Drywall', 'Drywall', 'Subcontractor', 1, 'lump', 31200, 15],
    ['j11-11', 'Cabinets & Finishes', 'Cabinets & finish materials', 'Materials', 1, 'lump', 62400, 20, 'v2'],
    ['j11-12', 'Painting', 'Interior & exterior paint', 'Subcontractor', 1, 'lump', 28600, 15],
    ['j11-13', 'Project Management', 'Project management', 'Labor', 400, 'hr', 100, 20],
  ]),
  ...on('bud-j12', [
    ['b1', 'Demolition', 'Demo existing kitchen & bath', 'Labor', 48, 'hr', 85, 25],
    ['b2', 'Demolition', 'Dumpster & haul-away', 'Other', 3, 'ea', 845, 15],
    ['b3', 'Framing', 'Framing labor', 'Labor', 120, 'hr', 90, 25],
    ['b4', 'Framing', 'Lumber package', 'Materials', 1, 'lump', 12750, 20],
    ['b5', 'Tile', 'Bathroom tile install', 'Subcontractor', 1, 'lump', 24050, 15, 'v1'],
    ['b6', 'Tile', 'Tile material allowance', 'Materials', 420, 'sqft', 16, 15, '', { allowance: true }],
    ['b7', 'Painting', 'Interior paint', 'Subcontractor', 1, 'lump', 42900, 15, 'v2'],
    ['b8', 'Electrical', 'Rough & finish electrical', 'Subcontractor', 1, 'lump', 31850, 15, 'v4'],
    ['b19', 'Foundation & Structure', 'Foundation & structural work', 'Subcontractor', 1, 'lump', 127400, 15],
    ['b20', 'Plumbing', 'Rough & finish plumbing', 'Subcontractor', 1, 'lump', 59800, 15, 'v5'],
    ['b21', 'HVAC', 'New heating & cooling', 'Subcontractor', 1, 'lump', 49400, 15],
    ['b22', 'Roofing', 'Re-roof', 'Subcontractor', 1, 'lump', 53300, 15],
    ['b23', 'Windows & Doors', 'Window & door package', 'Materials', 1, 'lump', 70200, 18],
    ['b24', 'Drywall', 'Hang, tape & finish', 'Subcontractor', 1, 'lump', 37700, 15, 'v3'],
    ['b25', 'Cabinets & Finishes', 'Cabinets & millwork', 'Materials', 1, 'lump', 93600, 18],
    ['b26', 'Cabinets & Finishes', 'Flooring', 'Materials', 2100, 'sqft', 20, 18],
    ['b27', 'Cabinets & Finishes', 'Finish carpentry', 'Labor', 400, 'hr', 100, 25],
    ['b28', 'Project Management', 'Supervision & management', 'Labor', 500, 'hr', 110, 30],
  ]),
  ...on('d3', [
    ['d3-l1', 'Scope of work', 'Scope of work', 'Other', 1, 'lump', 19300, 0, '', { code: 'cc-general' }],
  ]),
  ...on('co-j12-1', [
    ['sl1', 'Cabinets & Finishes', 'Pantry cabinets, full height', 'Materials', 1, 'lump', 11200, 18],
    ['sl2', 'Cabinets & Finishes', 'Install pantry cabinets', 'Labor', 24, 'hr', 100, 25],
  ]),
  ...on('co-j12-2', [
    ['sl3', 'Tile', 'Radiant floor heat mat & thermostat', 'Materials', 1, 'lump', 1900, 20],
    ['sl4', 'Electrical', 'Dedicated circuit for floor heat', 'Subcontractor', 1, 'lump', 1550, 15, 'v4'],
    ['sl5', 'Tile', 'Two recessed shower niches', 'Labor', 16, 'hr', 90, 25],
    ['sl6', 'Tile', 'Tile labor adjustment', 'Subcontractor', 1, 'lump', 2550, 15, 'v1'],
  ]),
  ...on('co-j12-3', [
    ['sl7', 'Electrical', 'Move two garage outlets', 'Subcontractor', 1, 'lump', 845, 15, 'v4'],
  ]),
  ...on('bud-j12', [
    ['sl8', 'Credits', 'Credit: design fee paid under design agreement', 'Other', 1, 'lump', -6500, 0, '', { code: 'cc-design-permits', description: 'Applied toward the construction contract.' }],
  ]),
  ...on('alt-j2-b', [
    ['sl9', 'Demolition', 'Selective demolition', 'Labor', 40, 'hr', 85, 25],
    ['sl10', 'Kitchen', 'Custom cabinets', 'Materials', 1, 'lump', 34450, 20],
    ['sl11', 'Kitchen', 'Quartz countertops', 'Subcontractor', 1, 'lump', 12750, 15],
  ]),
];

export function sampleBudgets(db: Pick<Db, 'jobs'>): Pick<Db, 'budgets' | 'budgetLines'> {
  const budgets = BUDGETS.filter((b) => db.jobs.some((j) => j.id === b.jobId));
  return { budgets, budgetLines: LINES.filter((l) => budgets.some((b) => b.id === l.budgetId)) };
}

// Sample billing history: deposits, monthly progress bills, partial and overdue payments.
// Jobs whose sample budgets aren't there (or aren't approved) are skipped.
type SampleStep = {
  n: number;
  date: string;
  title?: string;
  notes?: string;
  budgets: string[];
  pct: (l: BudgetLine) => number; // percent complete to date
  status: 'Draft' | 'Sent';
  pays?: SamplePay[];
};

export function sampleInvoices(db: Pick<Db, 'budgets' | 'budgetLines'>): Pick<Db, 'invoices' | 'payments'> {
  const approved = (id: string) => db.budgets.some((b) => b.id === id && b.status === 'Approved');
  const invoices: Invoice[] = [];
  const payments: Db['payments'] = [];

  const job = (jobId: string, partyId: string, steps: SampleStep[]) => {
    if (!steps.every((st) => st.budgets.every(approved))) return;
    let billed: Record<string, number> = {}; // percent billed so far, by line
    for (const st of steps) {
      const lines = db.budgetLines.filter((l) => st.budgets.includes(l.budgetId));
      const progress = Object.fromEntries(lines.map((l) => [l.id, st.pct(l)]));
      const amount = round2(lines.reduce((s, l) => s + (LEGACY.linePrice(l) * ((progress[l.id] ?? 0) - (billed[l.id] ?? 0))) / 100, 0));
      const id = `inv-${jobId}-${st.n}`;
      const paid = samplePayments(`pay-${jobId}-${st.n}`, jobId, { invoiceId: id }, amount, st.pays);
      payments.push(...paid.payments);
      const sent = st.status === 'Sent';
      const isPaid = sent && paid.paid >= amount - 0.005;
      const lastPay = paid.lastPaid;
      invoices.push({
        id, jobId, number: `${jobId.replace(/\D/g, '')}-${st.n}`, title: st.title ?? '', notes: st.notes ?? '',
        status: isPaid ? 'Paid' : st.status, partyId, date: st.date, due: addDays(st.date, 14),
        budgetIds: st.budgets, progress, billedFrom: sent ? { ...billed } : undefined, detail: st.n === 1 ? 'groups' : 'lines',
        created: `${st.date}T09:00:00`, updated: `${lastPay ?? st.date}T12:00:00`,
        statusDates: sent ? { Sent: `${st.date}T10:00:00`, ...(isPaid && lastPay ? { Paid: `${lastPay}T12:00:00` } : {}) } : undefined,
      });
      if (sent) billed = { ...billed, ...progress };
    }
  };
  const flat = (n: number) => () => n;
  const deposit = '10% deposit on the construction contract.';

  // 2243 Lincoln: deposit paid; November bill partly paid; December draft in progress
  const lincolnNov = (l: BudgetLine) => (l.budgetId !== 'bud-j12' ? 50 : ({ Demolition: 100, Framing: 60, 'Project Management': 25, Credits: 100 } as Record<string, number>)[l.group] ?? 10);
  const lincolnDec = (l: BudgetLine) => (l.budgetId !== 'bud-j12' ? 100 : ({ Demolition: 100, Framing: 90, Electrical: 30, Plumbing: 30, 'Project Management': 35, Credits: 100 } as Record<string, number>)[l.group] ?? 10);
  job('j12', 'c1', [
    { n: 1, date: '2026-10-12', title: 'Deposit', notes: deposit, budgets: ['bud-j12'], pct: flat(10), status: 'Sent', pays: [['2026-10-20', 'Check', '1042', 'rest']] },
    { n: 2, date: '2026-11-15', title: 'Progress billing — November', budgets: ['bud-j12', 'co-j12-1'], pct: lincolnNov, status: 'Sent', pays: [['2026-11-24', 'ACH', 'HX-55120', 19500]] },
    { n: 3, date: '2026-11-26', title: 'Progress billing — December', budgets: ['bud-j12', 'co-j12-1'], pct: lincolnDec, status: 'Draft' },
  ]);
  // 538 Market: first bill paid, second sent and not yet due
  job('j8', 'c6', [
    { n: 1, date: '2026-11-02', title: 'Progress billing — demo & rough-in', budgets: ['d9'], pct: (l) => (l.group === 'Demolition' ? 100 : 50), status: 'Sent', pays: [['2026-11-09', 'Check', '3310', 'rest']] },
    { n: 2, date: '2026-11-20', title: 'Progress billing — tile', budgets: ['d9'], pct: (l) => (l.group === 'Demolition' ? 100 : 75), status: 'Sent' },
  ]);
  // 2200 Mesa ADU: two paid, the third overdue with a partial payment
  job('j9', 'c3', [
    { n: 1, date: '2026-09-14', title: 'Deposit', notes: deposit, budgets: ['bud-j9'], pct: flat(10), status: 'Sent', pays: [['2026-09-18', 'Check', '2207', 'rest']] },
    { n: 2, date: '2026-10-15', title: 'Progress billing — October', budgets: ['bud-j9'], pct: flat(30), status: 'Sent', pays: [['2026-10-28', 'ACH', 'NG-88231', 'rest']] },
    { n: 3, date: '2026-11-01', title: 'Progress billing — November', budgets: ['bud-j9'], pct: flat(45), status: 'Sent', pays: [['2026-11-20', 'Check', '2231', 6500]] },
  ]);
  // 1448 Elm: a long-running job billed monthly, latest bill just sent
  job('j11', 'c5', [
    { n: 1, date: '2026-06-01', title: 'Deposit', notes: deposit, budgets: ['bud-j11'], pct: flat(10), status: 'Sent', pays: [['2026-06-05', 'Wire', 'FW-40021', 'rest']] },
    { n: 2, date: '2026-07-31', title: 'Progress billing — July', budgets: ['bud-j11'], pct: flat(30), status: 'Sent', pays: [['2026-08-12', 'ACH', 'EL-10834', 'rest']] },
    { n: 3, date: '2026-09-30', title: 'Progress billing — September', budgets: ['bud-j11'], pct: flat(50), status: 'Sent', pays: [['2026-10-10', 'ACH', 'EL-11290', 65000], ['2026-10-24', 'ACH', 'EL-11402', 'rest']] },
    { n: 4, date: '2026-10-31', title: 'Progress billing — October', budgets: ['bud-j11'], pct: flat(65), status: 'Sent', pays: [['2026-11-12', 'ACH', 'EL-11877', 'rest']] },
    { n: 5, date: '2026-11-25', title: 'Progress billing — November', budgets: ['bud-j11'], pct: flat(70), status: 'Sent' },
  ]);
  // 87th St. ADU: deposit sent and overdue
  job('j7', 'c4', [{ n: 1, date: '2026-11-03', title: 'Deposit', notes: deposit, budgets: ['bud-j7'], pct: flat(10), status: 'Sent' }]);
  // Oak Avenue Bathrooms: deposit paid by card
  job('j6', 'c2', [{ n: 1, date: '2026-11-20', title: 'Deposit', notes: deposit, budgets: ['bud-j6'], pct: flat(10), status: 'Sent', pays: [['2026-11-24', 'Credit card', 'Visa ••4417', 'rest']] }]);

  return { invoices, payments };
}

// Sample cost codes: the usual ones, plus the ones the sample budgets add (when they're there).
const EXTRA: CostCode[] = [
  { id: 'cc-kitchen', number: '19', name: 'Kitchen' },
  { id: 'cc-doors', number: '20', name: 'Doors' },
  { id: 'cc-walls', number: '21', name: 'Walls' },
];

export function sampleCostCodes(db: Pick<Db, 'budgetLines'>): Pick<Db, 'costCodes'> {
  const used = new Set(db.budgetLines.map((l) => l.costCodeId));
  return { costCodes: [...DEFAULT_COST_CODES, ...EXTRA.filter((c) => used.has(c.id))] };
}

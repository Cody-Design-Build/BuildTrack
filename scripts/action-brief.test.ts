// Tests the cross-plugin action brief engine (src/core/action-brief.ts):
// active vs disabled plugins, projects/tasks, schedule, exact invoice/budget/bill rules,
// procurement at-risk items, mineOnly filtering, jobId filtering, sorting, and byJob roll-up.
// Run with `npx tsx scripts/action-brief.test.ts` or `node scripts/agent-test.mjs scripts/action-brief.test.ts`.
import { buildOperationsPulse, daysBetweenYmd } from '../src/core/action-brief';
import type { Db } from '../src/data';
import { withEveryList } from '../src/data';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import type { PluginBase } from '../src/plugins/sdk';
import type { ProcurementDb } from '../src/plugins/procurement/types';
import type { ScheduleDb } from '../src/plugins/schedule/types';
import type { TasksDb } from '../src/plugins/tasks/types';

// Minimal plugin bases matching BuildTrack's ids and dependencies (avoids Vite ?raw imports under tsx).
const TEST_PLUGINS: PluginBase[] = [
  { id: 'buildtrack.home', name: 'Home', description: '', core: true },
  { id: 'buildtrack.jobs', name: 'Jobs', description: '', core: true },
  { id: 'buildtrack.tasks', name: 'Tasks', description: '' },
  { id: 'buildtrack.schedule', name: 'Schedule', description: '' },
  { id: 'buildtrack.budgets', name: 'Budgets', description: '' },
  { id: 'buildtrack.invoices', name: 'Invoices', description: '', requires: ['buildtrack.budgets'] },
  { id: 'buildtrack.bills', name: 'Bills', description: '' },
  { id: 'buildtrack.procurement', name: 'Procurement', description: '' },
];

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

type FullDb = TasksDb & ScheduleDb & ProcurementDb;

function makeFixtureDb(): FullDb {
  const base = withEveryList({
    companyName: 'Test Build Co.',
    jobs: [
      { id: 'j1', name: 'Lincoln Remodel', address: '100 Lincoln', status: 'In Progress', total: 100000, projectedCost: 80000, start: '2026-10-01', end: '2027-03-01', progress: 40 },
      { id: 'j2', name: 'Oak ADU', address: '200 Oak', status: 'Pre-Construction', total: 50000, projectedCost: 40000, start: '2026-11-01', end: '2027-05-01', progress: 10 },
      { id: 'j3', name: 'Completed Deck', address: '300 Pine', status: 'Completed', total: 20000, projectedCost: 15000, start: '2026-01-01', end: '2026-06-01', progress: 100 },
    ],
    team: [
      { id: 'u1', name: 'Dana Cole', initials: 'DC', color: '#ea580c', email: 'dana@example.com' },
      { id: 'u2', name: 'Jordan Ellis', initials: 'JE', color: '#0284c7', email: 'jordan@example.com' },
    ],
    people: [
      { id: 'p1', firstName: 'Maya', lastName: 'Harper', email: 'maya@example.com', phone: '', address: '', notes: '' },
      { id: 'p2', firstName: 'Iris', lastName: 'Okafor', email: 'iris@example.com', phone: '', address: '', notes: '' },
    ],
    accounts: [
      { id: 'v1', name: 'Stoneworks Tile Co.', types: ['Vendor', 'Subcontractor'], phone: '', email: '', address: '', notes: '', color: '#c026d3' },
      { id: 'c1', name: 'Harper Household', types: ['Customer'], phone: '', email: '', address: '', notes: '', color: '#0284c7' },
    ],
    budgets: [
      // Approved exact-rule proposal for j1 ($10,000 price: 100 * 80 * 1.25)
      {
        id: 'b-approved',
        jobId: 'j1',
        kind: 'Proposal',
        number: '1-1',
        title: 'Base Scope',
        status: 'Approved',
        partyId: 'c1',
        notes: '',
        created: '2026-10-01T10:00:00',
        updated: '2026-10-02T10:00:00',
        moneyRule: 2,
      },
      // Unsigned sent proposal — stale (sent 8 days before 2026-12-07 = 2026-11-29)
      {
        id: 'b-sent-stale',
        jobId: 'j1',
        kind: 'Change Order',
        number: '1-2',
        title: 'Extra Tile Work',
        status: 'Sent',
        partyId: 'p1',
        notes: '',
        created: '2026-11-28T10:00:00',
        updated: '2026-11-29T10:00:00',
        statusDates: { Sent: '2026-11-29T14:00:00' },
        moneyRule: 2,
      },
      // Unsigned sent proposal — fresh (sent 2 days before 2026-12-07 = 2026-12-05)
      {
        id: 'b-sent-fresh',
        jobId: 'j2',
        kind: 'Proposal',
        number: '2-1',
        title: 'ADU Shell',
        status: 'Sent',
        partyId: 'c1',
        notes: '',
        created: '2026-12-04T10:00:00',
        updated: '2026-12-05T10:00:00',
        statusDates: { Sent: '2026-12-05T09:00:00' },
        moneyRule: 2,
      },
    ],
    budgetLines: [
      { id: 'bl1', budgetId: 'b-approved', group: 'Tile', costCodeId: 'cc1', name: 'Bath tile', description: '', costType: 'Subcontractor', quantity: 100, unit: 'sqft', unitCost: 80, markup: 25, vendorId: 'v1' },
      { id: 'bl2', budgetId: 'b-sent-stale', group: 'Tile', costCodeId: 'cc1', name: 'Niche upgrade', description: '', costType: 'Subcontractor', quantity: 1, unit: 'lump', unitCost: 2000, markup: 25, vendorId: 'v1' },
      { id: 'bl3', budgetId: 'b-sent-fresh', group: 'Framing', costCodeId: 'cc1', name: 'Shell framing', description: '', costType: 'Labor', quantity: 10, unit: 'hr', unitCost: 100, markup: 20, vendorId: '' },
    ],
    invoices: [
      // Sent invoice overdue by 6 days (due 2026-12-01), bills 50% of $10,000 = $5,000, with $1,500 partial payment -> $3,500 balance
      {
        id: 'inv-overdue',
        jobId: 'j1',
        number: '1-1',
        title: 'Progress Draw 1',
        status: 'Sent',
        partyId: 'c1',
        date: '2026-11-17',
        due: '2026-12-01',
        notes: '',
        budgetIds: ['b-approved'],
        progress: { bl1: 50 },
        billedFrom: {},
        billedCents: { bl1: { before: 0, now: 500000 } },
        detail: 'lines',
        created: '2026-11-17T10:00:00',
        updated: '2026-11-17T10:00:00',
      },
      // Sent invoice due in 3 days (due 2026-12-10), bills next 20% = $2,000
      {
        id: 'inv-due-soon',
        jobId: 'j1',
        number: '1-2',
        title: 'Progress Draw 2',
        status: 'Sent',
        partyId: 'c1',
        date: '2026-11-26',
        due: '2026-12-10',
        notes: '',
        budgetIds: ['b-approved'],
        progress: { bl1: 70 },
        billedFrom: { bl1: 50 },
        billedCents: { bl1: { before: 500000, now: 200000 } },
        detail: 'lines',
        created: '2026-11-26T10:00:00',
        updated: '2026-11-26T10:00:00',
      },
      // Draft invoice (should NOT appear)
      {
        id: 'inv-draft',
        jobId: 'j1',
        number: '1-3',
        title: 'Draft Draw',
        status: 'Draft',
        partyId: 'c1',
        date: '2026-12-01',
        due: '2026-12-02',
        notes: '',
        budgetIds: ['b-approved'],
        progress: { bl1: 80 },
        detail: 'lines',
        created: '2026-12-01T10:00:00',
        updated: '2026-12-01T10:00:00',
      },
      // Void invoice (should NOT appear)
      {
        id: 'inv-void',
        jobId: 'j1',
        number: '1-4',
        title: 'Void Draw',
        status: 'Void',
        partyId: 'c1',
        date: '2026-11-01',
        due: '2026-11-15',
        notes: '',
        budgetIds: ['b-approved'],
        progress: { bl1: 10 },
        detail: 'lines',
        created: '2026-11-01T10:00:00',
        updated: '2026-11-01T10:00:00',
      },
    ],
    payments: [
      { id: 'pay-inv-1', jobId: 'j1', invoiceId: 'inv-overdue', date: '2026-11-25', amount: 1500, method: 'Check', reference: '101', notes: '', created: '2026-11-25T10:00:00' },
      { id: 'pay-bill-1', jobId: 'j1', billId: 'bill-overdue', date: '2026-11-20', amount: 400, method: 'ACH', reference: 'A1', notes: '', created: '2026-11-20T10:00:00' },
    ],
    bills: [
      // Draft bill
      {
        id: 'bill-draft',
        jobId: 'j2',
        vendorId: 'v1',
        number: '2-1',
        vendorRef: 'SW-50',
        title: 'Tile deposit',
        status: 'Draft',
        date: '2026-12-05',
        due: '2027-01-04',
        lines: [{ id: 'bl-d1', description: 'Deposit', costCodeId: 'cc1', amount: 1200 }],
        notes: '',
        attachments: [],
        created: '2026-12-05T10:00:00',
        updated: '2026-12-05T10:00:00',
      },
      // Open overdue bill ($1,000 total - $400 paid = $600 balance, due 2026-12-02 = 5d overdue)
      {
        id: 'bill-overdue',
        jobId: 'j1',
        vendorId: 'v1',
        number: '1-1',
        vendorRef: 'SW-42',
        title: 'Rough material',
        status: 'Open',
        date: '2026-11-02',
        due: '2026-12-02',
        lines: [{ id: 'bl-o1', description: 'Mortar & trim', costCodeId: 'cc1', amount: 1000 }],
        notes: '',
        attachments: [],
        created: '2026-11-02T10:00:00',
        updated: '2026-11-02T10:00:00',
      },
      // Open not-yet-due bill (should NOT appear)
      {
        id: 'bill-future',
        jobId: 'j1',
        vendorId: 'v1',
        number: '1-2',
        vendorRef: 'SW-43',
        title: 'Future bill',
        status: 'Open',
        date: '2026-12-01',
        due: '2026-12-20',
        lines: [{ id: 'bl-f1', description: 'Future', costCodeId: 'cc1', amount: 500 }],
        notes: '',
        attachments: [],
        created: '2026-12-01T10:00:00',
        updated: '2026-12-01T10:00:00',
      },
    ],
  } as unknown as Db);

  return {
    ...base,
    projects: [
      { id: 'pr-blocked', name: 'Structural Revision', jobId: 'j1', status: 'Blocked', ownerId: 'u1', waitingOn: { side: 'party', partyId: 'p2', since: '2026-12-01', note: 'Need beam calc' }, targetDate: '2026-12-15', created: '2026-11-01T00:00:00', updated: '2026-12-01T00:00:00' },
      { id: 'pr-us-fresh', name: 'Tile Layout Signoff', jobId: 'j1', status: 'Active', ownerId: 'u2', waitingOn: { side: 'us', since: '2026-12-05', note: 'Send updated elevation' }, targetDate: '2026-12-20', created: '2026-11-10T00:00:00', updated: '2026-12-05T00:00:00' },
      { id: 'pr-us-stale', name: 'Electrical Panel Spec', jobId: 'j2', status: 'Active', ownerId: 'u1', waitingOn: { side: 'us', since: '2026-11-30', note: 'Confirm 200A load calc' }, targetDate: '2026-12-18', created: '2026-11-10T00:00:00', updated: '2026-11-30T00:00:00' },
      { id: 'pr-party-fresh', name: 'Paint Color Pick', jobId: 'j1', status: 'Waiting', ownerId: 'u2', waitingOn: { side: 'party', partyId: 'p1', since: '2026-12-05', note: 'Final swatches' }, targetDate: '2026-12-22', created: '2026-11-20T00:00:00', updated: '2026-12-05T00:00:00' },
      { id: 'pr-party-stale', name: 'City Permit Comments', jobId: 'j2', status: 'Waiting', ownerId: 'u1', waitingOn: { side: 'party', partyId: 'p2', since: '2026-11-28', note: 'Resubmittal review' }, targetDate: '2026-12-12', created: '2026-11-01T00:00:00', updated: '2026-11-28T00:00:00' },
      { id: 'pr-done', name: 'Demolition Closeout', jobId: 'j1', status: 'Done', ownerId: 'u1', waitingOn: { side: 'us', since: '2026-11-01', note: 'Old' }, targetDate: '2026-11-10', created: '2026-10-01T00:00:00', updated: '2026-11-10T00:00:00' },
    ],
    projectLinks: [],
    tasks: [
      { id: 't-overdue', name: 'Inspect footing rebar', partyId: '', jobId: 'j1', due: '2026-12-03', type: 'Field', assignees: ['u1'], done: false },
      { id: 't-today', name: 'Confirm cabinet delivery window', partyId: 'v1', jobId: 'j1', due: '2026-12-07', type: 'Procurement', assignees: ['u2'], done: false },
      { id: 't-soon', name: 'Walk framing with architect', partyId: 'p2', jobId: 'j2', due: '2026-12-11', type: 'Meeting', assignees: ['u1'], done: false, waitingOnParty: true },
      { id: 't-later', name: 'Final punch walk', partyId: 'p1', jobId: 'j1', due: '2026-12-28', type: 'Field', assignees: ['u1'], done: false },
      { id: 't-done', name: 'Order dumpster', partyId: '', jobId: 'j1', due: '2026-12-01', type: 'Field', assignees: ['u1'], done: true },
    ],
    scheduleEntries: [
      { id: 'se-slip', jobId: 'j1', name: 'Rough Plumbing', start: '2026-11-25', end: '2026-12-04', crewIds: ['u1'], progress: 70 },
      { id: 'se-upcoming', jobId: 'j2', name: 'Foundation Pour', start: '2026-12-10', end: '2026-12-14', crewIds: ['u2'], progress: 0 },
      { id: 'se-done', jobId: 'j1', name: 'Demo', start: '2026-11-01', end: '2026-11-10', crewIds: ['u1'], progress: 100 },
    ],
    selections: [
      { id: 'sel-blocked', title: 'Primary Bath Vanity', jobId: 'j1', area: 'Master Bath', trade: 'Cabinetry', product: 'Vanity 60"', finish: 'White Oak', unit: 'ea', supplierId: 'v1', productUrl: '', orderStatus: 'Blocked', orderedBy: 'CDB', orderIds: [], notes: '', updated: '2026-12-05T10:00:00' },
      { id: 'sel-needed', title: 'Shower Valve Rough-In', jobId: 'j1', area: 'Master Bath', trade: 'Plumbing', product: 'Thermostatic valve', finish: 'Brass', unit: 'ea', supplierName: 'Ferguson', productUrl: '', orderStatus: 'Not ordered', orderedBy: 'CDB', neededOnSite: '2026-12-12', orderIds: [], notes: '', updated: '2026-12-05T10:00:00' },
      { id: 'sel-ordered', title: 'Kitchen Faucet', jobId: 'j1', area: 'Kitchen', trade: 'Plumbing', product: 'Faucet', finish: 'Chrome', unit: 'ea', productUrl: '', orderStatus: 'Ordered', orderedBy: 'CDB', neededOnSite: '2026-12-09', orderIds: [], notes: '', updated: '2026-12-05T10:00:00' },
    ],
    orders: [
      { id: 'ord-blocked', title: 'Window Package PO #44', jobId: 'j2', status: 'Blocked', supplierId: 'v1', quoteNumber: 'Q-1', orderNumber: 'PO-44', total: 14500, notes: 'Waiting on shop drawing', updated: '2026-12-04T10:00:00' },
      { id: 'ord-ok', title: 'Hardware Order', jobId: 'j1', status: 'Ordered', supplierId: 'v1', quoteNumber: 'Q-2', orderNumber: 'PO-45', total: 800, notes: '', updated: '2026-12-04T10:00:00' },
    ],
  };
}

const TODAY = '2026-12-07';
const db = makeFixtureDb();
const allPlugins = activeOf(TEST_PLUGINS, normalizeChoices(undefined));

// 1. Date helper sanity (timezone-safe calendar day math, including DST boundaries)
check(daysBetweenYmd('2026-12-01', '2026-12-07') === 6, 'daysBetweenYmd computes exact positive days');
check(daysBetweenYmd('2026-12-07', '2026-12-07') === 0, 'daysBetweenYmd returns 0 for same day');
check(daysBetweenYmd('2026-03-07', '2026-03-09') === 2, 'daysBetweenYmd stays exact across US spring DST boundary');
check(daysBetweenYmd('2026-11-01', '2026-11-02') === 1, 'daysBetweenYmd stays exact across US fall DST boundary');

// 2. Full pulse with all plugins active
const pulse = buildOperationsPulse(db, allPlugins, { today: TODAY, actingUserId: 'u1' });
const findAction = (id: string) => pulse.needsAction.find((a) => a.id === id);
const findWait = (id: string) => pulse.waitingOnOthers.find((w) => w.id === id);

// Projects
const blocked = findAction('project-blocked:pr-blocked');
check(blocked?.severity === 'urgent' && blocked.category === 'project_blocked' && blocked.assignedToMe === true && blocked.href === '/projects/pr-blocked', 'blocked project is urgent, assignedToMe, links to projectHref');

const usFresh = findAction('project-waiting-us:pr-us-fresh');
check(usFresh?.severity === 'high' && usFresh.daysAge === 2 && usFresh.assignedToMe === false, 'fresh waiting-on-us project (< staleDays) is high severity');

const usStale = findAction('project-waiting-us:pr-us-stale');
check(usStale?.severity === 'urgent' && usStale.daysAge === 7 && usStale.assignedToMe === true, 'stale waiting-on-us project (>= staleDays) escalates to urgent');

const partyFreshWait = findWait('wait-project:pr-party-fresh');
check(partyFreshWait?.waitingOn === 'Maya Harper' && partyFreshWait.daysWaiting === 2 && !findAction('project-stale-wait:pr-party-fresh'), 'fresh waiting-on-party project appears only in waitingOnOthers');

const partyStaleWait = findWait('wait-project:pr-party-stale');
const partyStaleAction = findAction('project-stale-wait:pr-party-stale');
check(
  partyStaleWait?.daysWaiting === 9 &&
    partyStaleAction?.severity === 'high' &&
    partyStaleAction.category === 'project_stale_wait' &&
    partyStaleAction.title === 'Follow up: City Permit Comments' &&
    partyStaleAction.subtitle.includes('Iris Okafor') &&
    partyStaleAction.subtitle.includes('9d') &&
    partyStaleAction.subtitle.includes('Resubmittal review'),
  'stale waiting-on-party project appears in both waitingOnOthers and needsAction with Follow up title and party/days/note subtitle',
);

check(!findAction('project-waiting-us:pr-done') && !findAction('project-blocked:pr-done'), 'Done projects are ignored');

// Tasks
const tOverdue = findAction('task-overdue:t-overdue');
check(tOverdue?.severity === 'urgent' && tOverdue.daysAge === 4 && tOverdue.assignedToMe === true && tOverdue.href === '/projects?tab=tasks&id=t-overdue', 'overdue task is urgent with positive daysAge and task link');

const tToday = findAction('task-due-soon:t-today');
check(tToday?.severity === 'high' && tToday.daysAge === 0 && tToday.assignedToMe === false, 'due-today task is high severity with daysAge 0');

const tSoon = findAction('task-due-soon:t-soon');
const tSoonWait = findWait('wait-task:t-soon');
check(tSoon?.severity === 'normal' && tSoon.daysAge === -4 && tSoonWait?.kind === 'task' && tSoonWait.waitingOn === 'Iris Okafor', 'due-soon task is normal severity with negative daysAge and waitingOnParty surfaces in waitingOnOthers');

check(!findAction('task-due-soon:t-later') && !findAction('task-overdue:t-done'), 'far-future and completed tasks are excluded');

// Schedule
const seSlip = findAction('schedule-slipping:se-slip');
check(seSlip?.severity === 'high' && seSlip.daysAge === 3 && seSlip.assignedToMe === true && seSlip.href === '/jobs/j1/schedule', 'slipping schedule entry is high severity with job schedule link');

const seUp = findAction('schedule-upcoming:se-upcoming');
check(seUp?.severity === 'normal' && seUp.daysAge === -3 && seUp.href === '/jobs/j2/schedule', 'upcoming schedule entry within horizon is normal severity');
check(!findAction('schedule-slipping:se-done'), '100% complete schedule entries are excluded');

// Invoices (exact rules: $5,000 - $1,500 = $3,500 balance; $2,000 due soon)
const invOver = findAction('invoice-overdue:inv-overdue');
check(invOver?.severity === 'high' && invOver.daysAge === 6 && invOver.amount === 3500 && invOver.href === '/invoices/inv-overdue', 'overdue invoice uses exact invoiceMoney balance ($3,500)');

const invSoon = findAction('invoice-due-soon:inv-due-soon');
check(invSoon?.severity === 'normal' && invSoon.daysAge === -3 && invSoon.amount === 2000, 'due-soon invoice is normal severity with exact balance ($2,000)');

check(!findAction('invoice-overdue:inv-draft') && !findAction('invoice-overdue:inv-void'), 'Draft and Void invoices are excluded');

// Budgets (unsigned proposals)
const propStaleWait = findWait('wait-proposal:b-sent-stale');
const propStaleAct = findAction('proposal-unsigned:b-sent-stale');
check(
  propStaleWait?.kind === 'proposal' && propStaleWait.amount === 2500 && propStaleWait.daysWaiting === 8 &&
    propStaleAct?.severity === 'normal' && propStaleAct.category === 'proposal_unsigned' && propStaleAct.amount === 2500 && propStaleAct.href === '/budgets/b-sent-stale',
  'stale unsigned change order uses exact budgetTotals ($2,500) and appears in both waitingOnOthers and needsAction',
);

const propFreshWait = findWait('wait-proposal:b-sent-fresh');
check(propFreshWait?.amount === 1200 && propFreshWait.daysWaiting === 2 && !findAction('proposal-unsigned:b-sent-fresh'), 'fresh unsigned proposal appears only in waitingOnOthers');

// Bills
const billDraft = findAction('bill-draft:bill-draft');
check(billDraft?.severity === 'normal' && billDraft.category === 'bill_draft' && billDraft.amount === 1200 && billDraft.href === '/bills/bill-draft', 'draft vendor bill surfaces as normal bill_draft');

const billOver = findAction('bill-overdue:bill-overdue');
check(billOver?.severity === 'high' && billOver.category === 'bill_overdue' && billOver.daysAge === 5 && billOver.amount === 600 && billOver.href === '/bills/bill-overdue', 'overdue open vendor bill uses exact billMoney balance ($600)');
check(!findAction('bill-overdue:bill-future'), 'non-overdue open vendor bill is excluded');

// Procurement
const selBlocked = findAction('procurement-selection:sel-blocked');
const selNeeded = findAction('procurement-selection:sel-needed');
const ordBlocked = findAction('procurement-order:ord-blocked');
check(
  selBlocked?.severity === 'high' && selBlocked.category === 'procurement_risk' && selBlocked.href === '/procurement?selection=sel-blocked' &&
    selNeeded?.severity === 'high' && selNeeded.category === 'procurement_risk' &&
    ordBlocked?.severity === 'high' && ordBlocked.category === 'procurement_risk' && ordBlocked.href === '/procurement?tab=orders&order=ord-blocked' &&
    !findAction('procurement-selection:sel-ordered') && !findAction('procurement-order:ord-ok'),
  'procurement flags blocked selection, unordered needed-soon selection, and blocked order while ignoring ordered ones',
);

// Sorting: urgent before high before normal, then daysAge desc
const severities = pulse.needsAction.map((a) => a.severity);
const firstHigh = severities.indexOf('high');
const firstNormal = severities.indexOf('normal');
check(firstHigh > 0 && firstNormal > firstHigh && !severities.slice(firstHigh).includes('urgent') && !severities.slice(firstNormal).includes('high'), 'needsAction sorted strictly urgent -> high -> normal');
const urgentItems = pulse.needsAction.filter((a) => a.severity === 'urgent');
check(urgentItems[0]?.id === 'project-waiting-us:pr-us-stale' && urgentItems[1]?.id === 'project-blocked:pr-blocked' && urgentItems[2]?.id === 'task-overdue:t-overdue', 'urgent items sorted by daysAge desc (7d -> 6d -> 4d)');

// Summary counts match arrays
check(
  pulse.summary.totalActions === pulse.needsAction.length &&
    pulse.summary.waitingOnOthers === pulse.waitingOnOthers.length &&
    pulse.summary.urgent + pulse.summary.high + pulse.summary.normal === pulse.summary.totalActions,
  'summary totals match needsAction and waitingOnOthers lengths',
);

// 3. mineOnly filtering
const minePulse = buildOperationsPulse(db, allPlugins, { today: TODAY, actingUserId: 'u1', mineOnly: true });
check(
  minePulse.needsAction.length > 0 &&
    minePulse.needsAction.every((a) => a.assignedToMe) &&
    minePulse.waitingOnOthers.length > 0 &&
    minePulse.waitingOnOthers.every((w) => w.assignedToMe) &&
    !minePulse.needsAction.some((a) => a.id === 'task-due-soon:t-today' || a.id === 'invoice-overdue:inv-overdue'),
  'mineOnly filters needsAction and waitingOnOthers strictly to actingUserId items',
);

// 4. jobId filter & byJob roll-up
check(pulse.byJob.length === 2 && !pulse.byJob.some((j) => j.jobId === 'j3'), 'byJob excludes Completed jobs by default');
check(
  pulse.byJob[0].jobId === 'j1' &&
    pulse.byJob[0].urgentCount === 2 &&
    pulse.byJob[0].openTasks === 3 &&
    pulse.byJob[0].activeProjects === 3 &&
    pulse.byJob[0].topItems.length === 3,
  'byJob computes accurate counts, top 3 items, and sorts by urgentCount desc then actionCount desc',
);

const j2Pulse = buildOperationsPulse(db, allPlugins, { today: TODAY, jobId: 'j2', actingUserId: 'u1' });
check(
  j2Pulse.needsAction.every((a) => a.jobId === 'j2') &&
    j2Pulse.waitingOnOthers.every((w) => w.jobId === 'j2') &&
    j2Pulse.byJob.length === 1 &&
    j2Pulse.byJob[0].jobId === 'j2',
  'jobId filter limits needsAction, waitingOnOthers, and byJob to that single job',
);

// 5. Active vs disabled plugins (strict isolation!)
const withoutProcurement = activeOf(TEST_PLUGINS, normalizeChoices({ off: ['buildtrack.procurement'], roles: {} }));
const noProcPulse = buildOperationsPulse(db, withoutProcurement, { today: TODAY });
check(!noProcPulse.needsAction.some((a) => a.category === 'procurement_risk') && !noProcPulse.activePlugins.includes('buildtrack.procurement'), 'procurement off: zero procurement_risk items surfaced');

const withoutTasks = activeOf(TEST_PLUGINS, normalizeChoices({ off: ['buildtrack.tasks'], roles: {} }));
const noTasksPulse = buildOperationsPulse(db, withoutTasks, { today: TODAY });
check(
  !noTasksPulse.needsAction.some((a) => a.category.startsWith('project_') || a.category.startsWith('task_')) &&
    !noTasksPulse.waitingOnOthers.some((w) => w.kind === 'project' || w.kind === 'task') &&
    noTasksPulse.byJob.every((j) => j.openTasks === 0 && j.activeProjects === 0),
  'tasks off: zero project/task actions or waiting items surfaced',
);

const withoutSchedule = activeOf(TEST_PLUGINS, normalizeChoices({ off: ['buildtrack.schedule'], roles: {} }));
const noSchedPulse = buildOperationsPulse(db, withoutSchedule, { today: TODAY });
check(!noSchedPulse.needsAction.some((a) => a.category.startsWith('schedule_')), 'schedule off: zero schedule items surfaced');

const withoutInvoices = activeOf(TEST_PLUGINS, normalizeChoices({ off: ['buildtrack.invoices'], roles: {} }));
const noInvPulse = buildOperationsPulse(db, withoutInvoices, { today: TODAY });
check(!noInvPulse.needsAction.some((a) => a.category.startsWith('invoice_')), 'invoices off: zero invoice items surfaced');

const withoutBudgets = activeOf(TEST_PLUGINS, normalizeChoices({ off: ['buildtrack.budgets'], roles: {} }));
const noBudPulse = buildOperationsPulse(db, withoutBudgets, { today: TODAY });
check(
  !noBudPulse.needsAction.some((a) => a.category === 'proposal_unsigned' || a.category.startsWith('invoice_')) &&
    !noBudPulse.waitingOnOthers.some((w) => w.kind === 'proposal'),
  'budgets off: zero proposals (and dependent invoices) surfaced',
);

const withoutBills = activeOf(TEST_PLUGINS, normalizeChoices({ off: ['buildtrack.bills'], roles: {} }));
const noBillsPulse = buildOperationsPulse(db, withoutBills, { today: TODAY });
check(!noBillsPulse.needsAction.some((a) => a.category.startsWith('bill_')), 'bills off: zero bill items surfaced');

// 6. Missing optional plugin arrays on legacy Db do not throw
const bareDb = withEveryList({ companyName: 'Legacy Co.' } as unknown as Db);
const barePulse = buildOperationsPulse(bareDb, allPlugins, { today: TODAY });
check(barePulse.summary.totalActions === 0 && barePulse.summary.waitingOnOthers === 0 && barePulse.byJob.length === 0, 'handles Db missing optional plugin arrays cleanly');

console.log(failures ? `\n${failures} failed` : '\nAll action-brief checks passed');
process.exit(failures ? 1 : 0);

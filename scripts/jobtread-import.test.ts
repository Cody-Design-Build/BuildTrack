// Tests the generic JobTread → BuildTrack Phase 1 importer (src/importers/jobtread.ts)
// using 100% synthetic fixture data (zero company-specific records).
// Run with `node scripts/agent-test.mjs scripts/jobtread-import.test.ts`.

import {
  renderJobTreadAuditMarkdown,
  transformJobTreadSnapshot,
  type JobTreadImportConfig,
  type JobTreadSnapshot,
} from '../src/importers/jobtread';
import { moneyRule } from '../src/core/money-in/rules';
import { readBackup, readyDb, seed } from '../src/seed';

let passed = 0;
let failed = 0;

function check(cond: unknown, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✓ ${label}`);
  } else {
    failed++;
    console.error(`✗ ${label}${detail ? `: ${detail}` : ''}`);
  }
}

const cf = (name: string, value: unknown) => ({
  value,
  ...(typeof value === 'boolean' ? { booleanValue: value } : {}),
  customField: { name },
});

const SYNTHETIC_SNAPSHOT: JobTreadSnapshot = {
  extractedAt: '2026-12-01T12:00:00.000Z',
  organization: { id: 'org-1', name: 'Northstar Builders LLC - Lic# 5550101' },
  jobs: [
    {
      id: 'j-open-1',
      number: '101',
      name: 'Maple Ave  Kitchen',
      createdAt: '2026-09-10T10:00:00Z',
      projectedPrice: 120000,
      projectedCost: 92000,
      location: {
        id: 'loc-1',
        formattedAddress: '100 Maple Ave, Bekeley, CA 94704',
        account: { id: 'acc-hh', name: 'Miller Houshold', type: 'customer' },
      },
      customFieldValues: [cf('Status', 'In Progress')],
    },
    {
      id: 'j-open-2',
      number: '102',
      name: 'Cedar St Bathroom',
      createdAt: '2026-10-05T10:00:00Z',
      projectedPrice: 48000,
      projectedCost: 36000,
      location: {
        id: 'loc-2',
        formattedAddress: '200 Cedar St, Oakland, CA 94610',
        account: { id: 'acc-solo', name: 'Alex Solo', type: 'customer' },
      },
      customFieldValues: [cf('Status', 'Estimating')],
    },
    {
      id: 'j-open-3',
      number: '103',
      name: 'Dual Role Studio',
      createdAt: '2026-11-01T10:00:00Z',
      projectedPrice: 75000,
      projectedCost: 58000,
      location: {
        id: 'loc-3',
        formattedAddress: '300 Pine St, Alameda, CA 94501',
        account: { id: 'acc-dual-cust', name: 'Spark Electric Co.', type: 'customer' },
      },
      customFieldValues: [cf('Status', 'Pre-Construction')],
    },
    {
      id: 'j-won-1',
      number: '090',
      name: 'Oak Rd Addition',
      createdAt: '2024-03-01T10:00:00Z',
      closedOn: '2024-11-15',
      projectedPrice: 215000,
      projectedCost: 170000,
      location: {
        id: 'loc-4',
        formattedAddress: '400 Oak Rd, Berkeley, CA 94705',
        account: { id: 'acc-comp', name: 'Tim (Summit Dev)', type: 'customer' },
      },
      customFieldValues: [cf('Status', 'Closed - Won/Completed')],
    },
    {
      id: 'j-lost-1',
      number: '091',
      name: 'Lost Bid House',
      createdAt: '2025-01-12T10:00:00Z',
      closedOn: '2025-02-01',
      projectedPrice: 90000,
      location: {
        id: 'loc-5',
        formattedAddress: '500 Elm St, Berkeley, CA 94705',
        account: { id: 'acc-lost', name: 'Lost Prospect', type: 'customer' },
      },
      customFieldValues: [cf('Status', 'Closed - Lost')],
    },
    {
      id: 'j-closed-stale-1',
      number: '092',
      name: 'Closed Stale Lead',
      createdAt: '2025-02-12T10:00:00Z',
      closedOn: '2025-03-01',
      projectedPrice: 50000,
      location: {
        id: 'loc-6',
        formattedAddress: '600 Elm St, Berkeley, CA 94705',
        account: { id: 'acc-lost', name: 'Lost Prospect', type: 'customer' },
      },
      customFieldValues: [cf('Status', 'Lead')],
    },
  ],
  accounts: [
    { id: 'acc-hh', name: 'Miller Houshold', type: 'customer', primaryContact: { id: 'c-hh-1', name: 'Pat Miller' } },
    { id: 'acc-solo', name: 'Alex Solo', type: 'customer', primaryLocation: { id: 'loc-2', formattedAddress: '200 Cedar St, Oakland, CA 94610' } },
    { id: 'acc-comp', name: 'Tim (Summit Dev)', type: 'customer' },
    { id: 'acc-dual-cust', name: 'Spark Electric Co.', type: 'customer' },
    { id: 'acc-lost', name: 'Lost Prospect', type: 'customer' },
    {
      id: 'acc-dual-vend',
      name: 'Spark Electric Co.',
      type: 'vendor',
      primaryContact: { id: 'c-dual-1', name: 'Casey Volt' },
      customFieldValues: [
        cf('Type', 'Subcontractor'),
        cf('Specialities', 'Electrical'),
        cf('CSLB Lic. #', '999888'),
        cf('Preferred Payment Type', 'Direct Deposit'),
        cf('SSN/EIN Type', 'EIN'),
        cf('SSN/EIN', '94-1112223'),
        cf('Direct Deposit Routing #', '121000358'),
        cf('Direct Deposit Account #', '000445566'),
        cf('W-9', true),
        cf('COI Expires', '2027-06-30'),
        cf('Email', 'office@spark.example.com'),
        cf('Phone', '510-555-0100'),
      ],
    },
    {
      id: 'acc-vend-r2',
      name: 'Bay Tile Supply',
      type: 'vendor',
      customFieldValues: [
        cf('Type', 'Supplier'),
        cf('Specialities', 'Tile'),
        cf('Preferred Payment Type', 'Chack'),
        cf('W-9', false),
      ],
    },
    {
      id: 'acc-vend-r3',
      name: 'Quiet Framing Co.',
      type: 'vendor',
      customFieldValues: [],
    },
    {
      id: 'acc-vend-stub',
      name: 'Corner Hardware Retail',
      type: 'vendor',
      customFieldValues: [],
    },
    {
      id: 'acc-vend-archived',
      name: 'Old Retired Plumber',
      type: 'vendor',
      archivedAt: '2024-05-01T00:00:00Z',
      customFieldValues: [cf('Type', 'Subcontractor')],
    },
  ],
  contacts: [
    {
      id: 'c-hh-1',
      firstName: 'Pat',
      lastName: 'Miller',
      account: { id: 'acc-hh', name: 'Miller Houshold', type: 'customer' },
      customFieldValues: [cf('Email', 'pat@miller.example.com'), cf('Phone', '510-555-0111')],
    },
    {
      id: 'c-hh-2',
      firstName: 'Jordan',
      lastName: 'Miller',
      account: { id: 'acc-hh', name: 'Miller Houshold', type: 'customer' },
      customFieldValues: [cf('Email', 'jordan@miller.example.com')],
    },
    {
      // Misplaced pro attached under homeowner account
      id: 'c-pro-1',
      firstName: 'Nina',
      lastName: 'Studio',
      account: { id: 'acc-hh', name: 'Miller Houshold', type: 'customer' },
      customFieldValues: [cf('Email', 'nina@studio.example.com')],
    },
    {
      // Test contact to drop
      id: 'c-test-drop',
      firstName: 'Test',
      lastName: 'Electrician',
      account: { id: 'acc-hh', name: 'Miller Houshold', type: 'customer' },
      customFieldValues: [cf('Email', 'admin@northstar.example.com')],
    },
    {
      id: 'c-solo-1',
      firstName: 'Alex',
      lastName: 'Solo',
      account: { id: 'acc-solo', name: 'Alex Solo', type: 'customer' },
      customFieldValues: [cf('Email', 'alex@solo.example.com')],
    },
    {
      // Shared email across dual-role customer + vendor accounts -> should dedupe into 1 Person
      id: 'c-dual-1',
      firstName: 'Casey',
      lastName: 'Volt',
      title: 'Owner',
      account: { id: 'acc-dual-vend', name: 'Spark Electric Co.', type: 'vendor' },
      customFieldValues: [cf('Email', 'casey@spark.example.com')],
    },
    {
      id: 'c-dual-2',
      firstName: 'Casey',
      lastName: 'Volt',
      account: { id: 'acc-dual-cust', name: 'Spark Electric Co.', type: 'customer' },
      customFieldValues: [cf('Email', 'casey@spark.example.com')],
    },
    {
      // Also linked to Summit Dev with same email as Quiet Framing -> tests cross-account dedupe
      id: 'c-comp-1',
      firstName: 'Tim',
      lastName: 'Builder',
      account: { id: 'acc-comp', name: 'Tim (Summit Dev)', type: 'customer' },
      customFieldValues: [cf('Email', 'shared@example.com')],
    },
    {
      id: 'c-r3-1',
      firstName: 'Tim',
      lastName: 'Builder',
      account: { id: 'acc-vend-r3', name: 'Quiet Framing Co.', type: 'vendor' },
      customFieldValues: [cf('Email', 'shared@example.com')],
    },
  ],
  documents: [
    {
      id: 'doc-1',
      type: 'vendorOrder',
      createdAt: '2026-10-01T00:00:00Z',
      account: { id: 'acc-dual-vend', name: 'Spark Electric Co.', type: 'vendor' },
      job: { id: 'j-open-1', name: 'Maple Ave Kitchen' },
    },
    {
      id: 'doc-2',
      type: 'vendorBill',
      createdAt: '2025-07-01T00:00:00Z',
      account: { id: 'acc-vend-r2', name: 'Bay Tile Supply', type: 'vendor' },
      job: { id: 'j-open-2', name: 'Cedar St Bathroom' },
    },
  ],
};

const CONFIG: JobTreadImportConfig = {
  includeCompletedJobs: true,
  vendorRing: 3,
  vendorActiveSinceYear: 2025,
  textReplacements: [
    { from: 'Houshold', to: 'Household' },
    { from: 'Bekeley', to: 'Berkeley' },
  ],
  accountRenames: {
    'Tim (Summit Dev)': 'Summit Dev',
  },
  soloHomeownerAccounts: ['Alex Solo'],
  mergeAccounts: [
    { into: 'Spark Electric Co.', from: ['Spark Electric Co.'], addTypes: ['Vendor', 'Subcontractor', 'Customer'] },
  ],
  separateAccountForContacts: [
    { email: 'nina@studio.example.com', accountName: 'Studio Design', accountTypes: ['Designer'], jobRole: 'Designer' },
  ],
  dropContacts: [
    { email: 'admin@northstar.example.com', name: 'Test Electrician', jobNumber: '101', reason: 'Test contact' },
  ],
};

// Base backup simulating a live company with team/skills/preferences + sample data to strip
const sampleBase = seed();
const liveBase = {
  ...sampleBase,
  companyName: 'Northstar Builders LLC',
  companyLicense: '5550101',
  team: [{ id: 'u-live-1', name: 'Owner One', initials: 'OO', color: '#ea580c', email: 'owner@northstar.example.com' }],
  skills: [
    {
      id: 'estimating-rules',
      name: 'estimating-rules',
      description: 'Custom estimating rules',
      body: '# Rules',
      updated: '2026-11-30',
      updatedBy: 'Owner One',
    },
  ],
};

// 1. Default run (Ring 3 + includeCompletedJobs=true)
const res = transformJobTreadSnapshot(SYNTHETIC_SNAPSHOT, CONFIG, liveBase);
const { db, audit } = res;

check(db.jobs.length === 4 && audit.importedJobs.open.length === 3 && audit.importedJobs.completed.length === 1 && audit.excludedJobs.length === 2, 'imports 3 open jobs + 1 completed history job and excludes Closed-Lost and closed stale-status jobs');
check(db.budgets.length === 0 && db.budgetLines.length === 0 && db.invoices.length === 0 && db.bills.length === 0 && db.expenses.length === 0, 'Phase 1 imports zero budgets/invoices/bills/expenses');
check(db.team.length === 1 && db.team[0].id === 'u-live-1' && db.skills.length === 1, 'preserves base backup team and skills while stripping sample records');

const mapleJob = db.jobs.find((j) => j.id === 'jt-job-j-open-1')!;
check(mapleJob.name === 'Maple Ave Kitchen' && mapleJob.address === '100 Maple Ave, Berkeley, CA 94704', 'applies text cleanup to job name and address');

const hhAcc = db.accounts.find((a) => a.name === 'Miller Household');
check(Boolean(hhAcc) && hhAcc!.types.includes('Customer'), 'normalizes typo in household account name');

const summitAcc = db.accounts.find((a) => a.name === 'Summit Dev');
check(Boolean(summitAcc), 'applies account rename rule');

const soloWrapper = db.accounts.find((a) => a.name === 'Alex Solo');
const soloPerson = db.people.find((p) => p.email === 'alex@solo.example.com');
const soloLink = db.jobLinks.find((l) => l.jobId === 'jt-job-j-open-2' && l.partyId === soloPerson?.id && l.role === 'Customer');
check(!soloWrapper && Boolean(soloPerson) && Boolean(soloLink), 'solo homeowner becomes standalone Person linked directly to Job without wrapper Account');

const sparkAccounts = db.accounts.filter((a) => a.name === 'Spark Electric Co.');
check(sparkAccounts.length === 1, 'merges dual-role account into 1 Account');
const spark = sparkAccounts[0];
check(
  spark.types.includes('Vendor') && spark.types.includes('Subcontractor') && spark.types.includes('Customer'),
  'merged dual-role account carries combined types',
);
check(
  spark.licenseNumber === '999888' &&
    spark.preferredPaymentMethod === 'ACH' &&
    spark.taxIdType === 'EIN' &&
    spark.taxId === '94-1112223' &&
    spark.bankRoutingNumber === '121000358' &&
    spark.bankAccountNumber === '000445566' &&
    spark.w9OnFile === true &&
    spark.insuranceExpiry === '2027-06-30' &&
    spark.trade === 'Electrical',
  'maps all JobTread vendor custom fields into structured Account Payment & Compliance fields',
);

const bayTile = db.accounts.find((a) => a.name === 'Bay Tile Supply')!;
check(bayTile.preferredPaymentMethod === 'Check' && bayTile.w9OnFile === false, 'maps typo payment method ("Chack" -> Check) and W-9=false');

const sepDesigner = db.accounts.find((a) => a.name === 'Studio Design');
const sepLink = db.jobLinks.find((l) => l.jobId === 'jt-job-j-open-1' && l.partyId === sepDesigner?.id && l.role === 'Designer');
check(Boolean(sepDesigner) && sepDesigner!.types.includes('Designer') && Boolean(sepLink), 'detaches misplaced pro into separate Designer Account + JobLink');

check(!db.people.some((p) => p.email === 'admin@northstar.example.com'), 'drops configured test contact');

const sharedPeople = db.people.filter((p) => p.email === 'shared@example.com');
const sharedMemberships = db.memberships.filter((m) => m.personId === sharedPeople[0]?.id);
check(sharedPeople.length === 1 && sharedMemberships.length === 2, 'deduplicates shared email into 1 Person with 2 Memberships');

const caseyPeople = db.people.filter((p) => p.email === 'casey@spark.example.com');
check(caseyPeople.length === 1, 'deduplicates dual-role account contact into 1 Person');

check(db.accounts.some((a) => a.name === 'Quiet Framing Co.'), 'Ring 3 includes vendor with saved contact');
check(!db.accounts.some((a) => a.name === 'Corner Hardware Retail'), 'excludes bare retail stub vendor');
check(!db.accounts.some((a) => a.name === 'Old Retired Plumber'), 'excludes archived vendor');

check(
  db.jobLinks.some((l) => l.jobId === 'jt-job-j-open-1' && l.partyId === spark.id && l.role === 'Subcontractor') &&
    db.jobLinks.some((l) => l.jobId === 'jt-job-j-open-2' && l.partyId === bayTile.id && l.role === 'Supplier'),
  'links open-job vendors to their respective open Jobs via JobLinks',
);

// 2. Toggleable options: Ring 2 + includeCompletedJobs=false
const resRing2 = transformJobTreadSnapshot(SYNTHETIC_SNAPSHOT, { ...CONFIG, vendorRing: 2, includeCompletedJobs: false }, liveBase);
check(resRing2.db.jobs.length === 3 && resRing2.audit.importedJobs.completed.length === 0, 'includeCompletedJobs=false excludes completed jobs');
check(!resRing2.db.accounts.some((a) => a.name === 'Quiet Framing Co.'), 'vendorRing=2 excludes contact-only Ring 3 vendors');

// 3. Deterministic IDs / idempotency
const resAgain = transformJobTreadSnapshot(SYNTHETIC_SNAPSHOT, CONFIG, liveBase);
check(JSON.stringify(resAgain.db) === JSON.stringify(db), 'transform is 100% deterministic and idempotent');

// 4. Backup validation round-trip (readBackup + readyDb)
const roundTripped = readyDb(readBackup(JSON.stringify(db)));
check(
  roundTripped.jobs.length === db.jobs.length &&
    roundTripped.accounts.length === db.accounts.length &&
    roundTripped.people.length === db.people.length,
  'generated backup passes readBackup() and readyDb() validation cleanly',
);

// 5. Markdown audit report rendering
const md = renderJobTreadAuditMarkdown(res);
check(
  md.includes('# JobTread → BuildTrack Phase 1 Migration Audit') &&
    md.includes('Imported Open Jobs (3)') &&
    md.includes('Merged Dual-Role Accounts (1)') &&
    md.includes('Excluded Vendors (2)'),
  'renders complete Markdown audit report',
);

// 6. Phase 2: 1:1 Cost Codes + Approved Proposals, Change Orders, and Selections-as-Change-Orders
const PHASE2_SNAPSHOT: JobTreadSnapshot = {
  ...SYNTHETIC_SNAPSHOT,
  costCodes: [
    { id: 'cc-000', number: '000', name: 'Uncategorized', isActive: true },
    { id: 'cc-310', number: '310', name: 'Framing', isActive: true },
    { id: 'cc-410', number: '410', name: 'Plumbing', isActive: true },
    { id: 'cc-999', number: '999', name: 'Inactive Old', isActive: false },
  ],
  customerOrders: [
    {
      id: 'co-prop-1',
      number: 1,
      name: 'Proposal',
      status: 'approved',
      createdAt: '2026-09-12T10:00:00Z',
      issueDate: '2026-09-12',
      signedAt: '2026-09-15T18:00:00Z',
      cost: 100000,
      price: 120000,
      subject: 'Kitchen Remodel Scope',
      description: 'Full kitchen renovation.',
      job: { id: 'j-open-1', number: '101', name: 'Maple Ave Kitchen' },
      costGroups: [{ id: 'g-1', name: 'Framing', position: 'a', parentCostGroup: { id: 'g-root', name: 'Kitchen' } }],
      costItems: [
        {
          id: 'it-1',
          name: 'Rough Framing',
          quantity: null, // lump sum
          unitCost: 80000,
          unitPrice: 100000,
          cost: 80000,
          price: 100000,
          isSelected: true,
          position: 'a',
          costCode: { id: 'cc-310', number: '310', name: 'Framing' },
          costType: { name: 'Labor' },
          unit: { name: 'Lump Sum' },
          costGroup: { id: 'g-1', name: 'Framing', parentCostGroup: { id: 'g-root', name: 'Kitchen' } },
        },
        {
          id: 'it-2',
          name: 'Tile Allowance',
          quantity: 1,
          unitCost: 20000,
          unitPrice: 20000,
          cost: 20000,
          price: 20000,
          isSelected: true,
          position: 'b',
          costCode: { id: 'cc-000', number: '000', name: 'Uncategorized' },
          costType: { name: 'Allowance' },
          unit: null,
          costGroup: { id: 'g-1', name: 'Framing', parentCostGroup: { id: 'g-root', name: 'Kitchen' } },
        },
        {
          // Unselected optional item -> filtered out because selected items match doc.price ($120,000)
          id: 'it-unselected',
          name: 'Optional Wine Fridge',
          quantity: 1,
          unitCost: 5000,
          unitPrice: 6000,
          cost: 5000,
          price: 6000,
          isSelected: false,
          position: 'c',
          costCode: { id: 'cc-000', number: '000', name: 'Uncategorized' },
          costType: { name: 'Materials' },
        },
      ],
    },
    {
      id: 'co-sel-1',
      number: 2,
      name: 'Selections',
      status: 'approved',
      createdAt: '2026-09-20T10:00:00Z',
      signedAt: '2026-09-21T10:00:00Z',
      cost: 1500,
      price: 1500,
      subject: 'Plumbing Fixtures',
      job: { id: 'j-open-1', number: '101', name: 'Maple Ave Kitchen' },
      costItems: [
        {
          id: 'it-sel-1',
          name: 'Brass Faucet Upgrade',
          quantity: 1,
          unitCost: 1500,
          unitPrice: 1500,
          cost: 1500,
          price: 1500,
          isSelected: true,
          costCode: { id: 'cc-410', number: '410', name: 'Plumbing' },
          costType: { name: 'Materials' },
          unit: { name: 'Each' },
        },
      ],
    },
    {
      id: 'co-credit-1',
      number: 3,
      name: 'Change Order',
      status: 'approved',
      createdAt: '2026-10-01T10:00:00Z',
      signedAt: '2026-10-02T10:00:00Z',
      cost: 15000,
      price: -21715, // credit line (-22500) + zero-cost nonzero-price line (+785)
      subject: 'Scope Credit & Accessory',
      job: { id: 'j-open-2', number: '102', name: 'Cedar St Bathroom' },
      costItems: [
        {
          id: 'it-cred-1',
          name: 'Drywall Credit',
          quantity: null,
          unitCost: 15000,
          unitPrice: -22500,
          cost: 15000,
          price: -22500,
          isSelected: true,
          costCode: { id: 'cc-000', number: '000', name: 'Uncategorized' },
          costType: { name: 'Materials' },
        },
        {
          id: 'it-zero-cost',
          name: 'Accessory Install',
          quantity: 0,
          unitCost: 0,
          unitPrice: 785,
          cost: 0,
          price: 785,
          isSelected: true,
          costCode: { id: 'cc-410', number: '410', name: 'Plumbing' },
          costType: { name: 'Labor' },
        },
      ],
    },
    {
      // Pending & denied should be skipped by default (approved only)
      id: 'co-pending-1',
      number: 4,
      name: 'Proposal',
      status: 'pending',
      createdAt: '2026-10-05T10:00:00Z',
      cost: 10000,
      price: 12000,
      job: { id: 'j-open-1', number: '101', name: 'Maple Ave Kitchen' },
      costItems: [],
    },
    {
      id: 'co-denied-1',
      number: 5,
      name: 'Change Order',
      status: 'denied',
      createdAt: '2026-10-06T10:00:00Z',
      cost: 5000,
      price: 6000,
      job: { id: 'j-open-1', number: '101', name: 'Maple Ave Kitchen' },
      costItems: [],
    },
  ],
};

const p2 = transformJobTreadSnapshot(PHASE2_SNAPSHOT, CONFIG, liveBase);
check(p2.db.costCodes.length === 3 && p2.db.costCodes[0].number === '000' && !p2.db.costCodes.some((c) => c.number === '999'), 'Phase 2 copies active JobTread cost codes 1:1');
check(p2.db.budgets.length === 3 && p2.audit.budgets?.proposalsImported === 1 && p2.audit.budgets?.changeOrdersImported === 2 && p2.audit.budgets?.selectionsAsChangeOrders === 1, 'Phase 2 imports only approved Proposals, Change Orders, and Selections-as-Change-Orders');

const p2Prop = p2.db.budgets.find((b) => b.id === 'jt-bud-co-prop-1')!;
const p2PropLines = p2.db.budgetLines.filter((l) => l.budgetId === p2Prop.id);
const p2PropTotals = moneyRule(p2Prop).totals(p2PropLines);
check(
  p2Prop.kind === 'Proposal' &&
    p2Prop.number === '101-1' &&
    p2Prop.moneyRule === 2 &&
    p2PropLines.length === 2 &&
    p2PropLines[0].group === 'Kitchen — Framing' &&
    p2PropLines[1].allowance === true &&
    p2PropTotals.cost === 100000 &&
    p2PropTotals.price === 120000,
  'Phase 2 Proposal maps nested groups, allowances, filters unselected options, and hits exact penny totals',
);

const p2Sel = p2.db.budgets.find((b) => b.id === 'jt-bud-co-sel-1')!;
check(p2Sel.kind === 'Change Order' && p2Sel.title === 'Selection — Plumbing Fixtures', 'Phase 2 maps Selection as Change Order with "Selection" clearly in title');

const p2Cred = p2.db.budgets.find((b) => b.id === 'jt-bud-co-credit-1')!;
const p2CredLines = p2.db.budgetLines.filter((l) => l.budgetId === p2Cred.id);
const p2CredTotals = moneyRule(p2Cred).totals(p2CredLines);
check(
  p2Cred.partyId === p2.db.people.find((p) => p.email === 'alex@solo.example.com')?.id &&
    p2CredTotals.price === -21715 &&
    (p2.audit.budgets?.budgetNotes.length ?? 0) === 1,
  'Phase 2 handles solo homeowner partyId, credit line, and zero-cost fallback with exact price parity',
);

const p2MapleJob = p2.db.jobs.find((j) => j.id === 'jt-job-j-open-1')!;
check(p2MapleJob.total === 121500, `Phase 2 syncs job.total to sum of approved budgets ($121,500, got $${p2MapleJob.total})`);

const p2RoundTrip = readyDb(readBackup(JSON.stringify(p2.db)));
check(
  p2RoundTrip.budgets.length === 3 && p2RoundTrip.budgetLines.length === 5 && p2RoundTrip.costCodes.length === 3,
  'Phase 2 backup passes readBackup() / readyDb() cleanly',
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

// Tests the generic JobTread → BuildTrack Phase 1 importer (src/importers/jobtread.ts)
// using 100% synthetic fixture data (zero company-specific records).
// Run with `node scripts/agent-test.mjs scripts/jobtread-import.test.ts`.

import {
  renderJobTreadAuditMarkdown,
  transformJobTreadSnapshot,
  type JobTreadImportConfig,
  type JobTreadSnapshot,
} from '../src/importers/jobtread';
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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

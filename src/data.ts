import type { Budget, BudgetLine, CostCode, Invoice } from './core/money-in/types';
import type { Bill, Expense } from './core/money-out/types';
import type { About, Note } from './core/notes/types';
import type { BundleFile, BundleVersion } from './core/documents/bundle';
import type { InstalledPlugin, PluginProposal } from './plugins/installed';
import type { Look, Preferences } from './theming/types';

// The app's data model and the core sample data. Records more than one plugin needs are declared in
// their core area (e.g. src/core/money-in/types.ts), the rest beside their plugin (e.g.
// src/plugins/bids/types.ts); each adds its own sample records (see src/seed.ts).
//
// PEOPLE are standalone records. ACCOUNTS are any organisation or household we deal with
// (customers, vendors, subcontractors, architects…), tagged with one or more types.
// A person can belong to any number of accounts through a MEMBERSHIP (with a title), and
// both people and accounts are linked to jobs through JOB LINKS, each with a role.
// Documents, tasks and activity point at a "party": the id of a person or an account.

export interface Person {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  notes: string;
  color?: string; // avatar colour
}

export const TAX_ID_TYPES = ['EIN', 'SSN'] as const;
export type TaxIdType = (typeof TAX_ID_TYPES)[number];

export interface Account {
  id: string;
  name: string;
  types: string[]; // e.g. ["Customer"], ["Vendor", "Subcontractor"]
  phone: string;
  email: string;
  address: string;
  notes: string;
  color: string;
  trade?: string; // e.g. "Tile"
  // Vendor payout, tax & compliance fields (all optional for backwards compatibility)
  licenseNumber?: string; // e.g. CSLB Lic. #
  preferredPaymentMethod?: PaymentMethod;
  taxIdType?: TaxIdType;
  taxId?: string; // EIN or SSN
  bankRoutingNumber?: string;
  bankAccountNumber?: string;
  w9OnFile?: boolean;
  insuranceExpiry?: string; // yyyy-mm-dd (COI expiry)
}

/** A person's place in an account, e.g. Ana Mendes is the Estimator at Stoneworks Tile Co. */
export interface Membership {
  id: string;
  personId: string;
  accountId: string;
  title: string;
  primary: boolean; // the main person to contact at this account
}

/** A person or account involved in a job, e.g. Maya Harper is the Customer on 2243 Lincoln. */
export interface JobLink {
  id: string;
  jobId: string;
  partyId: string; // person id or account id
  role: string;
}

export const ACCOUNT_TYPES = ['Customer', 'Vendor', 'Subcontractor', 'Supplier', 'Architect', 'Designer', 'Engineer', 'Lender', 'Other'];

export const JOB_ROLES = ['Customer', 'Decision Maker', 'Site Contact', 'Billing Contact', 'Architect', 'Designer', 'Engineer', 'Subcontractor', 'Supplier', 'Inspector', 'Other'];

export type JobStatus =
  | 'Lead'
  | 'Estimating'
  | 'Negotiating'
  | 'Pre-Construction'
  | 'In Progress'
  | 'Punch List'
  | 'Completed';

export const JOB_STATUSES: { name: JobStatus; color: string }[] = [
  { name: 'Lead', color: '#dc2626' },
  { name: 'Estimating', color: '#ea580c' },
  { name: 'Negotiating', color: '#ca8a04' },
  { name: 'Pre-Construction', color: '#16a34a' },
  { name: 'In Progress', color: '#0284c7' },
  { name: 'Punch List', color: '#9333ea' },
  { name: 'Completed', color: '#4b5563' },
];

export interface Job {
  id: string;
  name: string;
  address: string; // job site
  status: JobStatus;
  total: number;
  projectedCost: number;
  start: string; // yyyy-mm-dd
  end: string;
  progress: number; // 0..100
}

export interface TeamMember {
  id: string;
  name: string;
  initials: string;
  color: string;
  email?: string; // the account that signs in as this person (shared data only)
}


/**
 * A file on a record. Uploaded, its bytes live in the file store (src/files.ts) under `fileId`.
 * Linked (isLinked), it lives elsewhere and `fileId` says where: 'dropbox:id:…' is a Dropbox file,
 * and the name, type, size and date are as they were when it was picked.
 */
export interface StoredFile {
  fileId: string;
  name: string;
  type: string;
  size: number;
  uploaded: string; // ISO datetime
}

/** Whether a file on a record is kept outside BuildTrack (in Dropbox) rather than uploaded. An uploaded file's id never has a colon (uid). */
export const isLinked = (fileId: string) => fileId.startsWith('dropbox:');


export const PAYMENT_METHODS = ['Check', 'ACH', 'Credit card', 'Cash', 'Wire', 'Other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Money moving against one document: received from a customer against an invoice (invoiceId),
 * or paid out to a vendor against a bill (billId). Exactly one of the two is set. A document
 * can take any number of payments; once they cover its amount it becomes Paid.
 */
export interface Payment {
  id: string;
  jobId: string;
  invoiceId?: string; // money in
  billId?: string; // money out
  date: string; // yyyy-mm-dd, when the money came in or went out
  amount: number;
  method: PaymentMethod;
  reference: string; // check number, transaction id, …
  notes: string;
  created: string; // ISO datetime
}


/** Something that happened to a document, shown in the Home activity feed. */
export interface Activity {
  id: string;
  date: string; // ISO datetime
  partyId: string;
  jobId: string;
  title: string; // who / which account
  doc: string; // e.g. "Proposal 135-4"
  amount: number;
  text: string; // e.g. "Marked as approved by Sam Ortiz"
  color: string; // icon colour
  budgetId?: string; // set for budget events, so a budget can show its own history
  invoiceId?: string; // likewise for invoices (payments too, under the invoice they paid)
  billId?: string; // and for vendor bills and the payments made on them
  bidPackageId?: string; // and for bid packages and their bids
}

/** Which plugins the company has turned off, and which it chose where several do the same job. */
export interface PluginChoices {
  off: string[];
  roles: Record<string, string>; // role id → plugin id
}

/**
 * A company's own version of a skill (Settings → Agents): a changed copy of a plugin's default
 * skill, a default it has turned off, or a skill of its own. See src/skills.ts.
 */
export interface SkillRecord {
  id: string; // the skill's name, so there's one record per skill
  name: string;
  description: string;
  body: string; // Markdown
  plugin?: string; // set when it changes (or turns off) a plugin's default skill
  off?: boolean; // a default skill the company doesn't want agents to use
  updated: string; // local date and time
  updatedBy: string; // who changed it last, e.g. "Dana Cole"
}

/**
 * A proposed change to a company skill, usually filed by an agent (propose_skill).
 * An owner or admin reviews the diff and approves or dismisses it in Settings → Agents.
 */
export interface SkillProposal {
  id: string;
  name: string;
  action: 'save' | 'reset';
  description: string;
  body: string;
  off?: boolean;
  reason: string;
  proposedBy: string;
  proposedAt: string;
  baseHash?: string;
}


/** A saved, immutable workspace backup checkpoint stored in the company's file store (src/files.ts). */
export interface BackupCheckpoint {
  id: string;
  name: string;
  note?: string;
  createdAt: string; // ISO datetime
  createdBy: string;
  counts: { jobs: number; accounts: number; people: number; documents: number; total: number };
  file: StoredFile;
}

/**
 * A company's data as every part of the app sees it: the lists core keeps, because more than one
 * module needs them. Every list is always there (src/seed.ts fills in any that saved data lacks).
 *
 * A list only one module needs isn't named here. The module declares its own view of the data
 * (e.g. `ScheduleDb = Db & { scheduleEntries: ScheduleEntry[] }` in its types.ts) and reads the
 * store through it (`useStoreOf<ScheduleDb>()`), so no other code can read or change that list:
 * it doesn't type-check. The records are in the same store and saved the same way.
 */
export interface Db {
  activity: Activity[];
  costCodes: CostCode[];
  budgets: Budget[];
  budgetLines: BudgetLine[];
  expenses: Expense[];
  invoices: Invoice[];
  payments: Payment[];
  bills: Bill[];
  people: Person[];
  accounts: Account[];
  memberships: Membership[];
  jobLinks: JobLink[];
  jobs: Job[];
  team: TeamMember[];
  /** Each person's saved look and presets (Settings → Appearance), so they follow them between devices. */
  preferences: Preferences[];
  /** The company's changes to agent skills; only owners and admins can change these. */
  skills: SkillRecord[];
  /** Pending skill edits proposed by agents; an owner or admin reviews and approves them in Settings → Agents. */
  skillProposals: SkillProposal[];
  /** Plugins the company installed (Settings → Plugins); only owners and admins can change these. */
  installedPlugins: InstalledPlugin[];
  /** Plugins proposed for installing, usually written by an agent; an owner or admin installs them. */
  pluginProposals: PluginProposal[];
  /** The log on jobs, people, companies and documents (src/core/notes/). */
  notes: Note[];
  /** Summaries of where things stand on jobs, people and companies, one per record. */
  abouts: About[];
  /** Uploaded versions of the company's document templates (src/core/documents/bundle.ts). */
  documentBundles: BundleVersion[];
  /** Their files, one record per distinct file (by its hash), shared between versions. */
  bundleFiles: BundleFile[];
  /** Named backup checkpoints saved from Settings → Data (snapshot bytes live in src/files.ts). */
  backupCheckpoints: BackupCheckpoint[];
  companyName: string;
  /** Contractor's licence number, shown on documents when set (Settings → General). */
  companyLicense?: string;
  /** Missing means every plugin is on (company-wide, so it syncs). */
  plugins?: PluginChoices;
  /** The company theme: the look people start with until they change their own. Missing means BuildTrack's own. */
  companyLook?: Look;
  /** The version of the document templates documents draw with (a documentBundles id). Missing means Standard. Only owners and admins can change it. */
  documentBundle?: string;
}

type ListName = { [K in keyof Db]-?: Db[K] extends unknown[] ? K : never }[keyof Db];
const LISTS: Record<ListName, true> = {
  activity: true, costCodes: true, budgets: true, budgetLines: true, expenses: true, invoices: true, payments: true, bills: true,
  people: true, accounts: true, memberships: true, jobLinks: true, jobs: true, team: true,
  preferences: true, skills: true, skillProposals: true, installedPlugins: true, pluginProposals: true, notes: true, abouts: true,
  documentBundles: true, bundleFiles: true, backupCheckpoints: true,
};
/** Every list in Db, by name. A module's own lists aren't here: its base names them (`collections`), see ALL_LISTS in seed.ts. */
export const LIST_NAMES = Object.keys(LISTS) as ListName[];

/**
 * The data with every list present, empty when missing. Data saved by older versions, and the
 * database (which keeps no rows for an empty list), can lack some; the app and the agent tools
 * read them all.
 */
export function withEveryList(db: Db, lists: readonly string[] = LIST_NAMES): Db {
  const full = db as unknown as Record<string, unknown>;
  const missing = lists.filter((k) => !Array.isArray(full[k]));
  return missing.length ? ({ ...full, ...Object.fromEntries(missing.map((k) => [k, []])) } as unknown as Db) : db;
}

export const AVATAR_COLORS = ['#c026d3', '#d97706', '#16a34a', '#e11d48', '#ea580c', '#0284c7', '#65a30d', '#7c3aed', '#0d9488'];

const acc = (id: string, types: string[], name: string, color: string, extra: Partial<Account> = {}): Account => ({
  id,
  types,
  name,
  color,
  phone: '',
  email: '',
  address: '',
  notes: '',
  ...extra,
});

const per = (id: string, firstName: string, lastName: string, extra: Partial<Person> = {}): Person => ({
  id,
  firstName,
  lastName,
  email: '',
  phone: '',
  address: '',
  notes: '',
  ...extra,
});

const mem = (personId: string, accountId: string, title = '', primary = false): Membership => ({ id: `m-${personId}-${accountId}`, personId, accountId, title, primary });

const link = (jobId: string, partyId: string, role: string): JobLink => ({ id: `l-${jobId}-${partyId}`, jobId, partyId, role });


/**
 * The core sample data: a made-up company with its team, contacts, jobs, documents and activity.
 * It ships with every install and appears in screenshots. Each plugin adds its own sample records
 * (its `sample` hook); seed() in src/seed.ts puts them together.
 */
export function coreSample(): Partial<Db> {
  return {
    companyName: 'Acme Design Build Co.',
    companyLicense: '123456',
    activity: [
      { id: 'a1', date: '2026-11-25T15:28:00', partyId: 'c6', jobId: 'j8', title: 'Sam Ortiz', doc: 'Proposal 135-4', amount: 64713, text: 'Marked as approved by Sam Ortiz for Sam Ortiz at 538 Market St', color: '#00c950' },
      { id: 'a2', date: '2026-11-25T14:59:00', partyId: 'c6', jobId: 'j8', title: 'Sam Ortiz', doc: 'Proposal 135-4', amount: 0, text: 'Marked as pending by Dana Cole for Sam Ortiz at 538 Market St', color: '#f0b100' },
      { id: 'a3', date: '2026-11-25T14:03:00', partyId: 'c6', jobId: 'j8', title: 'Sam Ortiz', doc: 'Proposal 135-4', amount: 0, text: 'Marked as draft by Dana Cole for Sam Ortiz at 538 Market St', color: '#2b7fff' },
      { id: 'a4', date: '2026-11-25T13:01:00', partyId: 'v3', jobId: 'j7', title: 'Payment applied to Bayline Drywall', doc: 'Bill 134-50', amount: 3900, text: 'Applied by Dana Cole for Patel Household at 1079 87th St', color: '#fb2c36' },
      { id: 'a5', date: '2026-11-24T21:53:00', partyId: 'v1', jobId: 'j12', title: 'Stoneworks Tile Co.', doc: 'Bid Request 133-85', amount: 0, text: 'Marked as pending by Kai Brooks for Harper Household at 2243 Lincoln Way', color: '#f0b100' },
      { id: 'a6', date: '2026-11-24T21:31:00', partyId: 'v1', jobId: 'j12', title: 'Stoneworks Tile Co.', doc: 'Bid Request 133-85', amount: 0, text: 'Created by Kai Brooks for Harper Household at 2243 Lincoln Way', color: '#2b7fff' },
    ],
    team: [
      { id: 'u1', name: 'Dana Cole', initials: 'DC', color: '#ea580c' },
      { id: 'u2', name: 'Jordan Ellis', initials: 'JE', color: '#e11d48' },
      { id: 'u3', name: 'Alex Chen', initials: 'AC', color: '#ea580c' },
      { id: 'u4', name: 'Kai Brooks', initials: 'K', color: '#d97706' },
    ],
    accounts: [
      acc('c1', ['Customer'], 'Harper Household', '#0284c7', { phone: '(415) 555-0141', email: 'maya.harper@example.com', address: '2243 Lincoln Way' }),
      acc('c2', ['Customer'], 'Rivera Household', '#d97706', { phone: '(415) 555-0172', address: '40 Oak Avenue' }),
      acc('c3', ['Customer'], 'Northgate Homes', '#16a34a', { phone: '(510) 555-0110', email: 'office@example.com', address: '900 Bay Street', notes: 'Developer \u2014 several ADU projects.' }),
      acc('c4', ['Customer'], 'Patel Household', '#65a30d', { address: '1079 87th Street' }),
      acc('c5', ['Customer'], 'Kim & Lee', '#7c3aed', { address: '1448 Elm Street' }),
      acc('c6', ['Customer'], 'Sam Ortiz', '#0d9488', { address: '538 Market Street' }),
      acc('c7', ['Customer'], 'Brooks Family', '#e11d48', { address: '77 Juniper Street' }),
      acc('c8', ['Customer'], 'Nguyen Household', '#ea580c', { address: '235 Cedar Street' }),
      acc('c9', ['Customer'], 'Morgan & Pat', '#c026d3', { address: '344 Hill Street' }),
      acc('c10', ['Customer'], 'Bright Lights Inc.', '#ca8a04', { address: '739 Bay Road' }),
      acc('c11', ['Customer'], 'Romero Household', '#0284c7', { address: '12 Vista Court' }),
      acc('v1', ['Vendor', 'Subcontractor'], 'Stoneworks Tile Co.', '#c026d3', {
        phone: '(650) 555-0186',
        email: 'sales@example.com',
        trade: 'Tile',
        licenseNumber: 'CA-984321',
        preferredPaymentMethod: 'ACH',
        taxIdType: 'EIN',
        taxId: '94-0001842',
        bankRoutingNumber: '121000358',
        bankAccountNumber: '0004829173',
        w9OnFile: true,
        insuranceExpiry: '2027-06-30',
      }),
      acc('v2', ['Vendor', 'Subcontractor'], 'Fresh Coat Painting', '#ea580c', {
        phone: '(415) 555-0133',
        trade: 'Painting',
        licenseNumber: 'CA-1042876',
        preferredPaymentMethod: 'Check',
        taxIdType: 'EIN',
        taxId: '94-0002910',
        w9OnFile: true,
        insuranceExpiry: '2026-12-20',
      }),
      acc('v3', ['Vendor', 'Subcontractor'], 'Bayline Drywall', '#16a34a', {
        trade: 'Drywall',
        licenseNumber: 'CA-872104',
        preferredPaymentMethod: 'Check',
        w9OnFile: false,
      }),
      acc('v4', ['Vendor', 'Subcontractor'], 'Summit Electric', '#0284c7', {
        trade: 'Electrical',
        licenseNumber: 'CA-915620',
        preferredPaymentMethod: 'ACH',
        taxIdType: 'EIN',
        taxId: '94-0004418',
        bankRoutingNumber: '021000021',
        bankAccountNumber: '0009182746',
        w9OnFile: true,
        insuranceExpiry: '2027-03-15',
      }),
      acc('v5', ['Vendor', 'Subcontractor'], 'Valley Plumbing', '#e11d48', {
        trade: 'Plumbing',
        licenseNumber: 'CA-1102934',
        preferredPaymentMethod: 'ACH',
        taxIdType: 'EIN',
        taxId: '94-0005129',
        w9OnFile: true,
        insuranceExpiry: '2026-11-15',
      }),
      acc('v6', ['Vendor', 'Subcontractor'], 'Brightline Electric', '#ca8a04', {
        phone: '(510) 555-0164',
        email: 'bids@example.com',
        trade: 'Electrical',
        preferredPaymentMethod: 'Wire',
        w9OnFile: true,
        insuranceExpiry: '2027-09-01',
      }),
      acc('v7', ['Vendor', 'Subcontractor'], 'Pacific Plumbing Co.', '#0d9488', {
        phone: '(415) 555-0119',
        email: 'estimating@example.com',
        trade: 'Plumbing',
        licenseNumber: 'CA-998120',
        preferredPaymentMethod: 'Check',
        w9OnFile: true,
      }),
      acc('v8', ['Vendor', 'Subcontractor'], 'Coastal Drywall', '#7c3aed', {
        phone: '(650) 555-0177',
        trade: 'Drywall',
        preferredPaymentMethod: 'Check',
      }),
      acc('a1', ['Architect'], 'Lumen Architecture', '#7c3aed', { phone: '(415) 555-0190', email: 'studio@example.com', address: '18 Brannan Street' }),
    ],
    people: [
      per('p1', 'Maya', 'Harper', { email: 'maya.harper@example.com', phone: '(415) 555-0141' }),
      per('p2', 'Jon', 'Harper', { email: 'jon.harper@example.com', color: '#16a34a' }),
      per('p3', 'Elena', 'Rivera', { phone: '(415) 555-0172' }),
      per('p4', 'Grace', 'Wu', { email: 'grace@example.com' }),
      per('p5', 'Ravi', 'Patel'),
      per('p6', 'Nora', 'Kim'),
      per('p7', 'Ben', 'Lee', { color: '#ea580c' }),
      per('p8', 'Sam', 'Ortiz'),
      per('p9', 'Gabe', 'Brooks'),
      per('p10', 'Lan', 'Nguyen'),
      per('p11', 'Morgan', 'Price'),
      per('p12', 'Tim', 'Shaw'),
      per('p13', 'Luis', 'Romero', { email: 'luis.home@example.com' }),
      per('p20', 'Ana', 'Mendes', { email: 'sales@example.com', phone: '(650) 555-0186' }),
      per('p21', 'Daniel', 'Lima'),
      per('p23', 'Owen', 'Marsh'),
      per('p24', 'Priya', 'Nair'),
      per('p25', 'Neil', 'Baker'),
      per('p30', 'Iris', 'Okafor', { email: 'iris@example.com' }),
    ],
    memberships: [
      mem('p1', 'c1', '', true),
      mem('p2', 'c1'),
      mem('p3', 'c2', '', true),
      mem('p4', 'c3', 'Project Manager', true),
      mem('p5', 'c4', '', true),
      mem('p6', 'c5', '', true),
      mem('p7', 'c5'),
      mem('p8', 'c6', '', true),
      mem('p9', 'c7', '', true),
      mem('p10', 'c8', '', true),
      mem('p11', 'c9', '', true),
      mem('p12', 'c10', 'Owner', true),
      mem('p13', 'c11', '', true),
      mem('p20', 'v1', 'Estimator', true),
      mem('p21', 'v1', 'Project Lead'),
      mem('p13', 'v2', 'Owner', true),
      mem('p23', 'v3', '', true),
      mem('p24', 'v4', '', true),
      mem('p25', 'v5', '', true),
      mem('p30', 'a1', 'Principal Architect', true),
    ],
    jobLinks: [
      link('j1', 'c7', 'Customer'),
      link('j1', 'p9', 'Customer'),
      link('j2', 'c6', 'Customer'),
      link('j2', 'p8', 'Customer'),
      link('j3', 'c8', 'Customer'),
      link('j3', 'p10', 'Customer'),
      link('j4', 'c9', 'Customer'),
      link('j4', 'p11', 'Customer'),
      link('j5', 'c10', 'Customer'),
      link('j5', 'p12', 'Customer'),
      link('j6', 'c2', 'Customer'),
      link('j6', 'p3', 'Customer'),
      link('j7', 'c4', 'Customer'),
      link('j7', 'p5', 'Customer'),
      link('j8', 'c6', 'Customer'),
      link('j8', 'p8', 'Customer'),
      link('j9', 'c3', 'Customer'),
      link('j9', 'p4', 'Customer'),
      link('j10', 'c3', 'Customer'),
      link('j10', 'p4', 'Customer'),
      link('j11', 'c5', 'Customer'),
      link('j11', 'p6', 'Customer'),
      link('j11', 'p7', 'Customer'),
      link('j12', 'c1', 'Customer'),
      link('j12', 'p1', 'Customer'),
      link('j12', 'p2', 'Customer'),
      link('j12', 'a1', 'Architect'),
      link('j12', 'p30', 'Architect'),
      link('j12', 'v1', 'Subcontractor'),
      link('j12', 'v2', 'Subcontractor'),
      link('j12', 'v4', 'Subcontractor'),
      link('j8', 'v5', 'Subcontractor'),
      link('j11', 'v2', 'Subcontractor'),
    ],
    jobs: [
    { id: 'j1', name: '77 Juniper - Addition & Remodel', address: '77 Juniper Street', status: 'Lead', total: 0, projectedCost: 0, start: '2027-01-11', end: '2027-05-28', progress: 0 },
    { id: 'j2', name: '697 Ridge - Remodel', address: '697 Ridge Road', status: 'Estimating', total: 0, projectedCost: 54600, start: '2026-12-07', end: '2027-02-26', progress: 0 },
    { id: 'j3', name: '235 Cedar - Pocket Door', address: '235 Cedar Street', status: 'Estimating', total: 0, projectedCost: 4950, start: '2026-12-14', end: '2026-12-18', progress: 0 },
    { id: 'j4', name: '344 Hill - Hillside Addition', address: '344 Hill Street', status: 'Negotiating', total: 0, projectedCost: 0, start: '2027-02-01', end: '2027-08-27', progress: 0 },
    { id: 'j5', name: '739 Bay - HVAC', address: '739 Bay Road', status: 'Negotiating', total: 0, projectedCost: 0, start: '2027-01-04', end: '2027-01-22', progress: 0 },
    { id: 'j6', name: 'Oak Avenue Bathrooms', address: '40 Oak Avenue', status: 'Pre-Construction', total: 85520, projectedCost: 62400, start: '2026-12-01', end: '2027-02-12', progress: 5 },
    { id: 'j7', name: '87th St. ADU', address: '1079 87th Street', status: 'Pre-Construction', total: 284795, projectedCost: 222300, start: '2026-11-02', end: '2027-06-30', progress: 10 },
    { id: 'j8', name: '538 Market - Bathroom', address: '538 Market Street', status: 'In Progress', total: 64713, projectedCost: 57350, start: '2026-10-19', end: '2026-12-23', progress: 60 },
    { id: 'j9', name: '2200 Mesa - Northgate ADU', address: '2200 Mesa Street', status: 'In Progress', total: 137845, projectedCost: 107000, start: '2026-09-14', end: '2027-03-19', progress: 45 },
    { id: 'j10', name: '315 Pine St - Northgate ADU', address: '315 Pine Street', status: 'Pre-Construction', total: 0, projectedCost: 124800, start: '2027-01-18', end: '2027-07-30', progress: 0 },
    { id: 'j11', name: '1448 Elm - Full Remodel', address: '1448 Elm Street', status: 'In Progress', total: 696419, projectedCost: 522600, start: '2026-06-01', end: '2027-04-30', progress: 70 },
    { id: 'j12', name: '2243 Lincoln - Remodel', address: '2243 Lincoln Way', status: 'In Progress', total: 908963, projectedCost: 702000, start: '2026-10-10', end: '2027-05-14', progress: 25 },
    ],
  };
}

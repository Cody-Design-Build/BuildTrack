import { inConstructionERP } from './modules';
// The plugin API. Every feature in BuildTrack (jobs, budgets, bids, bills, invoices, job
// costing, the schedule, tasks…) is a plugin that describes itself with definePlugin(). The
// app shell reads these descriptions to build the menu, the pages, the tabs on a job and the
// sections on a company page; plugins share data with each other only through the contracts
// below, never by reaching into each other's code.
//
// To change how something works, change (or replace) its plugin. See src/plugins/README.md.
import type { ComponentType, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Account, Db, Job, StoredFile } from '../data';
import type { Payable } from '../core/payable';
import type { Notable, RecordRef } from '../core/notes/types';
import type { RecordChange } from '../core/history/types';
import type { ChangeToUndo } from '../core/history/undo';
import type { DocumentKind } from '../core/documents/kinds';
import type { DataSource } from '../core/documents/data';

export interface PluginNavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  group: 'operations' | 'financials' | 'insights';
  order: number; // lower comes first within its group
}

export interface PluginRoute {
  sidebar?: ComponentType<{ collapsed: boolean }>;
  path: string; // react-router path, e.g. '/bids/:id'
  component: ComponentType;
}

/** A tab on a job page. Its id is what appears in the address (?tab=…). */
export interface JobTab {
  id: string;
  label: string;
  order: number;
  component: ComponentType<{ job: Job }>;
}

/** Rows in the money card on a job's Overview tab. Render <SummaryRow>s. */
export interface JobSummary {
  order: number;
  component: ComponentType<{ job: Job }>;
}

/** A section on a company's page (Accounts). Render nothing when it doesn't apply. */
export interface AccountSection {
  id: string;
  order: number;
  component: ComponentType<{ account: Account }>;
}

/**
 * Something a plugin draws on another plugin's page (its buttons, a section, a figure), in order.
 * Render nothing when it doesn't apply.
 */
export interface PageSlot<P> {
  id: string;
  order: number;
  component: ComponentType<P>;
}

/** An entry in Home's New menu: its button, and the form it opens. */
export interface QuickAddItem {
  id: string;
  label: string;
  icon: LucideIcon;
  order: number;
  component: ComponentType<{ onClose: () => void }>;
}

/** A type tab on the company-level Money page, grouped under Money in or Money out. */
export interface MoneyTab {
  id: string;
  label: string;
  flow: 'in' | 'out';
  order: number;
  component: ComponentType;
}

/** An entry in the Money page's New ▾ menu, grouped under Money in or Money out. */
export interface MoneyAction {
  id: string;
  label: string;
  description?: string;
  flow: 'in' | 'out';
  icon: LucideIcon;
  order: number;
  component: ComponentType<{ jobId?: string; onClose: () => void }>;
}

/** A page in Settings, beside General and the rest: its entry in Settings' menu (`id` is what appears in ?section=) and what it shows. */
export interface SettingsPage {
  id: string;
  label: string;
  icon: LucideIcon;
  order: number; // General is 10, Members 20, Appearance 30, Agents 50, Data 60
  component: ComponentType;
}

/**
 * A view of the Documents page and of a job's Documents tab beside the list of documents itself
 * (Packages): its button in the page's **Documents | …** switcher (`id` is what appears in the
 * address, `?view=`) and what it shows, for one job when `job` is given, else across jobs.
 */
export interface DocumentView {
  id: string;
  label: string;
  order: number;
  component: ComponentType<{ job?: Job }>;
}

/**
 * Somewhere else files on a record can come from (Dropbox): its button beside Attach files, and
 * how to open one of its files. It gives files as StoredFiles whose id starts with `prefix`
 * (isLinked in src/data.ts); the record keeps them like uploads, and nothing is copied.
 */
export interface AttachmentSource {
  id: string;
  order: number;
  prefix: string; // 'dropbox:'
  label: string; // 'Dropbox': a file from it reads "In Dropbox"
  /** Its button, which gives the files picked. `jobId` starts in or offers that job's folder; `buttonLabel` overrides the button text (e.g. on a package). */
  component: ComponentType<{ onPick: (files: StoredFile[]) => void; jobId?: string; buttonLabel?: string }>;
  /** A short-lived address for one of its files' bytes; throws with a sentence saying why not. */
  url(file: StoredFile): Promise<string>;
}

/** A kind of record that takes attachments: its list, and its name in plain words, plural ('Bills'). */
export interface AttachmentKind {
  collection: string;
  label: string;
}

/** Where files are being attached: the record that keeps them, and its job when it has one. */
export interface UploadPlace {
  record: RecordRef;
  job?: string;
}

/**
 * Somewhere other than BuildTrack's own store that takes new attachments (Files: the job's Dropbox
 * folder). `send` gives the file as the record keeps it and a sentence saying where it went, and
 * says how it is going through `onStatus`; it throws with a sentence saying why not, and the file
 * is then stored in BuildTrack instead (src/components/attach.ts).
 */
export interface UploadTarget {
  label: string; // 'Dropbox'
  send(file: File, onStatus: (words: string) => void): Promise<{ file: StoredFile; saved: string }>;
}

// ── Contracts ──────────────────────────────────────────────────────────────────────────────

/**
 * Contract costs/v1: one amount of money a job is expected to cost or has cost, against a
 * cost code. Plugins that know about costs provide them (budgets → budget, bids → committed,
 * bills and expenses → actual); a job-costing plugin reads them all and decides how to report.
 */
export interface CostEntry {
  jobId: string;
  costCodeId: string; // '' when not coded
  kind: 'budget' | 'committed' | 'actual';
  amount: number; // our cost
  price?: number; // budget entries: what the customer pays for it
  paid?: number; // actual entries: how much of it has been paid out
  vendorId?: string;
  date?: string; // yyyy-mm-dd
  label: string; // e.g. "Bill 1042 · Brightline Electric"
  source: { plugin: string; id: string; href?: string };
}

/**
 * Contract waiting/v1: a document waiting on someone, for Home's lists. Each plugin fills the
 * lists it knows about; Home shows a list only while some plugin that's on fills it.
 */
export type WaitingList = 'unpaidInvoices' | 'unsignedOrders' | 'draftBills';
export interface WaitingItem {
  id: string;
  partyId: string; // the customer or vendor
  label: string; // e.g. "Invoice 12-3"
  title?: string; // human title when set, shown ahead of `label` on Home
  amount: number; // what's owed, or the document's total
  href: string;
}

/**
 * Contract scope/v1: lines of work on a job that can be copied into another document as items
 * to price, e.g. budget lines into a bid package. Grouped by where they come from.
 */
export interface ScopeGroup {
  id: string;
  label: string; // e.g. "Proposal 12-1 · Kitchen · Draft"
  lines: ScopeLine[];
}
export interface ScopeLine {
  id: string;
  name: string;
  group: string; // the section it's in, e.g. "Demolition"
  description: string;
  costCodeId: string;
  quantity: number;
  unit: string;
  cost: number; // our cost, never shown to bidders
}

/**
 * Contract fileUses/v1: a file one of a plugin's records holds (a bill's attachment, a
 * proposal's signed copy), uploaded or linked from Dropbox, for the Files page. One entry per file
 * per record.
 */
export interface FileUse {
  file: StoredFile;
  record: RecordRef;
  kind: string; // the kind of record, plural, which the Files page groups by: 'Bills'
  jobId?: string;
  partyId?: string; // the vendor or customer
  label: string; // the record's name, e.g. 'Bill 1042'
  href: string; // its page
}

/**
 * Contract projectRefs/v1: a lightweight reference to a project, so other plugins can link
 * records to a project or show scheduled projects without importing the Tasks plugin's files.
 */
export interface ProjectRef {
  id: string;
  name: string;
  jobId?: string;
  status: string;
  startDate?: string;
  endDate?: string;
  ownerId?: string;
  progress?: number;
  href?: string;
}

export interface TaskActionProps {
  id: string;
  actions: readonly string[];
  onAgent?: () => void;
}

/**
 * Contract taskRefs/v1: a lightweight reference to a task, so other plugins (such as Schedule)
 * can display task deadlines without importing the Tasks plugin's files.
 */
export interface TaskRef {
  type?: string;
  id: string;
  name: string;
  jobId?: string;
  projectId?: string;
  due?: string;
  done: boolean;
  assignees: string[];
  privateFor?: string;
  href: string;
}

/**
 * Contract bidPackageRefs/v1: a lightweight summary of a job's bid packages and per-vendor bids,
 * so `brief` can return live bidding state without importing the Bids plugin's files.
 */
export interface BidRef {
  id: string;
  vendorId: string;
  vendorName: string;
  vendorStanding?: string;
  status: string;
  invited?: string;
  received?: string;
  amount: number;
  exclusions?: string;
  notes?: string;
  awarded?: string;
}

export interface BidPackageRef {
  id: string;
  jobId: string;
  number: string;
  title: string;
  costCodeId: string;
  status: string;
  due: string;
  bids: BidRef[];
}

// ── The plugin ─────────────────────────────────────────────────────────────────────────────

export interface SigningPacket {
  parts: import('../core/documents/package').PartSpec[];
  numbering: boolean;
}

export interface PacketActions {
  onShare?: (pages?: () => import('../share/types').SharePageItem[] | Promise<import('../share/types').SharePageItem[]>) => void;
  signatureControls?: (packet?: SigningPacket) => ReactNode;
}

export interface Plugin<D extends Db = Db> {
  id: string; // 'buildtrack.bids'
  name: string;
  description: string;
  version?: string;
  author?: string;
  /** Always on (the app doesn't work without it). */
  core?: boolean;
  /**
   * Plugins with the same role replace each other: only one is on at a time.
   * E.g. two ways of doing job costing.
   */
  role?: { id: string; label: string };
  /** Plugin ids this one needs. It's turned off while any of them is off. */
  requires?: string[];
  /**
   * The lists this plugin owns. Agents can read them while the plugin is on. A list only this
   * plugin needs is in its own view of the data (D), not in Db, so nothing else can touch it.
   */
  collections?: (keyof D | (string & {}))[];
  /**
   * Its own lists in plain words, for Settings → Data: each row after the one named `after`, else
   * after core's. History names their records with `label` (plural) and `one` (a single record),
   * when `one` isn't just `label` less its last s: "tags on files", "tag on a file".
   */
  collectionNotes?: { key: Exclude<keyof D, keyof Db> & string; label: string; one?: string; what: string; after?: keyof D & string }[];

  nav?: PluginNavItem[];
  surfacePage?: ComponentType<{ page: import("../surface").SurfacePage }>;
  explorerCell?: ComponentType<{ collection: string; id: string; field: string; children: ReactNode }>;
  routes?: PluginRoute[];
  resetPreview?: () => void;
  scheduleActions?: PageSlot<Record<never, never>>[];
  crewMilestones?: (db: D) => { id: string; jobId: string; name: string; start: string; end: string; crewIds: string[] }[];
  jobTabs?: JobTab[];
  jobSummary?: JobSummary[];
  accountSections?: AccountSection[];
  /** Sections on a project's page (Tasks), above About / Log. */
  projectSections?: PageSlot<{ projectId: string; projectName: string; jobId?: string }>[];
  /** Buttons at the top of a job's page, before Edit Job. */
  jobActions?: PageSlot<{ job: Job }>[];
  /** Cards on a job's Overview tab, after Money. `go` opens another of the job's tabs. */
  jobOverview?: PageSlot<{ job: Job; go: (tab: string) => void }>[];
  /** Additional sections in the job's financial summary. */
  jobBilling?: PageSlot<{ job: Job }>[];
  /** Sections in Financials → Job costing. */
  jobCosts?: PageSlot<{ job: Job }>[];
  /** Type tabs on the company-level Money page, grouped under Money in and Money out. */
  moneyTabs?: MoneyTab[];
  /** Entries in the Money page's New ▾ menu. */
  moneyActions?: MoneyAction[];
  /** Buttons at the top of a person's or company's page, before Edit. */
  partyActions?: PageSlot<{ partyId: string }>[];
  /** Sections beside Documents on a person's or company's page. */
  partySections?: PageSlot<{ partyId: string }>[];
  /** Buttons at the top of any record's page (a job, person, company or document), before the page's own. */
  recordActions?: PageSlot<{ collection: string; id: string }>[];
  /** Sections on a document's page (a budget, invoice, bill or bid package), beside its Activity; not in its Document view or print. */
  recordSections?: PageSlot<{ collection: string; id: string }>[];
  /** Unified Document + Packet workspace rendered inside a document page's Document view. */
  documentWorkspace?: PageSlot<PacketActions & { status?: ReactNode; collection: string; id: string; documentOptions?: ReactNode; paper: ReactNode }>[];
  /** Figures at the top of Home (render a <Stat>). */
  homeStats?: PageSlot<object>[];
  /** Cards in Home's side column, above Activity. */
  homeLists?: PageSlot<object>[];
  /** Entries in Home's New menu. */
  quickAdd?: QuickAddItem[];
  /** Pages in Settings. */
  settingsPages?: SettingsPage[];
  /** Views of the Documents page and a job's Documents tab, beside the documents (Packages). */
  documentViews?: DocumentView[];
  /** Other places files on a record can come from, offered beside Attach files. */
  attachmentSources?: AttachmentSource[];
  /**
   * Where files attached at `place` go instead of BuildTrack's own store, or undefined for the
   * store. Asked each time files are attached; the first plugin that gives one is used.
   */
  uploadTarget?(db: D, place: UploadPlace): Promise<UploadTarget | undefined>;
  /** Its records that take attachments, so a plugin that sends them elsewhere can let the company choose where each kind goes. */
  attachmentKinds?: AttachmentKind[];

  /**
   * Its documents that take payments (src/core/payable.ts). Payments are the kernel's records
   * (`payments`), not a plugin's: agents can read them while a plugin with `payable` is on.
   */
  payable?: Payable<any>; // any kind of document
  /** costs/v1 entries for one job, or every job when jobId is left out. */
  costEntries?(db: D, jobId?: string): CostEntry[];
  /** waiting/v1: the Home lists this plugin fills, and what's in each. */
  waiting?: Partial<Record<WaitingList, (db: D) => WaitingItem[]>>;
  /** scope/v1: a job's lines that can be copied into other documents. */
  scopeGroups?(db: D, jobId: string): ScopeGroup[];
  /** documents/v1: the kinds of document its records make (src/core/documents/kinds.ts). */
  documentKinds?: DocumentKind<D, any>[]; // each kind has its own type of record
  /** sources/v1: named data its rules give, already formatted, for a company's own pages (src/core/documents/data.ts). */
  dataSources?: DataSource<D>[];
  /** How far along a job is (0 to 100), when this plugin knows better than the job's own figure. */
  jobProgress?(db: D, jobId: string): number | undefined;
  /** Its kinds of record that take notes, and whether each takes an About (src/core/notes/). */
  notable?: Notable[];
  /** fileUses/v1: the stored files its records hold, one entry per file per record. */
  fileUses?(db: D): FileUse[];
  /** projectRefs/v1: lightweight references to projects owned by this plugin. */
  projectRefs?(db: D): ProjectRef[];
  /** The task owner supplies controls. A view requests actions but cannot grant them. */
  taskActions?: ComponentType<TaskActionProps>;
  taskCreate?: ComponentType<{ jobId?: string }>;
  /** taskRefs/v1: lightweight references to tasks owned by this plugin. */
  taskRefs?(db: D): TaskRef[];
  /** Business lists available to the read-only explorer. Base projects only approved fields. */
  explorerFields?: [group: string, collection: string, fields: string][];
  explorerRows?(db: D): Record<string, readonly { id: string }[]>;
  /** bidPackageRefs/v1: lightweight summaries of bid packages and bids for one job (or all jobs). */
  bidPackageRefs?(db: D, jobId?: string): BidPackageRef[];

  // Data hooks. These run for every installed plugin, on or off, so turning a plugin off
  // never loses or corrupts its data.
  /** Stored file ids this plugin's records still use (everything else is cleaned up). */
  filesInUse?(db: D): string[];
  /** Tidy this plugin's records when a person or company is deleted. */
  removeParty?(db: D, partyId: string): D;
  /**
   * A change to one of its records in plain words, for history ("Linked Ana Mendes to job 2243
   * Lincoln as Customer"), when the generic one reads badly. '' or undefined leaves it to the next
   * hook, then the generic one. See src/core/history/describe.ts.
   */
  describe?(entry: RecordChange, db: D): string | undefined;
  /**
   * Why undoing this change would break this plugin's rules ('' or undefined: no objection), in
   * the words of its `whyNot…` rule where it has one. See src/core/history/undo.ts.
   */
  whyNotUndo?(db: D, change: ChangeToUndo): string | undefined;
  /** Recomputes what this plugin's rules derive, after an undo put `restored` back (each with the state restored as `before`). */
  afterUndo?(db: D, restored: RecordChange[]): D;
  /**
   * Its sample records, given the sample data so far (core records, then the plugins before it in
   * bases.ts). Also used when a company's data predates the plugin, so skip records whose job,
   * vendor or budget isn't in `db`: a company's own data then gets none. See src/seed.ts.
   */
  sample?(db: D): Partial<D>;
}

export const definePlugin = (p: Plugin): Plugin => p;

/**
 * Everything about a plugin except its screens: what it is, its data, and its contracts.
 * Each plugin keeps this in its own base.ts, free of React and the browser, so the agent
 * server (src/agent/) can load it too; index.tsx adds the screens on top.
 */
export type PluginBase<D extends Db = Db> = Omit<
  Plugin<D>,
  'nav' | 'taskActions' | 'taskCreate' | 'explorerCell' | 'routes' | 'resetPreview' | 'scheduleActions' | 'jobTabs' | 'jobSummary' | 'accountSections' | 'projectSections' | 'jobActions' | 'jobOverview' | 'jobBilling' | 'jobCosts' | 'moneyTabs' | 'moneyActions' | 'partyActions' | 'partySections' | 'recordActions' | 'recordSections' | 'documentWorkspace' | 'homeStats' | 'homeLists' | 'quickAdd' | 'settingsPages' | 'documentViews' | 'attachmentSources' | 'uploadTarget'
>;
/**
 * A plugin with lists of its own names its view of the data: `definePluginBase<ScheduleDb>({…})`.
 * The app then holds it like any other plugin; the data it's given always has every list
 * (src/seed.ts), so its hooks do get their view.
 */
export const definePluginBase = <D extends Db = Db>(p: PluginBase<D>): PluginBase =>
  (inConstructionERP(p.id) ? { ...p, core: true } : p) as unknown as PluginBase;

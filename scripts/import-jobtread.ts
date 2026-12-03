// Generic, strictly read-only JobTread → BuildTrack Phase 1 importer CLI.
// Run via: node scripts/import-jobtread.mjs [options]
//
// Stages:
//   1. Read-only extract from local JobTread MCP gateway (default http://127.0.0.1:8766/mcp)
//      using bearer token from ~/.config/jobtread/local-access-token (or --token-file / JOBTREAD_MCP_TOKEN).
//      Paginates organization jobs, accounts, contacts, and documents via nextPage until null.
//   2. Deterministic transform using src/importers/jobtread.ts + optional local config JSON (--config)
//      and optional base BuildTrack backup JSON (--base-backup) preserving team/skills/preferences/plugins.
//   3. Validate output via readBackup() and readyDb() (the exact checks Settings → Data → Restore runs).
//   4. Write git-ignored BuildTrack backup preview JSON (--out) and Markdown audit report (--report).
//      Never touches live Supabase.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  renderJobTreadAuditMarkdown,
  transformJobTreadSnapshot,
  type JobTreadAccount,
  type JobTreadBudgetStatusFilter,
  type JobTreadContact,
  type JobTreadCostCode,
  type JobTreadCostGroup,
  type JobTreadCostItem,
  type JobTreadCustomerOrder,
  type JobTreadCustomFieldValue,
  type JobTreadDocument,
  type JobTreadImportConfig,
  type JobTreadJob,
  type JobTreadSnapshot,
} from '../src/importers/jobtread';
import { readBackup, readyDb } from '../src/seed';
import type { Db } from '../src/data';

const MUTATION_KEY_RE = /^(create|update|delete|remove|archive|unarchive|send|approve|close|reopen|set|upload|trigger|run)[A-Z]/;

/** Hard read-only guard: refuses any Pave query object containing a mutation-shaped key. */
function assertReadOnlyQuery(node: unknown, path = 'root'): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) assertReadOnlyQuery(node[i], `${path}[${i}]`);
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (MUTATION_KEY_RE.test(k)) {
      throw new Error(`Refused non-read-only JobTread Pave key "${k}" at ${path}`);
    }
    if (k !== '$') assertReadOnlyQuery(v, `${path}.${k}`);
  }
}

interface CliOpts {
  extractOnly: boolean;
  transformOnly: boolean;
  includeBudgets: boolean;
  budgetsScope?: 'all' | 'open';
  budgetStatuses?: JobTreadBudgetStatusFilter[];
  includeSelections?: boolean;
  customerOrdersPath?: string;
  mcpUrl: string;
  tokenFile: string;
  orgId?: string;
  snapshotPath: string;
  configPath?: string;
  baseBackupPath?: string;
  outPath: string;
  reportPath: string;
  includeCompletedJobs?: boolean;
  vendorRing?: 2 | 3;
  pageSize: number;
}

function parseArgs(argv: string[]): CliOpts {
  const opts: CliOpts = {
    extractOnly: false,
    transformOnly: false,
    includeBudgets: false,
    mcpUrl: process.env.JOBTREAD_MCP_URL ?? 'http://127.0.0.1:8766/mcp',
    tokenFile: process.env.JOBTREAD_TOKEN_FILE ?? resolve(homedir(), '.config/jobtread/local-access-token'),
    snapshotPath: resolve('.local-imports/jobtread-snapshot.json'),
    outPath: resolve('.local-imports/buildtrack-preview-backup.json'),
    reportPath: resolve('.local-imports/jobtread-audit.md'),
    pageSize: 25,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value after ${a}`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    } else if (a === '--extract-only') opts.extractOnly = true;
    else if (a === '--transform-only') opts.transformOnly = true;
    else if (a === '--include-budgets') opts.includeBudgets = true;
    else if (a === '--budgets-scope') {
      const v = next();
      if (v !== 'all' && v !== 'open') throw new Error('--budgets-scope must be all or open');
      opts.budgetsScope = v;
    } else if (a === '--budget-statuses') {
      const parts = next()
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const valid = new Set(['approved', 'pending', 'draft', 'denied']);
      if (!parts.length || parts.some((p) => !valid.has(p))) {
        throw new Error('--budget-statuses must be a comma-separated list of approved,pending,draft,denied');
      }
      opts.budgetStatuses = parts as JobTreadBudgetStatusFilter[];
    } else if (a === '--no-selections') opts.includeSelections = false;
    else if (a === '--customer-orders') opts.customerOrdersPath = resolve(next());
    else if (a === '--mcp-url') opts.mcpUrl = next();
    else if (a === '--token-file') opts.tokenFile = resolve(next());
    else if (a === '--org') opts.orgId = next();
    else if (a === '--snapshot') opts.snapshotPath = resolve(next());
    else if (a === '--config') opts.configPath = resolve(next());
    else if (a === '--base-backup') opts.baseBackupPath = resolve(next());
    else if (a === '--out') opts.outPath = resolve(next());
    else if (a === '--report') opts.reportPath = resolve(next());
    else if (a === '--include-completed-jobs') opts.includeCompletedJobs = true;
    else if (a === '--no-include-completed-jobs') opts.includeCompletedJobs = false;
    else if (a === '--vendor-ring') {
      const v = Number(next());
      if (v !== 2 && v !== 3) throw new Error('--vendor-ring must be 2 or 3');
      opts.vendorRing = v;
    } else if (a === '--page-size') {
      const v = Number(next());
      if (!Number.isInteger(v) || v < 1 || v > 250) throw new Error('--page-size must be 1..250');
      opts.pageSize = v;
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

function printHelp(): void {
  console.log(`Usage: node scripts/import-jobtread.mjs [options]

Read-only JobTread → BuildTrack Phase 1 importer (Jobs, Accounts, People, Memberships, JobLinks).
Never writes to JobTread or live Supabase; produces a validated BuildTrack backup JSON + Markdown audit report.

Options:
  --extract-only              Only extract raw JobTread snapshot JSON
  --transform-only            Skip MCP extract and transform an existing --snapshot file
  --mcp-url <url>             JobTread MCP URL (default: http://127.0.0.1:8766/mcp)
  --token-file <path>         Bearer token file (default: ~/.config/jobtread/local-access-token)
  --org <id>                  Override JobTread organization ID (default: currentGrant.organization.id)
  --snapshot <path>           Snapshot JSON path (default: .local-imports/jobtread-snapshot.json)
  --config <path>             Local company-specific mapping/cleanup JSON config
  --base-backup <path>        Optional BuildTrack backup JSON to preserve team/skills/preferences/plugins
  --out <path>                Output BuildTrack backup JSON (default: .local-imports/buildtrack-preview-backup.json)
  --report <path>             Output Markdown audit report (default: .local-imports/jobtread-audit.md)
  --include-completed-jobs    Include Closed/Won completed jobs as lightweight Completed history (default)
  --no-include-completed-jobs Exclude completed history jobs (open jobs only)
  --vendor-ring <2|3>         Vendor inclusion ring (default: 3)
  --include-budgets           Extract and import JobTread cost codes + customer orders (Proposals, Change Orders, Selections)
  --budgets-scope <all|open>  Which imported jobs to include budgets for (default: all)
  --budget-statuses <csv>     Comma-separated JT statuses to import (default: approved)
  --no-selections             Exclude JobTread Selections (only Proposals and Change Orders)
  --customer-orders <path>    Optional separate customerOrders JSON file to attach during --transform-only
  --page-size <n>             Pave pagination size (default: 25)
`);
}

function unpackNodes<T>(conn: { nodes?: T[]; nextPage?: string | null } | null | undefined): { nodes: T[]; nextPage: string | null } {
  return {
    nodes: Array.isArray(conn?.nodes) ? conn.nodes : [],
    nextPage: typeof conn?.nextPage === 'string' && conn.nextPage ? conn.nextPage : null,
  };
}

function normalizeCfNodes(raw: unknown): JobTreadCustomFieldValue[] {
  if (Array.isArray(raw)) return raw as JobTreadCustomFieldValue[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)) {
    return (raw as { nodes: JobTreadCustomFieldValue[] }).nodes;
  }
  return [];
}

async function extractJobTreadSnapshot(opts: CliOpts): Promise<JobTreadSnapshot> {
  const token = (process.env.JOBTREAD_MCP_TOKEN ?? readFileSync(opts.tokenFile, 'utf8')).trim();
  if (!token) throw new Error(`JobTread MCP token is empty (${opts.tokenFile}).`);

  const client = new Client({ name: 'buildtrack-jobtread-importer', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(opts.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);

  async function pave<T>(query: Record<string, unknown>): Promise<T> {
    assertReadOnlyQuery(query);
    const res = await client.callTool({ name: 'query', arguments: { query } });
    const text = (res.content as Array<{ text?: string }> | undefined)?.map((c) => c.text ?? '').join('') ?? '';
    if (!text) throw new Error('Empty response from JobTread MCP query tool.');
    if ((res as { isError?: boolean }).isError) {
      throw new Error(`JobTread MCP error: ${text.slice(0, 500)}`);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`JobTread MCP returned non-JSON: ${text.slice(0, 500)}`);
    }
  }

  async function paginateOrgConnection<T>(
    orgId: string,
    field: 'jobs' | 'accounts' | 'contacts' | 'documents' | 'costCodes',
    nodeSelection: Record<string, unknown>,
  ): Promise<T[]> {
    const all: T[] = [];
    let page: string | null = null;
    let pageNum = 0;
    let currentSize = opts.pageSize;
    while (true) {
      const args: Record<string, unknown> = { size: currentSize };
      if (page) args.page = page;
      let resp: { organization?: Record<string, { nodes?: T[]; nextPage?: string | null }> };
      try {
        resp = await pave<{ organization?: Record<string, { nodes?: T[]; nextPage?: string | null }> }>({
          organization: {
            $: { id: orgId },
            [field]: {
              $: args,
              nodes: nodeSelection,
              nextPage: {},
            },
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Entity Too Large|too large|payload/i.test(msg) && currentSize > 5) {
          currentSize = Math.max(5, Math.floor(currentSize / 2));
          console.log(`  [extract] ${field}: response too large, retrying with page size ${currentSize}...`);
          continue;
        }
        throw err;
      }
      pageNum++;
      const { nodes, nextPage } = unpackNodes<T>(resp.organization?.[field]);
      all.push(...nodes);
      console.log(`  [extract] ${field}: page ${pageNum} (+${nodes.length}, total ${all.length})`);
      if (!nextPage || nodes.length === 0) break;
      page = nextPage;
    }
    return all;
  }

  try {
    const grantResp = await pave<{
      currentGrant?: { id?: string; organization?: { id: string; name: string } };
    }>({
      currentGrant: {
        id: {},
        organization: { id: {}, name: {} },
      },
    });
    const orgId = opts.orgId ?? grantResp.currentGrant?.organization?.id;
    let orgName = grantResp.currentGrant?.organization?.name ?? '';
    if (!orgId) throw new Error('Could not discover organization ID from currentGrant; pass --org <id>.');

    if (!orgName || opts.orgId) {
      const orgResp = await pave<{ organization?: { id: string; name: string } }>({
        organization: { $: { id: orgId }, id: {}, name: {} },
      });
      orgName = orgResp.organization?.name ?? orgName;
    }

    console.log(`Extracting read-only JobTread snapshot for "${orgName}" (${orgId})...`);

    const cfSelection = {
      $: { size: 25 },
      nodes: {
        value: {},
        customField: { name: {} },
      },
    };

    const rawJobs = await paginateOrgConnection<Record<string, unknown>>(orgId, 'jobs', {
      id: {},
      number: {},
      name: {},
      closedOn: {},
      createdAt: {},
      projectedCost: {},
      projectedPrice: {},
      projectedPriceWithTax: {},
      actualCost: {},
      location: {
        id: {},
        formattedAddress: {},
        address: {},
        account: { id: {}, name: {}, type: {} },
      },
      customFieldValues: cfSelection,
    });

    const rawAccounts = await paginateOrgConnection<Record<string, unknown>>(orgId, 'accounts', {
      id: {},
      name: {},
      type: {},
      archivedAt: {},
      createdAt: {},
      primaryContact: { id: {}, name: {} },
      primaryLocation: {
        id: {},
        formattedAddress: {},
        address: {},
      },
      customFieldValues: cfSelection,
    });

    const rawContacts = await paginateOrgConnection<Record<string, unknown>>(orgId, 'contacts', {
      id: {},
      name: {},
      firstName: {},
      lastName: {},
      title: {},
      createdAt: {},
      account: { id: {}, name: {}, type: {} },
      customFieldValues: cfSelection,
    });

    const rawDocuments = await paginateOrgConnection<Record<string, unknown>>(orgId, 'documents', {
      id: {},
      type: {},
      status: {},
      createdAt: {},
      issueDate: {},
      account: { id: {}, type: {} },
      job: { id: {} },
    });

    let costCodes: JobTreadCostCode[] | undefined;
    let customerOrders: JobTreadCustomerOrder[] | undefined;

    if (opts.includeBudgets) {
      costCodes = await paginateOrgConnection<JobTreadCostCode>(orgId, 'costCodes', {
        id: {},
        number: {},
        name: {},
        isActive: {},
      });

      const statusSet = new Set((opts.budgetStatuses ?? ['approved']).map((s) => s.toLowerCase()));
      const targetOrderIds = (rawDocuments as unknown as JobTreadDocument[])
        .filter((d) => d.type === 'customerOrder' && d.job?.id && statusSet.has((d.status ?? '').toLowerCase()))
        .map((d) => d.id);

      console.log(`  [extract] fetching ${targetOrderIds.length} detailed customerOrder documents...`);
      const costItemSelection = {
        id: {},
        name: {},
        description: {},
        quantity: {},
        unitCost: {},
        unitPrice: {},
        cost: {},
        price: {},
        allowanceType: {},
        isSelected: {},
        isTaxable: {},
        position: {},
        costCode: { id: {}, name: {}, number: {} },
        costType: { id: {}, name: {} },
        unit: { id: {}, name: {} },
        costGroup: { id: {}, name: {}, position: {}, parentCostGroup: { id: {}, name: {} } },
      };

      const fetchOrder = async (docId: string): Promise<JobTreadCustomerOrder | null> => {
        const resp = await pave<{ document?: Record<string, unknown> }>({
          document: {
            $: { id: docId },
            id: {},
            type: {},
            number: {},
            name: {},
            fullName: {},
            status: {},
            createdAt: {},
            issueDate: {},
            signedAt: {},
            closedAt: {},
            includeInBudget: {},
            price: {},
            priceWithTax: {},
            cost: {},
            tax: {},
            subject: {},
            description: {},
            footer: {},
            showChildCosts: {},
            showQuantity: {},
            showLinesAtDepth: {},
            job: { id: {}, number: {}, name: {} },
            account: { id: {}, name: {}, type: {} },
            costGroups: {
              $: { size: 50 },
              nodes: { id: {}, name: {}, position: {}, quantity: {}, isSelected: {}, parentCostGroup: { id: {}, name: {} } },
            },
            costItems: {
              $: { size: 50 },
              nodes: costItemSelection,
              nextPage: {},
            },
          },
        });
        const doc = resp.document;
        if (!doc) return null;
        const firstItems = unpackNodes<JobTreadCostItem>(doc.costItems as { nodes?: JobTreadCostItem[]; nextPage?: string | null });
        const allItems = [...firstItems.nodes];
        let nextPage = firstItems.nextPage;
        while (nextPage) {
          const more = await pave<{ document?: { costItems?: { nodes?: JobTreadCostItem[]; nextPage?: string | null } } }>({
            document: {
              $: { id: docId },
              costItems: {
                $: { size: 50, page: nextPage },
                nodes: costItemSelection,
                nextPage: {},
              },
            },
          });
          const chunk = unpackNodes<JobTreadCostItem>(more.document?.costItems);
          allItems.push(...chunk.nodes);
          nextPage = chunk.nextPage;
          if (!chunk.nodes.length) break;
        }
        const groups = unpackNodes<JobTreadCostGroup>(doc.costGroups as { nodes?: JobTreadCostGroup[] }).nodes;
        return {
          ...(doc as unknown as JobTreadCustomerOrder),
          costGroups: groups,
          costItems: allItems,
        };
      };

      customerOrders = [];
      for (let i = 0; i < targetOrderIds.length; i += 6) {
        const batch = targetOrderIds.slice(i, i + 6);
        const results = await Promise.all(batch.map(fetchOrder));
        customerOrders.push(...results.filter((x): x is JobTreadCustomerOrder => Boolean(x)));
        if ((i + 6) % 30 === 0 || i + 6 >= targetOrderIds.length) {
          console.log(`  [extract] customerOrders: ${Math.min(i + 6, targetOrderIds.length)} / ${targetOrderIds.length}`);
        }
      }
    }

    const snapshot: JobTreadSnapshot = {
      extractedAt: new Date().toISOString(),
      organization: { id: orgId, name: orgName },
      jobs: rawJobs.map((j) => ({
        ...(j as unknown as JobTreadJob),
        customFieldValues: normalizeCfNodes(j.customFieldValues),
      })),
      accounts: rawAccounts.map((a) => ({
        ...(a as unknown as JobTreadAccount),
        customFieldValues: normalizeCfNodes(a.customFieldValues),
      })),
      contacts: rawContacts.map((c) => ({
        ...(c as unknown as JobTreadContact),
        customFieldValues: normalizeCfNodes(c.customFieldValues),
      })),
      documents: rawDocuments as unknown as JobTreadDocument[],
      ...(costCodes ? { costCodes } : {}),
      ...(customerOrders ? { customerOrders } : {}),
    };

    mkdirSync(dirname(opts.snapshotPath), { recursive: true });
    writeFileSync(opts.snapshotPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    console.log(
      `Saved read-only snapshot → ${opts.snapshotPath} (${snapshot.jobs.length} jobs, ${snapshot.accounts.length} accounts, ${snapshot.contacts.length} contacts, ${snapshot.documents.length} documents)`,
    );
    return snapshot;
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  let snapshot: JobTreadSnapshot;
  if (opts.transformOnly) {
    snapshot = JSON.parse(readFileSync(opts.snapshotPath, 'utf8')) as JobTreadSnapshot;
    console.log(`Loaded snapshot ← ${opts.snapshotPath} (${snapshot.jobs.length} jobs, ${snapshot.accounts.length} accounts, ${snapshot.contacts.length} contacts, ${snapshot.documents.length} documents)`);
  } else {
    snapshot = await extractJobTreadSnapshot(opts);
    if (opts.extractOnly) return;
  }

  if (opts.customerOrdersPath) {
    snapshot.customerOrders = JSON.parse(readFileSync(opts.customerOrdersPath, 'utf8')) as JobTreadCustomerOrder[];
    console.log(`Attached ${snapshot.customerOrders.length} customerOrders ← ${opts.customerOrdersPath}`);
  }

  const fileConfig: JobTreadImportConfig = opts.configPath
    ? (JSON.parse(readFileSync(opts.configPath, 'utf8')) as JobTreadImportConfig)
    : {};

  const config: JobTreadImportConfig = {
    ...fileConfig,
    ...(opts.includeCompletedJobs !== undefined ? { includeCompletedJobs: opts.includeCompletedJobs } : {}),
    ...(opts.vendorRing !== undefined ? { vendorRing: opts.vendorRing } : {}),
    ...(opts.budgetsScope !== undefined ? { budgetsJobScope: opts.budgetsScope } : {}),
    ...(opts.budgetStatuses !== undefined ? { budgetStatuses: opts.budgetStatuses } : {}),
    ...(opts.includeSelections !== undefined ? { includeSelections: opts.includeSelections } : {}),
  };

  let baseDb: Db | undefined;
  if (opts.baseBackupPath) {
    baseDb = readBackup(readFileSync(opts.baseBackupPath, 'utf8'));
    console.log(`Loaded base BuildTrack backup ← ${opts.baseBackupPath} (company: ${baseDb.companyName}, team: ${baseDb.team.length}, skills: ${baseDb.skills.length})`);
  }

  const result = transformJobTreadSnapshot(snapshot, config, baseDb);

  // Stage 3: validate strictly with readBackup() and readyDb()
  const serialized = JSON.stringify(result.db, null, 2) + '\n';
  const validated = readyDb(readBackup(serialized));
  if (
    validated.jobs.length !== result.db.jobs.length ||
    validated.accounts.length !== result.db.accounts.length ||
    validated.people.length !== result.db.people.length
  ) {
    throw new Error('Validation mismatch after readBackup() / readyDb() round-trip.');
  }

  mkdirSync(dirname(opts.outPath), { recursive: true });
  writeFileSync(opts.outPath, serialized, 'utf8');

  const markdown = renderJobTreadAuditMarkdown(result);
  mkdirSync(dirname(opts.reportPath), { recursive: true });
  writeFileSync(opts.reportPath, markdown + '\n', 'utf8');

  console.log(`\nValidated preview backup → ${opts.outPath}`);
  console.log(`Audit report            → ${opts.reportPath}`);
  console.log(
    `Summary: ${result.audit.importedJobs.open.length} open jobs, ${result.audit.importedJobs.completed.length} completed jobs, ${validated.accounts.length} accounts (${result.audit.customerAccounts.length} customer, ${result.audit.importedVendors.length} vendor), ${validated.people.length} people (${result.audit.soloHomeowners.length} solo homeowners), ${validated.memberships.length} memberships, ${validated.jobLinks.length} job links (${result.audit.openJobVendorLinks} open-job vendor links), ${validated.costCodes.length} cost codes, ${validated.budgets.length} budgets (${validated.budgetLines.length} lines).`,
  );
  console.log(`Preview locally: run \`npm run dev\` and import ${opts.outPath} via Settings → Data → Restore backup.`);
}

main().catch((err) => {
  console.error(`import-jobtread failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

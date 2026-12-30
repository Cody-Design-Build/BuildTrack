import { nextDocNumber } from '../src/model';
// Nothing that exists prints differently. Every budget made before exact money keeps the legacy
// rule (src/core/money-in/rules.ts), so data main saved loads without a single write and shows every
// figure main showed: each document (drafts too), invoice standing, job billing, money picture and
// costing, Home's lists, the Documents list, the data sources and the read-only agent tools. And
// more work on those jobs (a void, an invoice to 100%, a payment) gives what main gives.
//
// scripts/fixtures/money-main.json holds main's fingerprints of all of it, for main's saved sample
// data (db-5d0192d.json) and for the jobs in scripts/money-cases.ts saved through main's own rules
// (captured by scripts/money-pin.mjs). Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import { readFileSync } from 'node:fs';
import { DEFAULT_DISPLAY } from '../src/core/money-in/types';
import type { Db } from '../src/data';
import { readyDb, seed } from '../src/seed';
import { diffRecords, type AnyDb } from '../src/records';
import { continueJobs, fingerprints } from './money-cases';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}

type Pinned = { figures: Record<string, string>; continued: Record<string, string> };
const main = JSON.parse(readFileSync('scripts/fixtures/money-main.json', 'utf8')) as {
  base: { commit: string; subject: string };
  sample: Pinned;
  cases: (Pinned & { name: string; records: Partial<Db> })[];
};
console.log(`Pinned to ${main.base.subject}`);

/** Where this checkout's fingerprints differ from main's. */
const differences = (got: Record<string, string>, want: Record<string, string>) =>
  [...new Set([...Object.keys(want), ...Object.keys(got)])].filter((k) => got[k] !== want[k]);
const exactRecords = (db: Db) => db.budgets.filter((b) => b.moneyRule !== undefined).length + db.invoices.filter((i) => i.billedCents !== undefined).length;

// The historical fingerprints include the acceptance sentence. Render those
// drafts with their original setting without changing the loaded records.
function legacyPrint(db: Db) {
  return fingerprints({ ...db, budgets: db.budgets.map(b =>
    b.kind === 'Proposal' && b.status === 'Draft' && b.display?.proposalSignatures === undefined
      ? { ...b, display: { ...(b.display ?? DEFAULT_DISPLAY), proposalSignatures: true } }
      : b) });
}

async function samePrinted(name: string, saved: AnyDb, pinned: Pinned) {
  const db = readyDb(structuredClone(saved));
  const writes = diffRecords(saved, db as unknown as AnyDb, new Map(), 'test');
  // what any version's loading writes: lists added since it was saved, with their samples
  const rewritten = [...writes.upserts, ...writes.deletes].filter((r) => Array.isArray(saved[r.collection]));
  check(`${name}: loads without writing any of its records`, !rewritten.length, rewritten.slice(0, 5).map((r) => `${r.collection}/${r.id}`).join(', '));
  const moved = differences(await legacyPrint(db), pinned.figures);
  check(`${name}: every figure prints as main printed it (${Object.keys(pinned.figures).length} documents, screens and tool results)`, !moved.length, moved.slice(0, 6).join(', '));
  const next = continueJobs(db);
  // The pinned PDFs use job-based references. Match only the number of the
  // new test invoice per job, leaving all amounts and saved records untouched.
  const invoices = next.invoices.map(i => i.id === 'next-' + i.jobId
    ? { ...i, number: nextDocNumber(db.invoices, i.jobId) }
    : i);
  const after = differences(await legacyPrint({ ...next, invoices }), pinned.continued);
  check(`${name}: voiding, billing to 100% and paying afterwards gives what main gives`, !after.length, after.slice(0, 6).join(', '));
  check(`${name}: no budget or invoice in it moves to the exact rule, then or afterwards`, !exactRecords(db) && !exactRecords(next));
}

// main's sample data, as main saved it (its 5 placeholder `docs` rows are kept as saved, see RETIRED_LISTS in src/seed.ts)
await samePrinted("main's saved sample data", JSON.parse(readFileSync('scripts/fixtures/db-5d0192d.json', 'utf8')), main.sample);

const empty = { ...seed(), jobs: [], budgets: [], budgetLines: [], invoices: [], payments: [], activity: [] } as unknown as AnyDb;
for (const c of main.cases) await samePrinted(c.name, { ...structuredClone(empty), ...structuredClone(c.records) }, c);

console.log(failed ? `\n${failed} money data check(s) failed` : '\nAll money data checks passed');
if (failed) process.exit(1);

// Data saved by an earlier version still loads, whole. BuildTrack is live: browsers and the
// database hold data written before whatever is being changed now, and a list that moves out of
// the shared Db type into its plugin (see Db in src/data.ts) must still be read, kept and saved.
//
// scripts/fixtures/db-<commit>.json is the sample data exactly as that commit saved it. Add a
// fixture when the saved shape changes on purpose; never edit or remove an old one.
// Run with `npm run test:agent` (bundled by scripts/agent-test.mjs).
import { readFileSync, readdirSync } from 'node:fs';
import { ALL_LISTS, readyDb, seed } from '../src/seed';
import { diffRecords, SCHEMA, type AnyDb } from '../src/records';

let failed = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || !detail ? '' : `: ${detail}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Lists emptied on purpose when data loads: `docs` held only placeholder sample rows (src/seed.ts). */
const EMPTIED = ['docs'];
const listsOf = (db: AnyDb) => Object.keys(db).filter((k) => Array.isArray(db[k]));

for (const file of readdirSync('scripts/fixtures').filter((f) => /^db-.*\.json$/.test(f)).sort()) {
  const saved = JSON.parse(readFileSync(`scripts/fixtures/${file}`, 'utf8')) as AnyDb;
  const loaded = readyDb(structuredClone(saved)) as unknown as AnyDb;

  const unknown = listsOf(saved).filter((k) => !ALL_LISTS.includes(k));
  check(`${file}: every saved list is core's or a plugin's`, !unknown.length, `nothing owns ${unknown.join(', ')}`);
  const changed = Object.keys(saved).filter((k) => !EMPTIED.includes(k) && !same(saved[k], loaded[k]));
  check(`${file}: loads with every record as it was saved`, !changed.length, `changed: ${changed.join(', ')}`);
  const placeholders = EMPTIED.filter((k) => Array.isArray(saved[k]) && (saved[k] as unknown[]).length);
  check(`${file}: loads with ${EMPTIED.join(', ')} empty${placeholders.length ? ` (it had ${placeholders.map((k) => `${(saved[k] as unknown[]).length} ${k}`).join(', ')})` : ''}`, EMPTIED.every((k) => same(loaded[k], [])));
  // Lists added since it was saved get their samples (for the sample records it has), which are
  // written once; nothing it already had is written back.
  const added = ALL_LISTS.filter((k) => !Array.isArray(saved[k]));
  const fresh = seed() as unknown as AnyDb;
  check(`${file}: gains the lists added since${added.length ? ` (${added.join(', ')})` : ''}, with their sample records`, added.every((k) => same(loaded[k], fresh[k])));
  const { upserts, deletes } = diffRecords(saved, loaded, new Map(), 'test');
  const rewrites = upserts.filter((r) => r.collection !== SCHEMA && !added.includes(r.collection));
  const dropped = deletes.filter((k) => !EMPTIED.includes(k.collection));
  check(`${file}: loading it writes none of its records back to the database`, !rewrites.length && !dropped.length, `${rewrites.length} writes, ${dropped.length} deletes`);
  const emptied = placeholders.reduce((n, k) => n + (saved[k] as unknown[]).length, 0);
  check(`${file}: and deletes only the ${emptied} rows of ${EMPTIED.join(', ')}`, deletes.length === emptied, `${deletes.length} deletes`);

  // A company whose data predates a feature has no list for it: it gets the feature's samples
  // (for the sample jobs it still has) and loses nothing else.
  for (const list of listsOf(saved).filter((k) => (saved[k] as unknown[]).length)) {
    const without = structuredClone(saved);
    delete without[list];
    const back = readyDb(without) as unknown as AnyDb;
    const others = Object.keys(saved).filter((k) => k !== list && !EMPTIED.includes(k) && !same(saved[k], back[k]) && !sharedSample(k));
    if (!Array.isArray(back[list]) || others.length) check(`${file}: loads without its ${list}`, false, !Array.isArray(back[list]) ? 'the list is missing' : `also changed: ${others.join(', ')}`);
  }
  check(`${file}: loads with any one list missing`, true);

  const empty = readyDb({ companyName: 'Empty Co.' }) as unknown as AnyDb;
  const absent = ALL_LISTS.filter((k) => !Array.isArray(empty[k]));
  check('data with no lists at all gets every list', !absent.length, `missing: ${absent.join(', ')}`);
}

// Files linked from Dropbox (Link from Files) are StoredFiles whose id is 'dropbox:id:…': a record
// holding one loads as saved, and loading writes nothing back. Signed copies are never linked from
// the app, but one written by hand or by an early build must still load untouched.
{
  const linked = { fileId: 'dropbox:id:plans-b', name: 'A101 Plans rev B.pdf', type: 'application/pdf', size: 9_000_000, uploaded: '2026-11-18T15:00:00Z' };
  const upload = { fileId: 'f1a2b3c4', name: 'Lien release.pdf', type: 'application/pdf', size: 2048, uploaded: '2026-11-20T09:00:00' };
  const saved = readyDb(seed()) as unknown as AnyDb;
  const bills = saved.bills as { attachments: unknown[] }[];
  const budgets = saved.budgets as { signedCopy?: unknown }[];
  bills[0].attachments = [upload, linked];
  budgets[0].signedCopy = linked;
  const loaded = readyDb(structuredClone(saved)) as unknown as AnyDb;
  check('a bill holding a file linked from Dropbox, and a signed copy holding one anyway, load as they were saved', same(saved.bills, loaded.bills) && same(saved.budgets, loaded.budgets));
  const { upserts, deletes } = diffRecords(saved, loaded, new Map(), 'test');
  check('and loading them writes nothing back', !upserts.filter((r) => r.collection !== SCHEMA).length && !deletes.length, `${upserts.length} writes, ${deletes.length} deletes`);
}

/** Lists more than one plugin's samples add to, so a neighbour's missing list tops them up. */
function sharedSample(list: string) {
  return list === 'payments' || list === 'costCodes' || list === 'activity';
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}

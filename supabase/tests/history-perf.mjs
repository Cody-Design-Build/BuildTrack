// What keeping history costs a save, measured on PGlite: every migration before
// *_record_history.sql (baseline), then with it. Prints milliseconds to save one record (as the
// app does today, and through save_records) and to upload 2,000 records in batches of 500, and
// exits non-zero when one save costs more than baseline + 1 ms or the upload more than 3 times
// baseline. Not part of `npm run test:db`: timings are too noisy for CI.
//   node supabase/tests/history-perf.mjs [rounds=3]
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
const DIR = new URL('../migrations', import.meta.url).pathname;
const ROUNDS = Number(process.argv[2] ?? 3);
const N = 2000, BATCH = 500, SAVES = 200;
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const history = files.find((f) => f.endsWith('_record_history.sql'));
const USER = '11111111-1111-1111-1111-111111111111';

async function measure(withHistory) {
  const db = new PGlite();
  await db.exec(readFileSync(new URL('./mock-supabase.sql', import.meta.url), 'utf8'));
  for (const f of files.filter((f) => f < history || (withHistory && f === history))) await db.exec(readFileSync(`${DIR}/${f}`, 'utf8'));
  await db.exec(`insert into auth.users (id, email) values ('${USER}', 'a@a.com')`);
  const [{ id: company }] = (await db.query(`insert into public.companies (name) values ('A') returning id`)).rows;
  await db.exec(`insert into public.company_members (company_id, user_id, role) values ('${company}', '${USER}', 'owner');
    select set_config('test.uid', '${USER}', false), set_config('test.email', 'a@a.com', false); set role authenticated;`);
  const rows = Array.from({ length: N }, (_, i) => ({ company_id: company, collection: 'budgetLines', id: 'l' + i, sort: i, origin: 't',
    data: { id: 'l' + i, name: 'Line ' + i, description: 'x'.repeat(200), quantity: i, unitCost: 12.5, markup: 20, costCodeId: 'cc1', budgetId: 'b1' } }));
  // the app's write today (src/records.ts writeRows)
  const upsert = (batch) => db.query(`insert into public.records (company_id, collection, id, data, sort, origin)
    select company_id, collection, id, data, sort, origin from jsonb_to_recordset($1::jsonb) as x(company_id uuid, collection text, id text, data jsonb, sort double precision, origin text)
    on conflict (company_id, collection, id) do update set data = excluded.data, sort = excluded.sort, origin = excluded.origin`, [JSON.stringify(batch)]);
  const edit = (i, name) => ({ ...rows[i], data: { ...rows[i].data, name } });
  let t = performance.now();
  for (let i = 0; i < N; i += BATCH) await upsert(rows.slice(i, i + BATCH));
  const upload = performance.now() - t;
  for (let i = 0; i < 20; i++) await upsert([edit(i, 'warm ' + i)]);
  t = performance.now();
  for (let i = 0; i < SAVES; i++) await upsert([edit(i, 'edit ' + i)]);
  const one = (performance.now() - t) / SAVES;
  let rpc;
  if (withHistory) {
    t = performance.now();
    for (let i = 0; i < SAVES; i++) {
      const { collection, id, data } = edit(i, 'rpc ' + i);
      await db.query(`select public.save_records($1, $2, $3)`, [company, JSON.stringify({ id: 'c' + i, description: 'Edited line' }), JSON.stringify([{ collection, id, data }])]);
    }
    rpc = (performance.now() - t) / SAVES;
    const kept = (await db.query(`select count(*)::int n from public.record_history`)).rows[0].n;
    if (kept !== N + 20 + 2 * SAVES) throw new Error(`expected ${N + 20 + 2 * SAVES} history rows, found ${kept}`);
  }
  await db.close();
  return { upload, one, rpc };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const runs = { baseline: [], history: [] };
for (let r = 0; r < ROUNDS; r++) {
  for (const withHistory of [false, true]) {
    const m = await measure(withHistory);
    runs[withHistory ? 'history' : 'baseline'].push(m);
    console.log(`${withHistory ? 'history ' : 'baseline'} round ${r + 1}: one save ${m.one.toFixed(2)} ms${m.rpc ? `, save_records ${m.rpc.toFixed(2)} ms` : ''}, upload ${N} ${m.upload.toFixed(0)} ms`);
  }
}
const base = { one: median(runs.baseline.map((m) => m.one)), upload: median(runs.baseline.map((m) => m.upload)) };
const hist = { one: median(runs.history.map((m) => m.one)), rpc: median(runs.history.map((m) => m.rpc)), upload: median(runs.history.map((m) => m.upload)) };
console.log(`median of ${ROUNDS}: baseline one save ${base.one.toFixed(2)} ms, upload ${base.upload.toFixed(0)} ms; ` +
  `history one save ${hist.one.toFixed(2)} ms, save_records ${hist.rpc.toFixed(2)} ms, upload ${hist.upload.toFixed(0)} ms (${(hist.upload / base.upload).toFixed(2)}x)`);
const failures = [
  hist.one > base.one + 1 && `one save with history ${hist.one.toFixed(2)} ms > baseline ${base.one.toFixed(2)} + 1 ms`,
  hist.rpc > base.one + 1 && `save_records ${hist.rpc.toFixed(2)} ms > baseline ${base.one.toFixed(2)} + 1 ms`,
  hist.upload > 3 * base.upload && `upload with history ${hist.upload.toFixed(0)} ms > 3 x baseline ${base.upload.toFixed(0)} ms`,
].filter(Boolean);
for (const f of failures) console.log('FAIL ' + f);
if (!failures.length) console.log('PASS history stays within budget');
process.exitCode = failures.length ? 1 : 0;

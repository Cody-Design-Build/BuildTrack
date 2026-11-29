// Pins the legacy money rule (src/core/money-in/rules.ts) to what main printed. Under a base
// version's own rules it builds the jobs in scripts/money-cases.ts, saves them as that version
// saves them, continues every job (a void, an invoice to 100%, a payment), and writes a fingerprint
// of every figure the base shows (scripts/printed-figures.ts) for the saved and the continued data,
// and for main's saved sample data (scripts/fixtures/db-5d0192d.json), to
// scripts/fixtures/money-main.json. scripts/money-data.test.ts reads the same data with this
// checkout and checks every fingerprint.
//
//   node scripts/money-pin.mjs [--base <git ref>]
//
// The base defaults to the commit the fixture was captured from, so running it again reproduces the
// fixture; pass --base only to capture it from another version. It writes only the fixture and a
// temporary folder, and never connects to the database.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const fixture = path.join(root, 'scripts/fixtures/money-main.json');
const args = process.argv.slice(2);
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
const baseRef = args.includes('--base') ? args[args.indexOf('--base') + 1] : existsSync(fixture) ? JSON.parse(readFileSync(fixture, 'utf8')).base.commit : undefined;
if (!baseRef) {
  console.error('money-pin: pass --base <git ref>: the version whose money rules to pin.');
  process.exit(2);
}
const sha = git('rev-parse', '--verify', `${baseRef}^{commit}`);

const work = mkdtempSync(path.join(tmpdir(), 'money-pin-'));
try {
  const tree = path.join(work, 'base');
  mkdirSync(path.join(tree, 'scripts'), { recursive: true });
  execFileSync('sh', ['-c', `git -C "${root}" archive "${sha}" src | tar -x -C "${tree}"`]);
  for (const f of ['printed-figures.ts', 'money-cases.ts']) copyFileSync(path.join(root, 'scripts', f), path.join(tree, 'scripts', f));
  // ids and clocks fixed, so the saved records are the same every time
  writeFileSync(path.join(work, 'freeze.mjs'), `let s = 7; Math.random = () => ((s = (s * 48271) % 2147483647) / 2147483647);
const NOW = Date.parse('2026-11-28T12:00:00'), D = Date;
globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };\n`);
  const entry = path.join(work, 'entry.ts'), out = path.join(work, 'entry.mjs');
  writeFileSync(entry, `
import ${JSON.stringify(path.join(work, 'freeze.mjs'))};
import { readFileSync } from 'node:fs';
import { readyDb, seed } from ${JSON.stringify(path.join(tree, 'src/seed'))};
import { buildCases, continueJobs, fingerprints } from ${JSON.stringify(path.join(tree, 'scripts/money-cases'))};
const pin = async (db) => ({ figures: await fingerprints(db), continued: await fingerprints(continueJobs(db)) });
const empty = { ...seed(), jobs: [], budgets: [], budgetLines: [], invoices: [], payments: [], activity: [] };
const sample = readyDb(JSON.parse(readFileSync(${JSON.stringify(path.join(root, 'scripts/fixtures/db-5d0192d.json'))}, 'utf8')));
const cases = [];
for (const c of buildCases(empty)) cases.push({ ...c, ...(await pin(readyDb({ ...structuredClone(empty), ...structuredClone(c.records) }))) });
process.stdout.write(JSON.stringify({ sample: await pin(sample), cases }));
`);
  await build({
    entryPoints: [entry], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    nodePaths: [path.join(root, 'node_modules')], resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'], logLevel: 'error',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const pinned = JSON.parse(execFileSync(process.execPath, [out], { encoding: 'utf8', maxBuffer: 1 << 28, cwd: work }));
  const subject = git('log', '-1', '--format=%h %s', sha);
  writeFileSync(fixture, `${JSON.stringify({
    about: 'What main printed under the legacy money rule, as a fingerprint of every figure (scripts/printed-figures.ts) per document, screen and agent tool result: for main\'s saved sample data (db-5d0192d.json) and for the jobs in scripts/money-cases.ts saved through main\'s own rules (their records are here), each also after scripts/money-cases.ts continues it. Written by node scripts/money-pin.mjs; checked by scripts/money-data.test.ts.',
    base: { commit: sha, subject },
    ...pinned,
  })}\n`);
  console.log(`Pinned ${pinned.cases.length} cases and the sample data under ${subject} → ${path.relative(root, fixture)}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

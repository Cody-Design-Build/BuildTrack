// What a change to the money rules would change on real data: every figure this checkout shows
// that another version (origin/main unless --base says otherwise) shows differently, on the same
// data. It reads a Settings → Data backup file (or the sample data when none is given) and
// compares, under both versions: every figure every proposal, change order, invoice, bill and bid
// package prints, each invoice's status, balance, overdue, whether it's on Home's unpaid list and
// whether it takes a payment, each job's billing, money picture and job costing, Home's lists, the
// Documents list, every data source and every number the read-only agent tools return
// (scripts/printed-figures.ts). Its first line says whether anything prints differently; then it
// lists documents already sent or signed (the customer or vendor has them), drafts, and
// BuildTrack's own screens and agent tools.
//
// Budgets keep the money rule they were made under (src/core/money-in/rules.ts), so on any backup
// of existing data the answer should be "Nothing prints differently".
//
//   node scripts/money-check.mjs [buildtrack-backup.json] [--base <git ref>] [--offline] [--json]
//
// Run it BEFORE merging a change to the rules. Once it's merged, origin/main has the same rules as
// the checkout and there is nothing to compare: the check refuses. To look again later, pass
// --base <the commit before the change>. With the default base it fetches origin/main first
// (--offline skips that and says so), and it names the exact commit it compared against.
//
// It refuses anything that isn't a backup (the same check as Settings → Data → Restore). It only
// reads: it never connects to the database, and it writes only in a temporary folder outside the
// checkout (the base version's src from `git archive`, both versions bundled with esbuild).
// Exit status: 0 when it compared, 2 when it refused.
import { build } from 'esbuild';
import { loaders } from './loaders.mjs';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const baseRef = flag('--base') ?? 'origin/main';
const asJson = args.includes('--json');
const offline = args.includes('--offline');
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--base');
const root = path.resolve(import.meta.dirname, '..');
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let work = '';
/** Stops with a reason, and exit status 2: nothing was compared. */
function refuse(why) {
  if (work) rmSync(work, { recursive: true, force: true });
  console.error(`money-check: ${why}`);
  process.exit(2);
}

// The base: fetched when it's origin's, then pinned to one commit.
let fetched = 'not fetched';
const remote = /^origin\/(.+)$/.exec(baseRef);
if (remote && !offline) {
  try {
    git('fetch', '--quiet', 'origin', remote[1]);
    fetched = 'fetched just now';
  } catch (e) {
    refuse(`couldn't fetch ${baseRef} (${String(e.stderr || e.message).trim()}). Pass --offline to compare with the copy this checkout has.`);
  }
} else if (remote) fetched = 'not fetched (--offline), so it may be behind GitHub';
let baseSha = '';
try {
  baseSha = git('rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`);
} catch {
  refuse(`${baseRef} isn't a commit here.`);
}
const baseLine = git('log', '-1', '--format=%h %ad %s', '--date=short', baseSha);
const headSha = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--', 'src') !== '';
const sameRules = (() => {
  try {
    git('diff', '--quiet', baseSha, '--', 'src');
  } catch {
    return false;
  }
  return git('ls-files', '--others', '--exclude-standard', '--', 'src') === '';
})();
if (sameRules) {
  refuse(`${baseRef} (${baseLine}) has the same src/ as this checkout, so there is nothing to compare. Run this before merging a change to the money rules, or pass --base <the commit before the change>.`);
}

work = mkdtempSync(path.join(tmpdir(), 'money-check-'));
const entry = (tree) => `
import ${JSON.stringify(path.join(work, 'freeze-date.mjs'))};
import { readFileSync } from 'node:fs';
import * as seeds from ${JSON.stringify(path.join(tree, 'src/seed'))};
import { everyDocument, everyToolResult } from ${JSON.stringify(path.join(tree, 'scripts/printed-figures'))};
const [mode, file, today] = process.argv.slice(2);
if (mode === 'sample') process.stdout.write(JSON.stringify(seeds.seed()));
else if (mode === 'check') {
  try { seeds.readBackup(readFileSync(file, 'utf8')); process.stdout.write('{}'); } catch (e) { process.stdout.write(JSON.stringify({ refused: e.message })); }
} else {
  const db = seeds.readyDb(JSON.parse(readFileSync(file, 'utf8')));
  process.stdout.write(JSON.stringify([...(await everyDocument(db, today)), ...(await everyToolResult(db))]));
}
`;

/** Bundles the figures printer against the src in `tree` (into the temporary folder) and returns a runner for it. */
async function printer(tree, name) {
  if (tree !== root) {
    mkdirSync(path.join(tree, 'scripts'));
    copyFileSync(path.join(root, 'scripts/printed-figures.ts'), path.join(tree, 'scripts/printed-figures.ts'));
  }
  const entryFile = path.join(work, `entry-${name}.ts`), out = path.join(work, `money-check-${name}.mjs`);
  writeFileSync(entryFile, entry(tree));
  await build({
    entryPoints: [entryFile], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    nodePaths: [path.join(root, 'node_modules')], resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'], logLevel: 'error', plugins: loaders, // ?raw: the document templates the sample data uses
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  return (mode, data = '', today = '') => JSON.parse(execFileSync(process.execPath, [out, mode, data, today], { maxBuffer: 1 << 30, encoding: 'utf8', cwd: work }));
}

/** Figures by where they are (a second figure in the same place, like a second payment, gets " (2)"). */
function byPlace(figures) {
  const seen = new Map();
  return new Map(figures.map((f) => {
    const n = (seen.get(f.where) ?? 0) + 1;
    seen.set(f.where, n);
    return [n > 1 ? `${f.where} (${n})` : f.where, f.text];
  }));
}

/** The changes between two sets of figures, entry by entry and place by place. */
function compare(before, after) {
  const was = new Map(before.map((e) => [e.key, e]));
  const changed = [];
  for (const e of after) {
    const w = was.get(e.key);
    was.delete(e.key);
    const [old, now] = [byPlace(w?.figures ?? []), byPlace(e.figures)];
    const diffs = [...new Set([...old.keys(), ...now.keys()])]
      .filter((k) => old.get(k) !== now.get(k))
      .map((k) => ({ where: k, old: old.get(k) ?? '(none)', new: now.get(k) ?? '(none)' }));
    if (diffs.length) changed.push({ ...e, diffs });
  }
  for (const w of was.values()) changed.push({ ...w, diffs: [{ where: '(all of it)', old: `${w.figures.length} figures`, new: '(none)' }] });
  return changed;
}

const AUDIENCES = [
  ['sent', 'Already sent or signed (the customer or vendor has these)'],
  ['draft', 'Drafts (not sent yet)'],
  ['internal', "BuildTrack's own screens and agent tools (job billing, job costing, tool results)"],
];

try {
  // Both versions see the same moment, so whatever depends on today (overdue) matches.
  const now = Date.now();
  writeFileSync(path.join(work, 'freeze-date.mjs'), `const NOW = ${now}; const D = Date;
globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };\n`);
  const today = new Date(now - new Date(now).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const baseTree = path.join(work, 'base');
  mkdirSync(baseTree);
  execFileSync('sh', ['-c', `git -C "${root}" archive "${baseSha}" src | tar -x -C "${baseTree}"`]);
  const head = await printer(root, 'head');
  const base = await printer(baseTree, 'base');

  let data = file && path.resolve(file);
  if (data) {
    let verdict;
    try {
      verdict = head('check', data);
    } catch (e) {
      verdict = { refused: String(e.message).split('\n')[0] };
    }
    if (verdict.refused) refuse(`${file} is not a backup BuildTrack can restore (${verdict.refused}). Download one in Settings → Data → Download backup.`);
  } else {
    data = path.join(work, 'sample.json');
    writeFileSync(data, JSON.stringify(base('sample')));
  }
  const before = base('figures', data, today), after = head('figures', data, today);
  const changed = compare(before, after);
  const count = (list, a) => list.filter((e) => e.audience === a).length;
  const where = file ? path.resolve(file) : `the sample data as ${baseRef} makes it`;

  if (asJson) {
    console.log(JSON.stringify({
      nothingPrintsDifferently: !changed.length,
      base: { ref: baseRef, commit: baseSha, fetched }, head: { commit: headSha, uncommittedChangesToSrc: dirty }, data: where, today,
      totals: Object.fromEntries(AUDIENCES.map(([a]) => [a, { compared: count(after, a), changed: count(changed, a) }])), changed,
    }, null, 2));
  } else {
    const moved = changed.length;
    console.log(moved ? `${moved} of ${after.length} documents, screens and tool results print differently.\n` : 'Nothing prints differently.\n');
    console.log(`Base: ${baseRef} = ${baseLine} (${baseSha}), ${fetched}`);
    console.log(`Head: this checkout, ${headSha.slice(0, 7)}${dirty ? ' with uncommitted changes to src/' : ''}`);
    console.log(`Data: ${where}, dates as of ${today}`);
    console.log(`Compared ${after.reduce((s, e) => s + e.figures.length, 0).toLocaleString()} figures in ${after.length} documents, screens and tool results.\n`);
    for (const [a, title] of AUDIENCES) console.log(`${title}: ${count(changed, a)} of ${count(after, a)} change`);
    for (const [a, title] of AUDIENCES) {
      const docs = changed.filter((c) => c.audience === a);
      if (!docs.length) continue;
      console.log(`\n${title}:`);
      for (const c of docs) {
        console.log(`  ${c.name}  [${c.key}]`);
        for (const d of c.diffs) console.log(`    ${d.where}: ${d.old} → ${d.new}`);
      }
    }
    if (!file) {
      const [a, b] = [base('sample'), head('sample')];
      const lists = Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
      console.log(lists.length ? `\nThis checkout's own sample data (for a new company or the demo) differs from ${baseRef}'s in: ${lists.join(', ')}.` : `\nThis checkout's own sample data is the same as ${baseRef}'s.`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

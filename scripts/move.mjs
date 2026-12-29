// Moves source files and points every import at the new place, so a move leaves nothing behind:
//
//   node scripts/move.mjs src/plugins/budgets/budgets.ts src/core/money-in/budgets.ts [from to]…
//
// Each pair is `git mv`ed, its own relative imports are rewritten for where it now is, and every
// .ts/.tsx/.mjs file under src/ and scripts/ that imported it now imports the new path. When the
// destination already exists, the file is not moved: merge its contents by hand, then delete it.
// Importers are rewritten either way. Paths resolve as TypeScript does (exact case, .ts before .tsx).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
if (!args.length || args.length % 2) {
  console.error('usage: node scripts/move.mjs <from> <to> [<from> <to>]…');
  process.exit(1);
}
const moves = new Map();
for (let i = 0; i < args.length; i += 2) moves.set(resolve(root, args[i]), resolve(root, args[i + 1]));
for (const from of moves.keys()) if (!existsSync(from)) throw new Error(`${relative(root, from)} doesn't exist`);

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|mjs)$/.test(name) ? [p] : [];
  });

/** The file a relative specifier names, as TypeScript resolves it, or undefined. */
function resolveSpec(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  for (const p of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
}

/** A specifier from one file to another, in the style of the original (extension kept only if it had one). */
function specFor(fromFile, target, original) {
  let rel = relative(dirname(fromFile), target).split(sep).join('/');
  if (!/\.(ts|tsx|mjs|js)$/.test(original)) rel = rel.replace(/\.(ts|tsx)$/, '').replace(/\/index$/, '');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

const SPEC = /((?:^|\n)\s*(?:import|export)\b[^'"`;]*?from\s*|import\s*\(\s*|(?:^|\n)\s*import\s+)(['"])(\.[^'"]*)\2/g;

/** A file's text with its relative imports rewritten: `was` is where it was, `now` where it will be. */
function rewritten(text, was, now) {
  return text.replace(SPEC, (all, head, q, spec) => {
    const target = resolveSpec(was, spec);
    if (!target) return all;
    const to = moves.get(target) ?? target;
    if (to === target && now === was) return all;
    return `${head}${q}${specFor(now, to, spec)}${q}`;
  });
}

// work out every new text while every old path still exists, then write and move
const writes = new Map();
const changed = [];
for (const f of [...files(join(root, 'src')), ...files(join(root, 'scripts'))]) {
  const text = readFileSync(f, 'utf8');
  const target = moves.get(f);
  if (target && existsSync(target)) continue; // merged by hand
  const next = rewritten(text, f, target ?? f);
  if (target) writes.set(f, next);
  else if (next !== text) (writeFileSync(f, next), changed.push(relative(root, f)));
}
for (const [from, to] of moves) {
  if (!writes.has(from)) {
    console.log(`merge by hand: ${relative(root, from)} into ${relative(root, to)}, then delete it`);
    continue;
  }
  execFileSync('mkdir', ['-p', dirname(to)]);
  execFileSync('git', ['mv', from, to], { cwd: root });
  writeFileSync(to, writes.get(from));
  console.log(`moved ${relative(root, from)} → ${relative(root, to)}`);
}
console.log(`rewrote imports in ${changed.length} file${changed.length === 1 ? '' : 's'}${changed.length ? `: ${changed.join(', ')}` : ''}`);

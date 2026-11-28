// Checks the plugin boundaries (src/plugins/README.md), as `npm run test:agent` does first:
//
// - a plugin never imports another plugin's files (listing it in `requires` doesn't excuse it):
//   shared data and rules are core's (src/core/), and plugins share the rest through contracts;
// - a core plugin (always on) never requires one that can be switched off;
// - the kernel (src/core, src/components, src/pages, src/model.ts…) never imports a plugin's files.
//   It may use the files at the top of src/plugins (registry.ts, sdk.ts…), which are the kernel's;
// - core (src/core/) has no React: the agent server runs its rules.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const src = join(root, 'src');
const pluginsDir = join(src, 'plugins');

/** Kernel files that still import a plugin, and why. Keep this list shrinking. */
const KERNEL_EXCEPTIONS = {
  'src/agent/plugins.ts': 'the list of plugins’ agent tools, like src/plugins/index.ts for the app',
};

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });

/** Every module specifier a source file imports. */
function specsOf(file) {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** The files a source file imports, resolved to paths under src/ (packages are skipped). */
function importsOf(file) {
  return specsOf(file).flatMap((s) => (s.startsWith('.') ? [resolve(dirname(file), s)] : s.startsWith('@/') ? [join(src, s.slice(2))] : []));
}

/** The plugin folder a path is in ('bids'), or undefined for anything else. */
function pluginOf(path) {
  const rel = relative(pluginsDir, path);
  if (rel.startsWith('..') || !rel.includes(sep)) return undefined; // outside, or a kernel file at the top
  return rel.split(sep)[0];
}

const plugins = new Map();
for (const name of readdirSync(pluginsDir)) {
  const dir = join(pluginsDir, name);
  if (!statSync(dir).isDirectory()) continue;
  const base = readFileSync(join(dir, 'base.ts'), 'utf8');
  const id = base.match(/\bid:\s*'([^']+)'/)?.[1];
  const requires = [...(base.match(/\brequires:\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  plugins.set(name, { id, requires, core: /\bcore:\s*true\b/.test(base) });
}

const problems = [];
const show = (p) => relative(root, p).split(sep).join('/');

for (const [name, p] of plugins) {
  for (const file of files(join(pluginsDir, name))) {
    for (const target of importsOf(file)) {
      const other = pluginOf(target);
      if (!other || other === name) continue;
      problems.push(`${show(file)} → ${show(target)}: ${p.id} imports another plugin's files. Move what it needs into core (src/core/), or read it through a contract (sdk.ts).`);
    }
  }
  if (p.core) {
    for (const r of p.requires) {
      const needed = [...plugins.values()].find((x) => x.id === r);
      if (needed && !needed.core) problems.push(`${p.id} is core (always on) but requires ${r}, which can be switched off.`);
    }
  }
}

for (const file of files(src).filter((f) => !show(f).startsWith('src/plugins/'))) {
  if (KERNEL_EXCEPTIONS[show(file)]) continue;
  for (const target of importsOf(file)) {
    if (pluginOf(target)) problems.push(`${show(file)} is kernel code but imports ${show(target)} from a plugin. Move what it needs into the kernel, or read it through a contract.`);
  }
}

for (const file of files(join(src, 'core'))) {
  if (file.endsWith('.tsx')) problems.push(`${show(file)} is a .tsx file in core. Core is data and rules only; screens belong to a plugin.`);
  for (const spec of specsOf(file)) {
    if (/^react(-dom)?(\/|$)/.test(spec)) problems.push(`${show(file)} imports ${spec}. Core has no React: the agent server runs its rules.`);
  }
}

if (problems.length) {
  console.log(`✗ plugin boundaries: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log(`✓ plugin boundaries: ${plugins.size} plugins; no plugin imports another; the kernel imports no plugin; core has no React`);

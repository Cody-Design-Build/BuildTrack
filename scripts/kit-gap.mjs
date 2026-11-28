// What BuildTrack's own plugins use from the app that an installed plugin can't get from the kit
// (src/plugins/kit.tsx, '@buildtrack/sdk'). The kit is a promise that's hard to take back, so
// this only reports: add to the kit what a company's plugin should really be able to do.
//
//   node scripts/kit-gap.mjs            the gap, grouped by where it comes from
//   node scripts/kit-gap.mjs --names    one line per name, with the plugins that use it
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const src = join(root, 'src');
const pluginsDir = join(src, 'plugins');
const show = (p) => relative(root, p).split(sep).join('/');

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });

// what the kit offers: its own members, and the ones inside kit.ui
const kitSrc = readFileSync(join(pluginsDir, 'kit.tsx'), 'utf8');
const members = (name) => {
  const block = kitSrc.match(new RegExp(`(?:export )?const ${name} = \\{([\\s\\S]*?)\\n\\};`));
  // one per line (`money,` or `now: localIso,`) or several (`Button, Badge,`)
  return block ? block[1].split(/[,\n]/).map((part) => part.trim().match(/^([A-Za-z_$][\w$]*)(?::.*)?$/)?.[1]).filter(Boolean) : [];
};
const offered = new Set([...members('kit'), ...members('ui')]);
// the kit's names for things the app calls something else
const SAME_AS = { localIso: 'now', todayYmd: 'today', useStore: 'useData', useStoreOf: 'useData', PageHeaderView: 'PageHeader', PageView: 'Page', definePluginBase: 'definePlugin' };

// the slots a built-in plugin fills, and the ones an installed plugin can
const installedSrc = readFileSync(join(pluginsDir, 'installed.ts'), 'utf8');
const listed = (name) => [...(installedSrc.match(new RegExp(`${name} = \\[([^\\]]*)\\]`))?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
const canFill = new Set(['nav', ...listed('SCREENS'), ...listed('INLINE_SCREENS'), ...listed('DATA_HOOKS'), 'skills', 'collections', 'requires', 'role']);
const sdkSrc = readFileSync(join(pluginsDir, 'sdk.ts'), 'utf8');
const pluginFields = [...sdkSrc.slice(sdkSrc.indexOf('export interface Plugin<')).matchAll(/^\s{2}([a-zA-Z]+)\??[(:<]/gm)].map((m) => m[1]);

const gap = new Map(); // source file → name → plugins using it
const filled = new Map(); // slot or hook → plugins
for (const folder of readdirSync(pluginsDir).filter((n) => statSync(join(pluginsDir, n)).isDirectory())) {
  for (const file of files(join(pluginsDir, folder))) {
    const text = readFileSync(file, 'utf8');
    if (/(base\.ts|index\.tsx)$/.test(file)) {
      for (const f of pluginFields) if (new RegExp(`^\\s{2}${f}[(:,]`, 'm').test(text)) filled.set(f, (filled.get(f) ?? new Set()).add(folder));
    }
    for (const m of text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
      if (m[1]) continue; // types cost nothing at run time
      const spec = m[3];
      if (!spec.startsWith('.') && !spec.startsWith('@/')) continue; // a package
      const target = spec.startsWith('@/') ? join(src, spec.slice(2)) : resolve(dirname(file), spec);
      if (target.startsWith(join(pluginsDir, folder) + sep)) continue; // its own files
      const from = show(target);
      for (const raw of m[2].split(',').map((n) => n.trim()).filter((n) => n && !n.startsWith('type '))) {
        const name = raw.split(/\s+as\s+/)[0];
        if (offered.has(name) || offered.has(SAME_AS[name])) continue;
        if (!gap.has(from)) gap.set(from, new Map());
        const users = gap.get(from);
        users.set(name, (users.get(name) ?? new Set()).add(folder));
      }
    }
  }
}

const names = process.argv.includes('--names');
let count = 0;
for (const [from, users] of [...gap].sort()) {
  count += users.size;
  if (names) for (const [n, who] of [...users].sort()) console.log(`${from}  ${n}  (${[...who].sort().join(', ')})`);
  else console.log(`${from}: ${[...users.keys()].sort().join(', ')}`);
}
const noSlot = [...filled].filter(([f]) => !canFill.has(f) && !['id', 'name', 'description', 'version', 'author', 'core', 'apiVersion', 'reads', 'writes'].includes(f));
console.log(`\n${count} things BuildTrack's own plugins import that the kit doesn't offer, from ${gap.size} files.`);
console.log(noSlot.length ? `Plugin options only a built-in plugin can use: ${noSlot.map(([f, who]) => `${f} (${[...who].sort().join(', ')})`).join('; ')}.` : 'An installed plugin can use every option a built-in one does.');

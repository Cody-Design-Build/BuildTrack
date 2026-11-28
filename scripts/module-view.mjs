// Points a plugin's files at its own view of the data (see Db in src/data.ts), when one of its
// lists stops being named in Db:
//
//   node scripts/module-view.mjs schedule ScheduleDb
//
// In src/plugins/<folder>/ (types.ts aside, which declares the view) it turns useStore() into
// useStoreOf<View>() and makes `Db` mean the view. Safe to run again. Then run `npx tsc --noEmit`:
// what still fails is code outside the plugin that reads its list, which is the point.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, view] = process.argv.slice(2);
if (!folder || !view) {
  console.error('usage: node scripts/module-view.mjs <plugin folder> <ViewType>');
  process.exit(1);
}
const dir = join('src/plugins', folder);
let changed = 0;
for (const name of readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && f !== 'types.ts')) {
  const file = join(dir, name);
  const before = readFileSync(file, 'utf8');
  let text = before;
  const viewImports = [];

  // the store, typed as the view
  if (/\buseStore\(\)/.test(text)) {
    text = text.replace(/\buseStore\(\)/g, `useStoreOf<${view}>()`);
    text = text.replace(/import \{([^}]*)\} from '(\.\.\/\.\.\/store|@\/store)';/, (_, names, from) => {
      const list = names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => (n === 'useStore' ? 'useStoreOf' : n));
      return `import { ${[...new Set(list)].join(', ')} } from '${from}';`;
    });
    viewImports.push(view);
  }

  // `Db` means the view
  text = text.replace(/import type \{([^}]*)\} from '(\.\.\/\.\.\/data|@\/data)';\n/, (line, names, from) => {
    const list = names.split(',').map((n) => n.trim()).filter(Boolean);
    if (!list.includes('Db')) return line;
    viewImports.push(`${view} as Db`);
    const rest = list.filter((n) => n !== 'Db');
    return rest.length ? `import type { ${rest.join(', ')} } from '${from}';\n` : '';
  });

  if (viewImports.length) {
    const already = text.match(/import type \{([^}]*)\} from '\.\/types';/);
    if (already) {
      const list = [...new Set([...already[1].split(',').map((n) => n.trim()).filter(Boolean), ...viewImports])];
      text = text.replace(already[0], `import type { ${list.join(', ')} } from './types';`);
    } else {
      const lastImport = [...text.matchAll(/^import [^;]*;\n/gm)].pop();
      const at = lastImport ? lastImport.index + lastImport[0].length : 0;
      text = `${text.slice(0, at)}import type { ${viewImports.join(', ')} } from './types';\n${text.slice(at)}`;
    }
  }
  if (text !== before) {
    writeFileSync(file, text);
    changed++;
    console.log(`  ${file}`);
  }
}
console.log(`${changed} file${changed === 1 ? '' : 's'} changed in ${dir}`);

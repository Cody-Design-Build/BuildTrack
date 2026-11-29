// Bundles and runs a TypeScript test with esbuild, which Vite already brings along:
// scripts/agent.test.ts (the agent server's tests) unless another file is named. The bundle goes
// in node_modules/.cache so it finds the packages. `import x from './file?raw'` gives the file's
// text, as Vite does (the document templates in src/documents/ are read that way).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const raw = {
  name: 'raw',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: resolve(a.resolveDir, a.path.slice(0, -'?raw'.length)), namespace: 'raw' }));
    b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: readFileSync(a.path, 'utf8'), loader: 'text' }));
  },
};

const entry = process.argv[2] ?? 'scripts/agent.test.ts';
const out = `node_modules/.cache/buildtrack/${basename(entry).replace(/\.ts$/, '.mjs')}`;
await build({
  entryPoints: [entry], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
  packages: 'external', resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'], logLevel: 'warning', plugins: [raw],
});
try {
  execFileSync(process.execPath, [out], { stdio: 'inherit' });
} catch {
  process.exit(1);
}

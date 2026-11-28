// Bundles and runs a TypeScript test with esbuild, which Vite already brings along:
// scripts/agent.test.ts (the agent server's tests) unless another file is named. The bundle goes
// in node_modules/.cache so it finds the packages.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

const entry = process.argv[2] ?? 'scripts/agent.test.ts';
const out = `node_modules/.cache/buildtrack/${basename(entry).replace(/\.ts$/, '.mjs')}`;
await build({
  entryPoints: [entry], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
  packages: 'external', resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'], logLevel: 'warning',
});
try {
  execFileSync(process.execPath, [out], { stdio: 'inherit' });
} catch {
  process.exit(1);
}

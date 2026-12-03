// Bundles and runs scripts/import-surface-procurement.ts with esbuild (same pattern as scripts/import-jobtread.mjs).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { loaders } from './loaders.mjs';

const out = 'node_modules/.cache/buildtrack/import-surface-procurement.mjs';
await build({
  entryPoints: ['scripts/import-surface-procurement.ts'],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  resolveExtensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
  logLevel: 'warning',
  plugins: loaders,
});

try {
  execFileSync(process.execPath, [out, ...process.argv.slice(2)], { stdio: 'inherit' });
} catch {
  process.exit(1);
}

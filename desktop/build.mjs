// Bundles BuildTrack Desktop's Electron main process (dist/main.js) and preload script
// (dist/preload.js) using the same ?raw / ?inline loaders and .ts-only server resolution
// as scripts/build-agent.mjs, with only `electron` kept external so packaged installers
// are completely self-contained.
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loaders } from '../scripts/loaders.mjs';

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [resolve(here, 'src/main.ts')],
  outfile: resolve(here, 'dist/main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron'],
  resolveExtensions: ['.ts', '.mjs', '.js', '.json'],
  plugins: loaders,
  banner: {
    js: "import { createRequire as __btCreateRequire } from 'node:module'; const require = __btCreateRequire(import.meta.url);",
  },
});

await build({
  entryPoints: [resolve(here, 'src/preload.ts')],
  outfile: resolve(here, 'dist/preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  resolveExtensions: ['.ts', '.mjs', '.js', '.json'],
});

console.log('Built desktop/dist/main.js and desktop/dist/preload.cjs');

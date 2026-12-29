// Bundles the CLI (cli/src/) into one file, cli/dist/buildtrack.js, with no runtime dependencies.
// Uses the repository's own packages (the root package.json pins them). Part of `npm run check`.
import { build } from 'esbuild';
import { chmodSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outfile = join(here, 'dist/buildtrack.js');
await build({
  entryPoints: [join(here, 'src/main.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true, legalComments: 'none',
  // some bundled packages call require() for Node's own modules
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
console.log(`Built cli/dist/buildtrack.js (${Math.round(statSync(outfile).size / 1024)} kB)`);

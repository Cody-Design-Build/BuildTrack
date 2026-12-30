// Keep the service credential out of web builds and API routes.
import { build } from 'esbuild';
import { loaders } from './loaders.mjs';

await build({
  entryPoints: ['scripts/publish-files-cli.ts'], outfile: 'node_modules/.cache/buildtrack/publish-files.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external',
  resolveExtensions: ['.ts', '.js', '.mjs', '.json'], plugins: loaders,
});

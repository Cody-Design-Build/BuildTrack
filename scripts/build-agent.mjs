// Bundles the server's functions: the agent server (src/agent/http.ts and everything it uses)
// into api/_agent.mjs for api/mcp.js, the PDF function (src/documents/server/http.ts) into
// api/_pdf.mjs for api/pdf.js, and the Files service (src/files-server/http.ts) into api/_files.mjs
// for api/files.js. Packages stay in node_modules, where Vercel finds them, and each function is
// traced on its own, so the browser in the PDF function never weighs on /mcp.
// Part of `npm run build` and `npm run check`.
//
// The server can't use the browser app: .tsx files aren't resolved here, so importing one (e.g.
// store.tsx) fails the build, and so does anything that reads Vite's import.meta.env.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { loaders } from './loaders.mjs';
import { DROPBOX_DELETE } from './dropbox-deletes.mjs';
import { FUNCTIONS } from './server-functions.mjs';

for (const [outfile, entry] of Object.entries(FUNCTIONS)) {
  try {
    await build({
      entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      packages: 'external', resolveExtensions: ['.ts', '.mjs', '.js', '.json'], logLevel: 'silent', plugins: loaders,
      banner: { js: `// Built by scripts/build-agent.mjs from ${entry}. Do not edit.` },
    });
  } catch (e) {
    console.error(`\nThe server (${entry}) can't be built:\n${e.message}\n\nServer code can't import .tsx files or the browser app; see docs/agents.md → How it's built.`);
    process.exit(1);
  }
  if (readFileSync(outfile, 'utf8').includes('import.meta.env')) {
    console.error(`\n${entry} uses import.meta.env, which only exists in the browser app. See docs/agents.md → How it's built.`);
    process.exit(1);
  }
  console.log(`Built ${outfile}`);
}
// /mcp asks the PDF function over HTTP; the browser would add 75 MB to every agent request
if (/puppeteer|sparticuz|chromium|pdfium/i.test(readFileSync('api/_agent.mjs', 'utf8'))) {
  console.error('\napi/_agent.mjs uses the PDF renderer. Agent tools call the PDF function (ctx.pdf) instead of importing it.');
  process.exit(1);
}
// BuildTrack never deletes in Dropbox (docs/files.md): the Files service names no delete route,
// in its own function or in /mcp, whose files tools run it in process
for (const bundle of ['api/_files.mjs', 'api/_agent.mjs']) {
  const deletes = readFileSync(bundle, 'utf8').match(DROPBOX_DELETE);
  if (deletes) {
    console.error(`\n${bundle} names a Dropbox delete route (${deletes[0]}). BuildTrack never deletes in Dropbox; see docs/files.md.`);
    process.exit(1);
  }
}

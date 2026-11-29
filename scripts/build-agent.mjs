// Bundles the server's functions: the agent server (src/agent/http.ts and everything it uses)
// into api/_agent.mjs for api/mcp.js, and the PDF function (src/documents/server/http.ts) into
// api/_pdf.mjs for api/pdf.js. Packages stay in node_modules, where Vercel finds them, and each
// function is traced on its own, so the browser in the PDF function never weighs on /mcp.
// Part of `npm run build` and `npm run check`.
//
// The server can't use the browser app: .tsx files aren't resolved here, so importing one (e.g.
// store.tsx) fails the build, and so does anything that reads Vite's import.meta.env.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { loaders } from './loaders.mjs';

const FUNCTIONS = { 'api/_agent.mjs': 'src/agent/http.ts', 'api/_pdf.mjs': 'src/documents/server/http.ts' };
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
if (/puppeteer|sparticuz|chromium/i.test(readFileSync('api/_agent.mjs', 'utf8'))) {
  console.error('\napi/_agent.mjs uses the PDF renderer. Agent tools call the PDF function (ctx.pdf) instead of importing it.');
  process.exit(1);
}

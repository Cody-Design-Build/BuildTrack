import path from 'node:path';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { themeCss } from './src/theming/engine';
import { BUILTIN_THEMES } from './src/theming/packs/builtin';
import { build as bundle } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { onward } from './api/dropbox/callback.js';
import { loaders } from './scripts/loaders.mjs';

// Which build this is, shown in the status corner. On Vercel the commit and
// environment come from Vercel; locally from git.
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
const git = (cmd: string) => {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
};
const build = {
  version: pkg.version,
  commit: (process.env.VERCEL_GIT_COMMIT_SHA || git('git rev-parse HEAD')).slice(0, 7) || 'unknown',
  branch: process.env.VERCEL_GIT_COMMIT_REF || git('git rev-parse --abbrev-ref HEAD'),
  env: process.env.VERCEL_ENV || 'local', // production | preview | development | local
  built: new Date().toISOString(),
};

/** Writes version.json next to the app, so open copies can tell when a newer build is live. */
function versionFile(): Plugin {
  return {
    name: 'buildtrack-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(build) });
    },
  };
}

/**
 * Writes the default theme's colours into index.html, so the very first paint (before any
 * script, with no saved look yet) is already in BuildTrack's colours. Generated from the
 * theme's definition by the same engine as every other theme, so it's never copied by hand.
 */
function defaultThemeCss(): Plugin {
  return {
    name: 'buildtrack-default-theme',
    transformIndexHtml(html) {
      const css = themeCss(BUILTIN_THEMES.find((t) => t.id === 'buildtrack')!);
      return html.replace('<style id="bt-theme-default"></style>', `<style id="bt-theme-default">\n${css}\n</style>`);
    },
  };
}

const bundled = new Map<string, Promise<Record<string, (request: Request, env?: unknown) => Promise<Response>>>>();
/**
 * A server module for the dev server, bundled as `npm run build` bundles the functions
 * (scripts/build-agent.mjs), once per start: the PDF function reads its fonts through `?inline`,
 * which Vite's own module loader doesn't give it in development.
 */
function serverBundle(entry: string) {
  if (!bundled.has(entry)) {
    const out = path.resolve(__dirname, `node_modules/.cache/buildtrack/dev-${path.basename(entry).replace(/\.ts$/, '.mjs')}`);
    bundled.set(entry, bundle({
      entryPoints: [path.resolve(__dirname, entry)], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      packages: 'external', resolveExtensions: ['.ts', '.mjs', '.js', '.json'], logLevel: 'warning', plugins: loaders,
    }).then(() => import(/* @vite-ignore */ `${pathToFileURL(out).href}?${Date.now()}`)));
  }
  return bundled.get(entry)!;
}

/**
 * The server's functions in development, where Vercel's functions don't run: /api/pdf runs the real
 * PDF function with this mode's settings and a Chrome on this machine (CHROME_PATH, else the usual
 * places), so Download PDF works in `npm run dev:live`; plain `npm run dev` has no Supabase, and the
 * app prints there instead of asking. `npm run dev:pdf` (`--mode pdf`) serves /api/pdf and
 * /__dev/pdf from scripts/dev-pdf.ts instead: the real function on a fake database holding the
 * sample data, for driving Download PDF. And the Files functions: Dropbox's redirect to
 * /api/dropbox/callback goes on to /files/connected (api/dropbox/callback.js), and /api/files runs
 * the real Files service with this mode's settings (`npm run dev:live`: .env.live.local, which
 * needs the Dropbox app's settings for connecting to work; plain `npm run dev` has no Supabase, so
 * it answers that nothing is set up). `npm run dev:dropbox` (`--mode dropbox`) serves /api/files and
 * /__dev/dropbox from scripts/dev-dropbox.ts instead: the real service on a fake Dropbox and a fake
 * database, for looking at the connected screens. This plugin only runs in the dev server.
 */
function filesInDevelopment(): Plugin {
  return {
    name: 'buildtrack-files',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        const url = `http://${req.headers.host}${req.url}`;
        if (path === '/api/dropbox/callback') {
          res.writeHead(302, { location: onward(url), 'cache-control': 'no-store' }).end();
          return;
        }
        const fake = server.config.mode === 'dropbox';
        const fakePdf = server.config.mode === 'pdf';
        const pdf = path === '/api/pdf' || (fakePdf && path.startsWith('/__dev/pdf'));
        if (!pdf && path !== '/api/files' && !(fake && path.startsWith('/__dev/dropbox'))) return next();
        try {
          const e = loadEnv(server.config.mode, server.config.root, '');
          const env = {
            supabaseUrl: e.VITE_SUPABASE_URL, supabaseKey: e.VITE_SUPABASE_PUBLISHABLE_KEY, dropboxAppKey: e.DROPBOX_APP_KEY,
            dropboxAppSecret: e.DROPBOX_APP_SECRET, tokenKey: e.FILES_TOKEN_KEY, tokenKeyPrevious: e.FILES_TOKEN_KEY_PREVIOUS,
          };
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
          const request = new Request(url, { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
          if (pdf) process.env.CHROME_PATH ??= ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => existsSync(p));
          const reply: Response = fakePdf && pdf
            ? await (await serverBundle('scripts/dev-pdf.ts')).devPdf(request)
            : pdf
            ? await (await serverBundle('src/documents/server/http.ts')).handlePdfRequest(request, env)
            : fake
            ? await (await server.ssrLoadModule('/scripts/dev-dropbox.ts')).devFiles(request)
            : await (await server.ssrLoadModule('/src/files-server/http.ts')).handleFilesRequest(request, env);
          res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()));
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), versionFile(), defaultThemeCss(), filesInDevelopment()],
  base: '/',
  define: { __BUILD__: JSON.stringify(build) },
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // sandbox.html: where sandboxed plugins run (src/sandbox/)
    rollupOptions: { input: { main: path.resolve(__dirname, 'index.html'), sandbox: path.resolve(__dirname, 'sandbox.html') } },
  },
  // the sandbox frame has an opaque origin ("null"), so it loads the app's scripts and styles
  // cross-origin; they're public anyway (vercel.json sends the same header in production)
  server: { cors: { origin: '*' } },
  preview: { cors: { origin: '*' } },
});

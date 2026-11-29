import path from 'node:path';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { themeCss } from './src/theming/engine';
import { BUILTIN_THEMES } from './src/theming/packs/builtin';
import { onward } from './api/dropbox/callback.js';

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

/**
 * The Files functions in development, where Vercel's functions don't run: Dropbox's redirect to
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
        if (path !== '/api/files' && !(fake && path.startsWith('/__dev/dropbox'))) return next();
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
          const reply: Response = fake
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

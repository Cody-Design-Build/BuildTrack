import path from 'node:path';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { themeCss } from './src/theming/engine';
import { BUILTIN_THEMES } from './src/theming/packs/builtin';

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

export default defineConfig({
  plugins: [react(), tailwindcss(), versionFile(), defaultThemeCss()],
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

// What Vite does with an import's `?` suffix, for esbuild: `?raw` gives a file's text (the
// document templates) and `?inline` a data: URL (Standard's fonts on the server). Used by
// scripts/build-agent.mjs and scripts/agent-test.mjs, and wherever a script bundles code that
// reaches the sample data (scripts/files.test.ts, scripts/money-check.mjs).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const suffix = (name, loader) => ({
  name,
  setup(b) {
    const filter = new RegExp(`\\?${name}$`);
    b.onResolve({ filter }, (a) => {
      const spec = a.path.slice(0, -`?${name}`.length);
      const path = spec.startsWith('.') ? resolve(a.resolveDir, spec) : createRequire(`${a.resolveDir}/`).resolve(spec);
      return { path, namespace: name };
    });
    b.onLoad({ filter: /.*/, namespace: name }, (a) => ({ contents: readFileSync(a.path), loader }));
  },
});

export const loaders = [suffix('raw', 'text'), suffix('inline', 'dataurl')];

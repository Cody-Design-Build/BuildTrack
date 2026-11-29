// Keeps docs/dropbox-review.md true (`npm run test:agent`): the scopes it asks Dropbox for are the
// ones the app is registered with, and every Dropbox route the server can call is listed under the
// scope Dropbox's API spec gives it. A route string the test can't read whole fails it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { authorizeUrl } from '../src/files-server/oauth';
import { keyring } from '../src/files-server/crypto';
import { FUNCTIONS } from './server-functions.mjs';
import { loaders } from './loaders.mjs';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};

/**
 * Each route's scope, from the `scope` attribute in Dropbox's API spec
 * (github.com/dropbox/dropbox-api-spec: files.stone, users.stone, auth.stone, sharing.stone).
 * `files/tags/*` are in files.stone too, marked `is_preview`. A route named `search:2` there is
 * `search_v2` over HTTP. null: the route takes no scope.
 */
const ROUTE_SCOPE: Record<string, string | null> = {
  'auth/token/revoke': null,
  'users/get_current_account': 'account_info.read',
  'files/get_metadata': 'files.metadata.read',
  'files/list_folder': 'files.metadata.read',
  'files/list_folder/continue': 'files.metadata.read',
  'files/list_folder/get_latest_cursor': 'files.metadata.read',
  'files/search_v2': 'files.metadata.read',
  'files/search/continue_v2': 'files.metadata.read',
  'files/download': 'files.content.read',
  'files/get_temporary_link': 'files.content.read',
  'files/get_thumbnail_batch': 'files.content.read',
  'files/get_temporary_upload_link': 'files.content.write',
  'files/upload': 'files.content.write',
  'files/upload_session/start': 'files.content.write',
  'files/upload_session/append_v2': 'files.content.write',
  'files/upload_session/finish': 'files.content.write',
  'files/create_folder_v2': 'files.content.write',
  'files/move_v2': 'files.content.write',
  'files/tags/add': 'files.metadata.write',
  'files/tags/remove': 'files.metadata.write',
  'sharing/get_file_metadata/batch': 'sharing.read',
};

// Paths from the repository's root: the test runs there, bundled into node_modules/.cache.
const read = (path: string) => readFileSync(path, 'utf8');
const ticked = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

// ---------- Which files can call Dropbox ----------
// Every source under src/files-server/; every source bundled into a server function; and any
// other server file in src/ or api/ that imports from src/files-server/ (beyond its types, api.ts)
// or names a Dropbox API host. Browser code (.tsx, and the app's .ts it never bundles) holds no
// Dropbox token and can't call Dropbox.
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|mts|js|mjs)$/.test(name) && !/^_.*\.mjs$/.test(name) ? [p] : [];
});
const scanned = new Set(walk('src/files-server'));
for (const entry of Object.values(FUNCTIONS)) {
  const { metafile } = await build({
    entryPoints: [entry], bundle: true, write: false, metafile: true, platform: 'node', format: 'esm', target: 'node22',
    packages: 'external', resolveExtensions: ['.ts', '.mjs', '.js', '.json'], logLevel: 'silent', plugins: loaders,
  });
  for (const input of Object.keys(metafile.inputs)) if (/^(src|api)\//.test(input)) scanned.add(input);
}
const USES_DROPBOX = /from\s+['"][^'"]*files-server\/(?!api['"])[^'"]+['"]|dropboxapi\.com/;
for (const file of [...walk('src'), ...walk('api')]) if (USES_DROPBOX.test(read(file))) scanned.add(file);

// ---------- What they call ----------
const NAMESPACES = 'files|users|auth|sharing|file_requests|file_properties|paper|account|check|contacts|team|team_log|openid|seen_state';
const ROUTE = new RegExp(`^(?:${NAMESPACES})(?:/[a-z0-9_]+)+$`);
const NAMESPACED = new RegExp(`^(?:${NAMESPACES})/`);
const HOST_ONLY = /^https:\/\/[a-z]+\.dropboxapi\.com$/;
const OAUTH = /^https:\/\/api\.dropboxapi\.com\/oauth2\/token$/;
/** call()'s own join of a host and the route its caller passed; each caller's route is checked where it is written. */
const DISPATCH = { file: join('src/files-server/dropbox.ts'), text: '${host}/2/${route}' };
const LITERAL = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const lineOf = (code: string, at: number) => code.slice(0, at).split('\n').length;

const called = new Set<string>();
const unread: string[] = [];
for (const file of [...scanned].sort()) {
  // comments out, keeping line numbers; a `//` inside a string (https://…) follows a non-space
  const code = read(file).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1');
  for (const m of code.matchAll(LITERAL)) {
    const text = m[0].slice(1, -1);
    const where = `${file}:${lineOf(code, m.index ?? 0)}`;
    if (file === DISPATCH.file && text === DISPATCH.text) continue;
    const at = text.indexOf('/2/');
    if (at >= 0 && (text.includes('dropboxapi.com') || text.startsWith('${') || text.startsWith('/2/'))) {
      const route = text.slice(at + 3).split('?')[0];
      if (ROUTE.test(route)) called.add(route);
      else unread.push(`${where} ${m[0]}`);
    } else if (text.includes('dropboxapi.com')) {
      if (!HOST_ONLY.test(text) && !OAUTH.test(text)) unread.push(`${where} ${m[0]}`);
    } else if (NAMESPACED.test(text)) {
      if (ROUTE.test(text)) called.add(text);
      else unread.push(`${where} ${m[0]}`);
    }
  }
  // call(session, route, …): the route must be written there as a string, so the lines above read it
  if (!/\bcall\b/.test(code) || !(file.startsWith('src/files-server/') || /import\s*\{[^}]*\bcall\b[^}]*\}\s*from\s*['"][^'"]*files-server\//.test(code))) continue;
  for (const m of code.matchAll(/(?<![.\w]|function\s)call\s*(?:<(?:[^<>]|<[^<>]*>)*>)?\s*\(/g)) {
    let i = (m.index ?? 0) + m[0].length;
    for (let depth = 0; i < code.length; i++) {
      const ch = code[i];
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth--;
      else if (ch === ',' && depth === 0) break;
      if (depth < 0) break;
    }
    const rest = code.slice(i + 1).trimStart();
    if (code[i] !== ',' || !/^['"`]/.test(rest)) unread.push(`${file}:${lineOf(code, m.index ?? 0)} call() with a route that isn't written as a string`);
  }
}
check(scanned.has(join('src/files-server/http.ts')) && [...scanned].some((f) => f.startsWith('src/agent/')) && [...scanned].some((f) => f.startsWith('src/documents/server/')),
  `every server source is read: src/files-server/, and what the three functions bundle (${scanned.size} files)`);
check(called.has('users/get_current_account') && called.has('files/list_folder'), `the server's Dropbox routes are found (${called.size})`);
check(!unread.length, `every Dropbox route the server names can be read whole${unread.length ? `:\n    ${unread.join('\n    ')}` : ''}`);

// ---------- What the app is registered with, and what connecting asks for ----------
const url = new URL(authorizeUrl({ key: 'app-key' }, keyring(Buffer.alloc(32, 1).toString('base64')), { c: 'c', u: 'u', r: 'https://x.test/api/dropbox/callback', v: '' }, 0));
const permissions = read('docs/self-hosting.md').split('\n').find((l) => l.includes('**Permissions**'));
const registered = new Set(ticked(permissions ?? '').filter((s) => /^[a-z_]+\.[a-z_.]+$/.test(s)));
check(registered.size > 0, `docs/self-hosting.md lists the registered scopes (${[...registered].join(', ')})`);
const asked = (url.searchParams.get('scope') ?? '').split(' ').filter(Boolean);
check(asked.length === registered.size && asked.every((s) => registered.has(s)),
  `the authorize link names exactly the registered scopes, so Dropbox grants those and nothing else (${asked.join(' ')})`);
check(!asked.some((s) => s.startsWith('team') || s.startsWith('members') || s.startsWith('groups')),
  'the authorize link names no team scope, so a team admin connecting gets a token for themselves, not the whole team');

// ---------- The review text ----------
const review = read('docs/dropbox-review.md');
interface Row { scope: string; keep: boolean; routes: string[] }
const rows: Row[] = review.split('\n')
  .filter((l) => /^\| `[a-z_]+\.[a-z_.]+` \|/.test(l))
  .map((l) => {
    const cells = l.split('|').slice(1, -1).map((c) => c.trim());
    return { scope: ticked(cells[0])[0], keep: /^keep$/i.test(cells[1]), routes: ticked(cells[cells.length - 1]) };
  });
const listed = new Set(rows.map((r) => r.scope));
check(rows.length > 0, `docs/dropbox-review.md has a row per scope (${rows.length})`);
check(listed.size === registered.size && [...listed].every((s) => registered.has(s)),
  'every scope in docs/dropbox-review.md is one the app is registered with, and every registered scope has a row');

for (const route of [...called].sort()) {
  if (!(route in ROUTE_SCOPE)) {
    check(false, `${route}: the server calls it, but its scope isn't known. Add it from Dropbox's API spec to ROUTE_SCOPE here and to docs/dropbox-review.md`);
    continue;
  }
  const scope = ROUTE_SCOPE[route];
  if (scope === null) {
    check(ticked(review).includes(route), `${route} needs no scope, and docs/dropbox-review.md names it`);
    continue;
  }
  const row = rows.find((r) => r.scope === scope);
  check(!!row && row.keep && row.routes.includes(route), `${route} needs ${scope}, which docs/dropbox-review.md keeps and lists it under`);
}

for (const row of rows) {
  const wrong = row.routes.filter((r) => ROUTE_SCOPE[r] !== row.scope);
  check(!wrong.length, `${row.scope}: every route its row lists needs it${wrong.length ? ` (not ${wrong.join(', ')})` : ''}`);
  if (row.keep) {
    check(row.routes.length > 0, `${row.scope} is kept, and its row says which routes use it`);
    const notYet = row.routes.filter((r) => !called.has(r));
    if (notYet.length) console.log(`  note: ${row.scope} lists routes the server doesn't call yet: ${notYet.join(', ')}`);
  } else {
    const needs = [...called].filter((r) => ROUTE_SCOPE[r] === row.scope);
    check(!needs.length && !row.routes.length, `${row.scope} is marked Drop, and the server calls nothing that needs it${needs.length ? ` (it calls ${needs.join(', ')})` : ''}`);
  }
}

console.log(`\n${passed} ✓, ${failed} ✗`);
if (failed) process.exit(1);

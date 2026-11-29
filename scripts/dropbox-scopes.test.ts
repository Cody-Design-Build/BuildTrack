// Keeps docs/dropbox-review.md true (`npm run test:agent`): the scopes it asks Dropbox for are the
// ones the app is registered with, and every Dropbox route the Files service calls is listed under
// the scope Dropbox's API spec gives it.
import { readdirSync, readFileSync } from 'node:fs';
import { authorizeUrl } from '../src/files-server/oauth';
import { keyring } from '../src/files-server/crypto';

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};

/**
 * Each route's scope, from the `scope` attribute in Dropbox's API spec
 * (github.com/dropbox/dropbox-api-spec: files.stone, users.stone, auth.stone, sharing.stone). A
 * route named `search:2` there is `search_v2` over HTTP. null: the route takes no scope.
 */
const ROUTE_SCOPE: Record<string, string | null> = {
  'auth/token/revoke': null,
  'users/get_current_account': 'account_info.read',
  'files/get_metadata': 'files.metadata.read',
  'files/list_folder': 'files.metadata.read',
  'files/list_folder/continue': 'files.metadata.read',
  'files/search_v2': 'files.metadata.read',
  'files/search/continue_v2': 'files.metadata.read',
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

// ---------- What the server calls ----------
const NAMESPACES = 'files|users|auth|sharing|file_requests|file_properties|paper|account|check|contacts|team|team_log|openid|seen_state';
const routePattern = new RegExp(`['"\`]((?:${NAMESPACES})/[a-z0-9_/]+)['"\`]`, 'g');
const called = new Set<string>();
for (const name of readdirSync('src/files-server')) {
  if (!name.endsWith('.ts')) continue;
  const code = read(`src/files-server/${name}`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  for (const m of code.matchAll(routePattern)) called.add(m[1]);
}
check(called.has('users/get_current_account') && called.has('files/list_folder'), `the server's Dropbox routes are found in src/files-server/ (${called.size})`);

// ---------- What the app is registered with, and what connecting asks for ----------
const url = new URL(authorizeUrl({ key: 'app-key' }, keyring(Buffer.alloc(32, 1).toString('base64')), { c: 'c', u: 'u', r: 'https://x.test/api/dropbox/callback', v: '' }, 0));
check(!url.searchParams.has('scope'), 'the authorize link names no scope, so Dropbox grants every scope the app is registered with');

const permissions = read('docs/self-hosting.md').split('\n').find((l) => l.includes('**Permissions**'));
const registered = new Set(ticked(permissions ?? '').filter((s) => /^[a-z_]+\.[a-z_.]+$/.test(s)));
check(registered.size > 0, `docs/self-hosting.md lists the registered scopes (${[...registered].join(', ')})`);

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

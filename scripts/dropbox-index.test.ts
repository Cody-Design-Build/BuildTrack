import assert from 'node:assert/strict';
import { syncIndex, indexConfig, disableIndex } from './dropbox-index';
import { searchCompanyFiles, editCompanyFile } from '../src/plugins/documents/company-files';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './publish-files';

const config = {
  account: 'acct',
  root: '123',
  index: indexConfig.parse({
    id: 'id:folder',
    path: '/Team/Jobs',
    rules: [
      { folder: '/Oak', job: 'j1' },
      { folder: '/Oak/Plans', tags: ['Plan'] },
    ],
  }),
};
const first = {
  '.tag': 'file',
  path_display: '/Team/Jobs/Oak/Plans/Main.pdf',
  path_lower: '/team/jobs/oak/plans/main.pdf',
  id: 'id:one',
  rev: '1',
  size: 12,
  server_modified: '2026-02-02T12:00:00Z',
};
const folder = {
  '.tag': 'folder',
  path_display: config.index.path,
  path_lower: '/team/jobs',
  id: config.index.id,
};
let mode = 'scan';
const calls: string[] = [];
const request: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const path = new URL(req.url).pathname;
  calls.push(path);
  if (path.endsWith('get_current_account'))
    return Response.json({ account_id: 'acct', root_info: { root_namespace_id: '123' } });
  assert.equal(req.headers.get('authorization'), 'Bearer sample');
  assert.equal(JSON.parse(req.headers.get('Dropbox-API-Path-Root')!).root, '123');
  const body = await req.json();
  if (path.endsWith('get_metadata')) {
    assert.equal(body.path, 'id:folder');
    return Response.json(mode === 'wrong' ? { ...folder, id: 'id:unapproved' } : folder);
  }
  if (path.endsWith('list_folder')) {
    assert.equal(body.path, 'id:folder');
    assert.equal(body.recursive, true);
    return Response.json({ entries: [folder, folderChild, first], cursor: 'first', has_more: true });
  }
  assert.ok(path.endsWith('/continue'));
  if (mode === 'expired' && body.cursor === 'next')
    return Response.json({ error: { '.tag': 'reset' } }, { status: 409 });
  if (mode === 'outside')
    return Response.json({
      cursor: 'unsafe',
      has_more: false,
      entries: [{ ...first, path_lower: '/team/jobs-other/private.pdf' }],
    });
  if (body.cursor === 'first') return Response.json({ entries: [], cursor: 'next', has_more: false });
  assert.equal(body.cursor, 'next');
  return Response.json({
    entries: [
      { '.tag': 'deleted', path_lower: first.path_lower },
      {
        ...first,
        path_display: '/Team/Jobs/Oak/Renamed.pdf',
        path_lower: '/team/jobs/oak/renamed.pdf',
        rev: '2',
      },
    ],
    cursor: 'done',
    has_more: false,
  });
};
const folderChild = { ...folder, path_lower: '/team/jobs/oak' };
let state = { generation: 0, binding: '', cursor: null as string | null };
type Change = { type: string; id?: string; job?: string; autoTags?: string[] };
const pages: { reset: boolean; complete: boolean; items: Change[] }[] = [];
async function store(command: Record<string, unknown>) {
  if (command.op === 'checkpoint') return { ...state };
  assert.equal(command.generation, state.generation);
  if (command.op === 'disable') {
    state.cursor = null;
    return {};
  }
  assert.equal(command.op, 'page');
  pages.push(command as (typeof pages)[number]);
  state = {
    generation: state.generation + 1,
    binding: String(command.binding),
    cursor: String(command.cursor),
  };
  return { generation: state.generation };
}
const sync = () => syncIndex(config, 'sample', store, request);
assert.deepEqual(await sync(), { pages: 2, changes: 1 });
assert.equal(pages[0].complete, false);
assert.equal(pages[0].items[0].job, 'j1');
assert.deepEqual(pages[0].items[0].autoTags, ['plan']);
assert.equal(pages[1].complete, true);
mode = 'outside';
await assert.rejects(sync);
assert.equal(state.cursor, 'next');
mode = 'expired';
await sync();
assert.equal(pages[2].reset, true);
mode = 'changes';
calls.length = 0;
await sync();
assert.equal(calls.filter((p) => p.endsWith('list_folder')).length, 0);
assert.deepEqual(
  pages[4].items.map((item) => item.type),
  ['deleted', 'file'],
);
assert.equal(pages[4].items[1].id, first.id);
assert.deepEqual(pages[4].items[1].autoTags, []);
mode = 'wrong';
await assert.rejects(sync);
assert.equal(state.cursor, null);
await disableIndex(store);
const file = {
  id: first.id,
  path: first.path_display,
  modified: first.server_modified,
  rev: '1',
  size: 10,
  autoTags: [],
  tags: [],
  links: [],
  version: 1,
};
const found = await searchCompanyFiles(
  async () => ({
    ready: true,
    checked: first.server_modified,
    files: Array.from({ length: 31 }, (_, i) => ({ ...file, id: 'id:' + i })),
  }),
  {},
);
assert.equal(found.next, 'id:29');
assert.equal(found.files.length, 30);
await assert.rejects(
  editCompanyFile(
    async () => {
      throw Error('should never call');
    },
    { ...file, tags: [''] },
  ),
  /too_small/,
);
console.log(
  'PASS company index folder guard, metadata pagination, cursor recovery, job rules, delta and search',
);

// Exercise the complete outbound path including the refresh after a successful move.
const enabled = { ...config, index: { ...config.index, allowRename: true } };
const original = first.path_display;
const destination = original.replace('Main.pdf', 'Final.pdf');
let scenario = 'stale',
  moves = 0,
  queueReads = 0;
const job = {
  request_id: '11111111-1111-4111-8111-111111111111',
  file_id: first.id,
  old_path: original,
  revision: first.rev,
  new_name: 'Final.pdf',
};
const renameStore = async (command: Record<string, unknown>) => {
  if (command.op === 'renames') {
    queueReads++;
    return [job];
  }
  if (command.op === 'finish') {
    assert.equal(command.ok, ['success', 'already'].includes(scenario));
    return {};
  }
  return store(command);
};
const renameFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = JSON.parse(String(init?.body));
  if (url.pathname.endsWith('get_metadata') && body.path === first.id)
    return Response.json({
      ...first,
      rev: scenario === 'stale' ? '9' : first.rev,
      path_display: scenario === 'already' ? destination : original,
    });
  if (url.pathname.endsWith('/move_v2')) {
    assert.deepEqual(body, { from_path: first.id, to_path: destination, autorename: false });
    moves++;
    if (scenario === 'conflict') return new Response(null, { status: 409 });
    return Response.json({ metadata: { ...first, path_display: destination } });
  }
  if (url.pathname.includes('list_folder'))
    return Response.json({ has_more: false, entries: [], cursor: 'renewed' });
  return request(input, init);
};
mode = 'scan';
await syncIndex(enabled, 'sample', renameStore, renameFetch);
assert.equal(queueReads, 0);
for (scenario of ['stale', 'conflict', 'success', 'already']) {
  const result = await syncIndex(enabled, 'sample', renameStore, renameFetch, true);
  assert.equal(result.blocked, ['stale', 'conflict'].includes(scenario) ? 1 : 0);
}
assert.equal(moves, 2);
console.log('PASS rename opt-in, revision check, conflict, success and completed retry');

// Exercise the literal clean-install example, including the worker's RPC adapter.
const sample = JSON.parse(readFileSync('docs/company-files.md', 'utf8').split('```json')[1].split('```')[0]);
const stateDir = mkdtempSync(join(tmpdir(), 'company-index-'));
const fetchOriginal = globalThis.fetch;
try {
  const configPath = join(stateDir, 'config.json');
  writeFileSync(configPath, JSON.stringify(sample));
  writeFileSync(join(stateDir, 'refresh'), 'sample');
  Object.assign(process.env, {
    FILING_CONFIG: configPath,
    FILING_STATE: stateDir,
    FILING_COMPANY_ID: sample.company,
    FILING_URL: 'https://example.test',
    FILING_APP_KEY: 'sample',
    FILING_SERVICE_KEY: 'sample',
  });
  const operations: string[] = [];
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    operations.push(url.pathname);
    if (url.hostname === 'example.test') {
      assert.equal(url.pathname, '/rest/v1/rpc/sync_company_files');
      const payload = await req.json();
      assert.equal(payload.company, sample.company);
      const { command } = payload;
      if (command.op === 'checkpoint') return Response.json({ generation: 0, binding: '', cursor: null });
      assert.equal(command.op, 'page');
      assert.equal(command.allowRename, false);
      assert.equal(command.items[0].job, 'JOB_ID');
      assert.deepEqual(command.items[0].autoTags, ['plans']);
      return Response.json({ generation: 1 });
    }
    switch (url.pathname) {
      case '/oauth2/token':
        return Response.json({ access_token: 'sample' });
      case '/2/users/get_current_account':
        return Response.json({ account_id: sample.account, root_info: { root_namespace_id: sample.root } });
      case '/2/files/get_metadata':
        return Response.json({
          '.tag': 'folder',
          id: sample.index.id,
          path_display: sample.index.path,
          path_lower: sample.index.path.toLowerCase(),
        });
      case '/2/files/list_folder': {
        const path = sample.index.path + '/Oak Street/Plans/Main.pdf';
        return Response.json({
          has_more: false,
          cursor: 'sample',
          entries: [{ ...first, path_display: path, path_lower: path.toLowerCase() }],
        });
      }
      default:
        throw Error('Unexpected call');
    }
  };
  await run('--index');
  assert.equal(operations.length, 6);
  console.log('PASS documented index-only setup, job assignment and automatic tags');
} finally {
  globalThis.fetch = fetchOriginal;
  rmSync(stateDir, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  symlinkSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plans, publish, contentHash, connect, type Source } from './file-publishing';
import { folderPublisher } from './folder-publisher';
import { run } from './publish-files';
const company = '12345678-1234-4123-8123-123456789abc';
const bytes = Buffer.from('%PDF-Example frozen document');
const sha = createHash('sha256').update(bytes).digest('hex');
const file = {
  fileId: 'pdf-' + sha,
  name: 'Packet.pdf',
  uploaded: '2026-08-01T12:00:00Z',
  type: 'application/pdf',
  size: bytes.length,
};
const pkg = {
  id: 'one',
  name: 'Proposal / café',
  jobId: 'job1',
  about: { kind: 'proposal' },
  status: 'Sent',
  sent: { at: file.uploaded, copies: [{ pdf: file }, { pdf: file }] },
};
const source = { collection: 'packages', data: pkg } as Source;
const [plan] = plans(company, source, 0);
assert.equal(plans(company, source, 0).length, 1);
assert.equal(plans(company, source, Date.parse('2026-09-01')).length, 0);
assert.equal(
  plans(company, { collection: 'packages', data: { ...pkg, status: 'Draft' } } as Source, 0).length,
  0,
);
assert.equal(
  plans(
    company,
    { collection: 'packages', data: { ...pkg, sent: { at: file.uploaded, copies: [{}] } } } as Source,
    0,
  ).length,
  0,
);
const signed = {
  collection: 'budgets',
  data: { id: 'b1', jobId: 'job1', kind: 'Change Order', number: '123', signedCopy: file },
} as Source;
assert.equal(plans(company, signed, 0)[0].kind, 'change-order');
assert.match(plans(company, signed, 0)[0].name, /Signed/);
assert.throws(() =>
  plans(
    company,
    { ...signed, data: { ...signed.data, signedCopy: { ...file, fileId: '../other' } } } as Source,
    0,
  ),
);
const target = { path: '/Jobs/Oak/Agreements', id: 'id:folder', job: 'job1', kind: 'proposal' };
const cfg = { company, account: 'company', root: '12', since: '2026-01-01T00:00:00Z', routes: [target] };
const digest = contentHash(bytes);
assert.equal(digest, createHash('sha256').update(Buffer.from(sha, 'hex')).digest('hex'));
const saved = {
  id: 'id:copy',
  rev: 'abc',
  path_display: target.path + '/' + plan.name,
  size: bytes.length,
  content_hash: digest,
};
const dir = mkdtempSync(join(tmpdir(), 'filing-'));
const originalFetch = globalThis.fetch;
let uploads = 0,
  downloads = 0,
  attempt = 'lost',
  folderId = target.id;
const reply = (data: unknown) => Response.json(data);
const requests: string[] = [];
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  requests.push(url.pathname);
  if (url.pathname === '/rest/v1/records') {
    assert.equal(url.searchParams.get('company_id'), 'eq.' + company);
    if (url.searchParams.has('updated_at')) return reply([{ id: 'one' }]);
    return reply(
      url.searchParams.get('collection') === 'eq.packages' && url.searchParams.get('id') === 'gt.'
        ? [{ id: 'one', data: pkg, updated_at: file.uploaded }]
        : [],
    );
  }
  if (url.pathname === '/storage/v1/object/files/' + company + '/' + file.fileId) {
    assert.equal(req.method, 'GET');
    downloads++;
    return new Response(bytes);
  }
  if (url.pathname === '/oauth2/token') {
    const params = new URLSearchParams(await req.text());
    if (params.has('code')) {
      assert.ok(!params.has('client_secret'));
      assert.equal(
        params.get('code_verifier'),
        JSON.parse(readFileSync(join(dir, 'authorization.json'), 'utf8')).verifier,
      );
      return reply({
        access_token: 'sample',
        refresh_token: 'sample',
        scope: 'account_info.read files.metadata.read files.content.write',
      });
    }
    return reply({ access_token: 'sample' });
  }
  if (url.pathname === '/2/users/get_current_account')
    return reply({
      email_verified: true,
      email: 'filing@example.org',
      account_id: 'company',
      root_info: { root_namespace_id: '12' },
    });
  assert.equal(req.headers.get('authorization'), 'Bearer sample');
  if (url.pathname === '/2/files/get_metadata') {
    const { path } = await req.json();
    if (path === target.path) return reply({ '.tag': 'folder', id: folderId, path_display: path });
    assert.equal(path, saved.path_display);
    return reply(attempt === 'different' ? { ...saved, content_hash: 'other' } : saved);
  }
  assert.equal(url.pathname, '/2/files/upload');
  const args = JSON.parse(req.headers.get('Dropbox-API-Arg')!);
  assert.equal(args.mode, 'add');
  assert.equal(args.autorename, false);
  assert.equal(args.strict_conflict, true);
  assert.equal(args.path, saved.path_display);
  assert.equal(args.content_hash, digest);
  assert.deepEqual(Buffer.from(await req.arrayBuffer()), bytes);
  uploads++;
  if (attempt === 'lost') throw Error('lost response');
  return attempt === 'ok' ? reply(saved) : new Response(null, { status: 409 });
};
try {
  const config = join(dir, 'config.json');
  writeFileSync(config, JSON.stringify(cfg));

  Object.assign(process.env, {
    FILING_STATE: dir,
    FILING_CONFIG: config,
    FILING_COMPANY_ID: company,
    FILING_URL: 'https://example.test',
    FILING_SERVICE_KEY: 'sample',
    FILING_APP_KEY: 'app',
    FILING_APP_SECRET: 'sample',
  });
  delete process.env.FILING_APP_SECRET;
  process.env.FILING_EXPECTED_EMAIL = 'other@example.org';
  const log = console.log;
  let url = '';
  try {
    console.log = (value) => {
      url = value;
    };
    await run('--authorize');
  } finally {
    console.log = log;
  }
  const params = new URL(url).searchParams;
  assert.equal(params.get('code_challenge_method'), 'S256');
  const pending = JSON.parse(readFileSync(join(dir, 'authorization.json'), 'utf8'));
  assert.equal(
    params.get('code_challenge'),
    createHash('sha256').update(pending.verifier).digest('base64url'),
  );
  await assert.rejects(run('--exchange', () => 'sample'));
  assert.ok(!existsSync(join(dir, 'refresh')));
  process.env.FILING_EXPECTED_EMAIL = 'filing@example.org';
  await run('--exchange', () => 'sample');
  assert.ok(!existsSync(join(dir, 'authorization.json')));
  await assert.rejects(run('--exchange', () => 'sample'));
  requests.length = 0;
  await run('--plan');
  assert.equal(uploads, 0);
  assert.equal(downloads, 0);
  assert.ok(requests.every((path) => path === '/rest/v1/records'));
  writeFileSync(config, JSON.stringify({ ...cfg, routes: [{ ...target, job: 'other' }] }));
  await run('--publish');
  assert.equal(process.exitCode, 1);
  assert.equal(downloads, 0);
  assert.equal(uploads, 0);
  process.exitCode = 0;
  writeFileSync(config, JSON.stringify(cfg));
  await assert.rejects(connect('sample', 'wrong', '12'));
  await assert.rejects(connect('sample', 'company', 'other'));
  const send = await connect('sample', 'company', '12');
  folderId = 'id:other';
  await assert.rejects(publish(plan, target, bytes, send));
  folderId = target.id;
  await assert.rejects(publish(plan, target, Buffer.alloc(bytes.length), send));
  assert.equal(uploads, 0);
  await run('--publish');
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  assert.equal(uploads, 1);
  writeFileSync(config, JSON.stringify({ ...cfg, routes: [{ ...target, path: '/Another folder' }] }));
  await run('--publish');
  assert.equal(process.exitCode, 1);
  assert.equal(uploads, 1);
  process.exitCode = 0;
  writeFileSync(config, JSON.stringify(cfg));
  attempt = 'different';
  await run('--publish');
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  attempt = 'same';
  await run('--publish');
  assert.equal(process.exitCode, 0);
  const receipt = JSON.parse(readFileSync(join(dir, plan.key + '.json'), 'utf8'));
  assert.equal(receipt.sha256, sha);
  assert.equal(receipt.rev, 'abc');
  await run('--publish');
  assert.equal(uploads, 3);
  assert.equal(downloads, 4);
  attempt = 'ok';
  assert.equal((await publish(plan, target, bytes, send)).id, saved.id);
  const local = join(dir, 'local');
  const state = join(dir, 'private');
  mkdirSync(state);
  mkdirSync(local + target.path, { recursive: true });
  const folder = await folderPublisher(local, state);
  await assert.rejects(folderPublisher(local, local + target.path));
  await assert.rejects(folder({ path: '/../private' }, plan.name, bytes));
  await assert.rejects(folder(target, '../private', bytes));
  await assert.rejects(folder({ path: '/missing' }, plan.name, bytes));
  symlinkSync(state, local + '/shortcut');
  await assert.rejects(folder({ path: '/shortcut' }, plan.name, bytes));
  symlinkSync(config, local + target.path + '/link');
  await assert.rejects(folder(target, 'link', bytes));
  const destination = local + target.path + '/' + plan.name;
  writeFileSync(
    config,
    JSON.stringify({
      company,
      since: cfg.since,
      folderRoot: local,
      routes: [{ job: plan.job, kind: plan.kind, path: target.path }],
    }),
  );
  process.env.FILING_STATE = state;
  delete process.env.FILING_APP_KEY;
  delete process.env.FILING_APP_SECRET;
  requests.length = 0;
  await run('--plan');
  assert.ok(!existsSync(destination));
  await run('--publish');
  assert.deepEqual(readFileSync(destination), bytes);
  const localReceipt = JSON.parse(readFileSync(join(state, plan.key + '.json'), 'utf8'));
  assert.equal(localReceipt.local, true);
  assert.equal(localReceipt.rev, undefined);
  assert.equal(localReceipt.sha256, sha);
  await folder(target, plan.name, bytes);
  await assert.rejects(folder(target, plan.name, Buffer.alloc(bytes.length)));
  assert.deepEqual(readFileSync(destination), bytes);
  rmSync(destination);
  await run('--publish');
  assert.ok(!existsSync(destination));
  assert.ok(requests.every((path) => path.startsWith('/rest/') || path.startsWith('/storage/')));
  console.log(
    'PASS local publishing without a Dropbox app, traversal, links, conflicts and independent copies',
  );
  console.log('PASS company publishing, identity, original integrity, retries, conflicts and receipts');
} finally {
  globalThis.fetch = originalFetch;
  rmSync(dir, { recursive: true, force: true });
}

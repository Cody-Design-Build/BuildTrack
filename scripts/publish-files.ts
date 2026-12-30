// Server-only, single-pass publisher. No web routes, personal credentials or mount access.
import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { disableIndex, indexConfig, syncIndex } from './dropbox-index';
import { folderPublisher } from './folder-publisher';
import { connect, plans, publish, scope, type Source } from './file-publishing';

const env = process.env;
function required(key: string) {
  const value = env[key];
  if (!value) throw Error('Missing configuration');
  return value;
}
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const common = z
  .object({
    company: z.string().uuid(),
    since: z.string().datetime(),

    routes: z.array(
      z
        .object({
          job: z.string().min(1),
          kind: z.string().min(1),
          path: z
            .string()
            .regex(/^\/[^\x00-\x1f]+$/)
            .refine((p) =>
              p
                .slice(1)
                .split('/')
                .every((c) => c && c !== '.' && c !== '..'),
            ),
          id: z
            .string()
            .regex(/^id:.+$/)
            .optional(),
        })
        .strict(),
    ),
  })
  .strict();

const schema = z.union([
  common
    .extend({ folderRoot: z.string().min(1) })
    .strict()
    .refine((c) => c.routes.length > 0 && c.routes.every((r) => !r.id)),
  common
    .extend({ index: indexConfig.optional(), account: z.string().min(1), root: z.string().regex(/^\d+$/) })
    .strict()
    .refine((c) => (c.index || c.routes.length > 0) && c.routes.every((r) => r.id)),
]);
async function token(grant: Record<string, string>) {
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    body: new URLSearchParams({
      ...grant,
      client_id: required('FILING_APP_KEY'),
      ...(env.FILING_APP_SECRET ? { client_secret: env.FILING_APP_SECRET } : {}),
    }),
  });
  if (!res.ok) {
    const reason = (await res.json().catch(() => null))?.error;
    if (reason === 'invalid_grant') throw Error('Dropbox rejected the code');
    if (reason === 'invalid_client') throw Error('Dropbox app not authorized');
    throw Error('Authorization failed');
  }
  const data = await res.json();
  if (
    !data.access_token ||
    ((grant.code || data.scope) &&
      data.scope?.split(' ').sort().join(' ') !== scope.split(' ').sort().join(' '))
  )
    throw Error('Unexpected grant');
  return data;
}

export async function run(mode = process.argv[2] ?? '--plan', readCode = () => readFileSync(0, 'utf8')) {
  if (
    !['--authorize', '--exchange', '--inspect', '--plan', '--publish', '--index', '--disable-index'].includes(
      mode,
    )
  )
    throw Error();
  const state = required('FILING_STATE');
  if (!isAbsolute(state)) throw Error();
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const credentials = join(state, 'refresh');
  const pendingCode = join(state, 'authorization.json');
  if (mode === '--authorize') {
    if (existsSync(credentials)) throw Error('Already connected');
    const verifier = randomBytes(48).toString('base64url');
    const app = required('FILING_APP_KEY');
    writeFileSync(pendingCode, JSON.stringify({ app, verifier, expires: Date.now() + 30 * 60 * 1000 }), {
      mode: 0o600,
    });

    console.log(
      'https://www.dropbox.com/oauth2/authorize?' +
        new URLSearchParams({
          client_id: app,
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          response_type: 'code',
          token_access_type: 'offline',
          scope,
        }),
    );
    return;
  }
  if (mode === '--exchange') {
    const code = readCode().trim();
    if (!code || existsSync(credentials)) throw Error('Invalid code');
    const pending = read(pendingCode);
    if (pending.app !== required('FILING_APP_KEY') || pending.expires < Date.now() || !pending.verifier)
      throw Error('Expired authorization');
    const data = await token({ grant_type: 'authorization_code', code, code_verifier: pending.verifier });
    if (env.FILING_EXPECTED_EMAIL) {
      const profile = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + data.access_token, 'Content-Type': 'application/json' },
        body: 'null',
      });
      if (!profile.ok) throw Error('Account check failed');
      const user = await profile.json();
      if (!user.email_verified || user.email?.toLowerCase() !== env.FILING_EXPECTED_EMAIL.toLowerCase())
        throw Error('Wrong account');
    }
    if (!data.refresh_token) throw Error('No refresh token');
    writeFileSync(credentials, data.refresh_token, { flag: 'wx', mode: 0o600 });
    unlinkSync(pendingCode);
    return;
  }
  const access = async () =>
    (await token({ grant_type: 'refresh_token', refresh_token: readFileSync(credentials, 'utf8').trim() }))
      .access_token;
  if (mode === '--inspect') {
    const headers = { Authorization: 'Bearer ' + (await access()), 'Content-Type': 'application/json' };
    const post = async (method: string, body: unknown, extra: Record<string, string> = {}) => {
      const r = await fetch('https://api.dropboxapi.com/2/' + method, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { ...headers, ...extra },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw Error();
      return r.json();
    };
    const profile = await post('users/get_current_account', null);
    const root = profile.root_info.root_namespace_id;
    const folder = await post(
      'files/get_metadata',
      { path: required('FILING_FOLDER') },
      { 'Dropbox-API-Path-Root': JSON.stringify({ '.tag': 'root', root }) },
    );
    if (folder['.tag'] !== 'folder') throw Error();
    console.log(
      JSON.stringify({ account: profile.account_id, root, path: folder.path_display, id: folder.id }),
    );
    return;
  }
  const cfg = schema.parse(read(required('FILING_CONFIG')));
  const since = Date.parse(cfg.since);
  const routes = new Map(cfg.routes.map((r) => [JSON.stringify([r.job, r.kind]), r]));
  if (routes.size !== cfg.routes.length || cfg.company !== required('FILING_COMPANY_ID')) throw Error();
  const sb = createClient(required('FILING_URL'), required('FILING_SERVICE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const local = 'folderRoot' in cfg;
  const store = async (command: Record<string, unknown>) => {
    const result = await sb.rpc('sync_company_files', { company: cfg.company, command });
    if (result.error) throw Error('File index unavailable');
    return result.data;
  };
  if (mode === '--disable-index') return disableIndex(store);
  const refreshIndex = async () => {
    if (local || !cfg.index) throw Error('Missing index configuration');
    const result = await syncIndex(
      { ...cfg, index: cfg.index },
      await access(),
      store,
      fetch,
      mode === '--publish',
    );
    console.log(JSON.stringify(result));
    if (result.blocked) process.exitCode = 1;
  };
  if (mode === '--index' || (!routes.size && mode === '--publish')) return refreshIndex();
  const folder = local ? await folderPublisher(cfg.folderRoot, state) : null;
  const send =
    mode !== '--publish' ? null : local ? folder : await connect(await access(), cfg.account, cfg.root);
  const totals = {
    destination: local ? 'local-folder' : 'dropbox-api',
    pending: 0,
    completed: 0,
    published: 0,
    unmapped: 0,
    failed: 0,
  };
  for (const collection of ['packages', 'budgets'] as const) {
    let cursor = '';
    for (;;) {
      const { data, error } = await sb
        .from('records')
        .select('id,data,updated_at')
        .eq('company_id', cfg.company)
        .eq('collection', collection)
        .gt('id', cursor)
        .order('id')
        .limit(50);
      if (error || !data) throw Error();
      if (!data.length) break;
      for (const row of data) {
        cursor = row.id;
        try {
          if (row.data.id !== row.id) throw Error();
          const source: Source = { collection, data: row.data };
          for (const plan of plans(cfg.company, source, since)) {
            const done = join(state, plan.key + '.json');
            if (existsSync(done)) {
              const receipt = read(done);
              if (
                receipt.key !== plan.key ||
                !receipt.sha256 ||
                (local ? receipt.local !== true || receipt.folderRoot !== cfg.folderRoot : !receipt.rev)
              )
                throw Error();
              totals.completed++;
              continue;
            }
            const target = routes.get(JSON.stringify([plan.job, plan.kind]));
            if (!target) {
              if (!send)
                console.log(
                  JSON.stringify({ unmapped: true, job: plan.job, kind: plan.kind, key: plan.key }),
                );
              totals.unmapped++;
              continue;
            }
            if (!send) {
              totals.pending++;
              console.log(
                JSON.stringify({
                  key: plan.key,
                  job: plan.job,
                  kind: plan.kind,
                  stage: plan.stage,
                  folder: target.path,
                  name: plan.name,
                }),
              );
              continue;
            }
            try {
              const original = await sb.storage.from('files').download(cfg.company + '/' + plan.file.fileId);
              if (original.error || !original.data) throw Error();
              const bytes = new Uint8Array(await original.data.arrayBuffer());
              const current = await sb
                .from('records')
                .select('id')
                .eq('company_id', cfg.company)
                .eq('collection', collection)
                .eq('id', row.id)
                .eq('updated_at', row.updated_at)
                .maybeSingle();
              if (current.error || !current.data) throw Error();
              const pending = done + '.pending';
              const intent = JSON.stringify({
                key: plan.key,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                ...(local ? { folderRoot: cfg.folderRoot } : { account: cfg.account, root: cfg.root }),
                target,
                name: plan.name,
              });
              if (!existsSync(pending)) writeFileSync(pending, intent, { flag: 'wx' });
              if (readFileSync(pending, 'utf8') !== intent) throw Error();
              const receipt = await publish(plan, target, bytes, send);
              writeFileSync(
                done + '.tmp',
                JSON.stringify({
                  key: plan.key,
                  job: plan.job,
                  stage: plan.stage,
                  original: plan.file.fileId,
                  ...(local ? { folderRoot: cfg.folderRoot } : {}),
                  ...receipt,
                }),
              );
              renameSync(done + '.tmp', done);
              totals.published++;
            } catch {
              totals.failed++;
              console.error('Copy pending', plan.key);
            }
          }
        } catch {
          totals.failed++;
        }
      }
    }
  }
  console.log(JSON.stringify(totals));
  if (mode === '--publish' && !local && cfg.index) await refreshIndex();
  if (totals.failed || totals.unmapped) process.exitCode = 1;
}

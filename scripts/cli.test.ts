// Tests the buildtrack CLI (cli/) as a person or script uses it: the built file, run as a child
// process with its own config directory, against scripts/agent-dev.mjs (the real agent server on
// the sample data, with a stand-in for Supabase's sign-in server). Part of `npm run test:agent`.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Credentials } from '../cli/src/credentials';

let failures = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures++;
};

execFileSync(process.execPath, ['cli/build.mjs'], { stdio: 'inherit' });
const BIN = resolve('cli/dist/buildtrack.js');
// a Chrome for the PDF function behind pdf and bundle preview, found as scripts/pdf.test.ts finds one
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && existsSync(p));
if (!CHROME) {
  console.log('✗ No Chrome or Chromium found for the pdf and bundle preview tests. Set CHROME_PATH.');
  process.exit(1);
}
const home = mkdtempSync(join(tmpdir(), 'buildtrack-cli-'));
const credsFile = join(home, 'buildtrack/credentials.json');
// the "browser": follows the sign-in server's redirect back to the CLI, as approving would
const browser = join(home, 'browser.mjs');
writeFileSync(browser, "const r = await fetch(process.argv[2], { redirect: 'manual' }); await fetch(r.headers.get('location'));\n");

const server = spawn(process.execPath, ['scripts/agent-dev.mjs', '--port', '0', '--dropbox'], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CHROME_PATH: CHROME } });
const app = await new Promise<string>((ok, fail) => {
  server.stdout.on('data', (d: Buffer) => {
    const m = String(d).match(/ready (http:\/\/127\.0\.0\.1:\d+)/);
    if (m) ok(m[1]);
  });
  server.once('exit', () => fail(new Error('agent-dev stopped')));
});
const dev = async <T,>(path: string, method = 'GET') => (await (await fetch(`${app}${path}`, { method })).json()) as T;
type HistoryRow = { collection: string; record_id: string; change_id: string; context: Record<string, unknown> | null };

// ---------- Running the CLI ----------
type Run = { code: number; stdout: string; stderr: string };
const runs: Run[] = [];
const tokens = new Set<string>();
const creds = () => (existsSync(credsFile) ? (JSON.parse(readFileSync(credsFile, 'utf8')) as Credentials) : null);
const noteTokens = () => {
  const c = creds();
  if (c) tokens.add(c.accessToken).add(c.refreshToken);
};

/** Runs buildtrack; `talk` sees its stderr as it comes and may write to its stdin (or stop it). */
function cli(args: string[], o: { env?: Record<string, string>; cwd?: string; talk?: (stderr: string, stdin: NodeJS.WritableStream, child: ChildProcess) => void } = {}): Promise<Run> {
  const child = spawn(process.execPath, [BIN, ...args], { cwd: o.cwd, env: { ...process.env, XDG_CONFIG_HOME: home, BROWSER: `${process.execPath} ${browser}`, BUILDTRACK_LABEL: '', ...o.env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => {
    stderr += d;
    o.talk?.(stderr, child.stdin, child);
  });
  if (!o.talk) child.stdin.end();
  return new Promise((ok) => child.on('close', (code) => {
    const r = { code: code ?? -1, stdout, stderr };
    runs.push(r);
    noteTokens();
    ok(r);
  }));
}
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);

// ---------- Not signed in, and usage ----------
for (const args of [['whoami'], ['tools'], ['call', 'company_overview']]) check((await cli(args)).code === 3, `${args[0]} before login exits 3`);
check((await cli(['whoami'])).stderr.includes('buildtrack login'), 'not signed in says how to sign in');
check((await cli(['frobnicate'])).code === 2, 'an unknown command exits 2');
check((await cli(['call'])).code === 2, 'call without a tool exits 2');
check((await cli(['call', 'company_overview', '--json', '[1]'])).code === 2, 'call with --json that is not an object exits 2');
check((await cli(['login'])).code === 2, 'the first login without --url exits 2');

// ---------- The docs name every command, and each one explains itself ----------
const docs = readFileSync('docs/agents.md', 'utf8');
const section = docs.slice(docs.indexOf('\n## Command line'), docs.indexOf('\n## ', docs.indexOf('\n## Command line') + 1));
const documented = [...new Set([...section.matchAll(/`buildtrack ([a-z]+)/g)].map((m) => m[1]))];
const offered = [...new Set([...(await cli(['help'])).stdout.matchAll(/^ {2}buildtrack ([a-z]+)/gm)].map((m) => m[1]))];
check(documented.length >= 11 && offered.every((c) => documented.includes(c)), `docs/agents.md's Command line section names every command (${documented.join(', ')})`);
for (const c of documented) {
  const [flag, word] = [await cli([c, '--help']), await cli(['help', c])];
  check(flag.code === 0 && word.code === 0 && flag.stdout.includes(`buildtrack ${c}`) && word.stdout === flag.stdout, `${c} --help and help ${c} explain it (exit 0)`);
}

// ---------- Login by pasted code (no browser) ----------
let codePage = '';
const pasted = await cli(['login', '--url', app, '--name', 'build server', '--no-browser'], {
  talk: (stderr, stdin) => {
    const url = stderr.match(/https?:\/\/\S+\/oauth\/authorize\S+/)?.[0];
    if (!url || codePage) return;
    codePage = 'asked';
    void (async () => {
      const back = (await fetch(url, { redirect: 'manual' })).headers.get('location') ?? '';
      codePage = back;
      stdin.end(`${new URL(back).searchParams.get('code')}\n`); // what the person pastes
    })();
  },
});
check(pasted.code === 0, 'login --no-browser with a pasted code succeeds');
check(new URL(codePage).pathname === '/oauth/code' && new URL(codePage).origin === app, 'without a browser, the approval goes to the app\'s /oauth/code page');
check(creds()?.name === 'build server' && mode(credsFile) === '600' && mode(join(home, 'buildtrack')) === '700', 'pasted-code login stores credentials with mode 600 in a 700 folder');
check(pasted.stdout.includes('Dana Cole') && pasted.stdout.includes('owner'), 'login says who it signed in as');

// ---------- Login by local redirect ----------
const firstClient = creds()?.clientId;
const local = await cli(['login', '--name', 'laptop']); // the address is remembered
check(local.code === 0, 'login by local redirect succeeds');
check(creds()?.name === 'laptop' && creds()?.clientId !== firstClient && mode(credsFile) === '600', 'each login is its own client, stored with mode 600');
check(local.stderr.includes('"build server" still has access'), 'a new login says the earlier connection still has access');
check(local.stderr.includes('127.0.0.1') && /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fcallback/.test(local.stderr), 'the local redirect is a free port on 127.0.0.1');

// ---------- whoami, tools, call ----------
const who = await cli(['whoami', '--json']);
const w = JSON.parse(who.stdout);
check(who.code === 0 && w.person.name === 'Dana Cole' && w.role === 'owner' && w.connection === 'laptop' && w.company === 'Acme Design Build Co.', 'whoami --json: person, company, role and connection');
check((await cli(['whoami'])).stdout.includes('Connection  laptop'), 'whoami prints for people');
const tools = await cli(['tools', '--json']);
const list = JSON.parse(tools.stdout) as { name: string }[];
check(tools.code === 0 && list.some((t) => t.name === 'company_overview') && list.some((t) => t.name === 'create_task'), 'tools --json lists the server\'s tools');
check((await cli(['tools'])).stdout.includes('asks first'), 'tools prints which ones ask first');

const overview = await cli(['call', 'company_overview']);
check(overview.code === 0 && JSON.parse(overview.stdout).company === 'Acme Design Build Co.', 'call runs a reading tool');
check((await cli(['call', 'no_such_tool'])).code === 1, 'an unknown tool exits 1');

const task = await cli(['call', 'create_task', '--json', '{"name":"Check the plans"}', '--label', 'nightly cost report']);
const taskId = task.code === 0 ? JSON.parse(task.stdout).id : '';
const taskRow = (await dev<HistoryRow[]>('/dev/history')).find((r) => r.collection === 'tasks' && r.record_id === taskId);
check(task.code === 0 && taskRow?.context?.label === 'nightly cost report' && taskRow.context.tool === 'create_task', 'call runs a writing tool, and its history row carries the label');
const envTask = await cli(['call', 'create_task', '--json', '{"name":"Order lumber"}'], { env: { BUILDTRACK_LABEL: 'from the environment' } });
const envRow = (await dev<HistoryRow[]>('/dev/history')).find((r) => r.collection === 'tasks' && r.record_id === JSON.parse(envTask.stdout).id);
check(envRow?.context?.label === 'from the environment', 'BUILDTRACK_LABEL labels the run too');
const long = await cli(['call', 'create_task', '--json', '{"name":"Walk the site"}', '--label', `  Nightly · café ${'x'.repeat(100)}`, '--yes']);
const longRow = (await dev<HistoryRow[]>('/dev/history')).find((r) => r.collection === 'tasks' && r.record_id === JSON.parse(long.stdout).id);
check(longRow?.context?.label === `Nightly · café ${'x'.repeat(65)}`, 'a label is trimmed, keeps its accents and is cut to 80 characters');
check(longRow && !('confirmed' in (longRow.context ?? {})), '--yes on a tool that asks nothing records no confirmation');

// ---------- History tells the CLI from other agents ----------
type Told = { id: string; via: string; connection?: string; agent?: string; label?: string; tool?: string; records: { collection: string; id: string }[] };
const told = async (tool: string, args: object, env?: Record<string, string>) => {
  const r = await cli(['call', tool, '--json', JSON.stringify(args)], { env });
  return r.code === 0 ? (JSON.parse(r.stdout).changes as Told[]) : [];
};
const touches = (c: Told, id: string) => c.records.some((r) => r.collection === 'tasks' && r.id === id);
const [made] = await told('record_history', { collection: 'tasks', id: taskId });
check(made?.via === 'cli' && made.connection === 'laptop' && made.label === 'nightly cost report' && made.tool === 'create_task' && !made.agent, 'record_history reports a change made by call as via cli, with the connection\'s name and label');

// an agent that isn't the CLI: its own client, registered without the CLI's address, signed in by hand
const meta = await dev<{ registration_endpoint: string; authorization_endpoint: string; token_endpoint: string }>('/auth/v1/.well-known/oauth-authorization-server');
const redirect = 'http://127.0.0.1:9/callback';
const registered = await (await fetch(meta.registration_endpoint, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Claude', client_uri: 'https://claude.ai', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
})).json() as { client_id: string };
const verifier = randomBytes(32).toString('base64url');
const authorize = new URL(meta.authorization_endpoint);
for (const [k, v] of Object.entries({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) authorize.searchParams.set(k, v);
const code = new URL((await fetch(authorize, { redirect: 'manual' })).headers.get('location') ?? '').searchParams.get('code') ?? '';
const issued = await (await fetch(meta.token_endpoint, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: registered.client_id, code, redirect_uri: redirect, code_verifier: verifier }) })).json() as { access_token: string; refresh_token: string; expires_in: number };
const agentHome = mkdtempSync(join(tmpdir(), 'buildtrack-agent-'));
mkdirSync(join(agentHome, 'buildtrack'), { mode: 0o700 });
const agentCreds: Credentials = { version: 1, url: app, name: 'Claude', clientId: registered.client_id, tokenEndpoint: meta.token_endpoint, accessToken: issued.access_token, refreshToken: issued.refresh_token, expiresAt: new Date(Date.now() + issued.expires_in * 1000).toISOString() };
writeFileSync(join(agentHome, 'buildtrack/credentials.json'), JSON.stringify(agentCreds), { mode: 0o600 });
const asAgent = { XDG_CONFIG_HOME: agentHome };
const agentTask = await cli(['call', 'create_task', '--json', '{"name":"Book the crane"}'], { env: asAgent });
const agentTaskId = agentTask.code === 0 ? JSON.parse(agentTask.stdout).id : '';
const [byAgent] = await told('record_history', { collection: 'tasks', id: agentTaskId });
check(byAgent?.via === 'agent' && byAgent.agent === 'Claude' && !byAgent.connection, 'a change by a client registered without the CLI\'s address is an agent, by its registered name');
const viaCli = await told('recent_changes', { via: 'cli', limit: 100 });
const viaAgent = await told('recent_changes', { via: 'agent', limit: 100 });
check(viaCli.length >= 3 && viaCli.every((c) => c.via === 'cli') && viaCli.some((c) => touches(c, taskId)) && !viaCli.some((c) => touches(c, agentTaskId)), "recent_changes via 'cli': the CLI's changes, not the agent's");
check(viaAgent.length === 1 && touches(viaAgent[0], agentTaskId), "recent_changes via 'agent': the agent's change, not the CLI's");
rmSync(agentHome, { recursive: true, force: true });

// ---------- get ----------
const sample = JSON.parse((await cli(['call', 'company_overview'])).stdout) as { records: Record<string, number>; jobs: { id: string; status: string }[] };
const paged = await cli(['get', 'jobs', '--json'], { env: { BUILDTRACK_PAGE_SIZE: '5' } });
const pagedIds = paged.code === 0 ? (JSON.parse(paged.stdout) as { id: string }[]).map((j) => j.id) : [];
check(sample.jobs.length > 10 && pagedIds.join() === sample.jobs.map((j) => j.id).join(), `get jobs, 5 at a time, returns every sample job (${pagedIds.length})`);
const inProgress = await cli(['get', 'jobs', '--where', 'status=In Progress', '--json']);
const ip = JSON.parse(inProgress.stdout) as { status: string }[];
check(ip.length === sample.jobs.filter((j) => j.status === 'In Progress').length && ip.length > 0 && ip.every((j) => j.status === 'In Progress'), '--where status=… keeps only those records');
const table = await cli(['get', 'jobs', '--limit', '3']);
check(table.code === 0 && table.stdout.trim().split('\n').length === 3 && table.stdout.startsWith(`${sample.jobs[0].id} `), 'get prints a table of id and label, up to --limit');
check((await cli(['get', 'no_such_kind'])).code === 1, 'get of a kind the server doesn\'t have exits 1');
check((await cli(['get', 'jobs', '--where', 'status'])).code === 2, '--where without = exits 2');

// ---------- export ----------
const exportDir = join(home, 'export');
/** Every file under a folder, by path, with its contents. */
const filesIn = (dir: string, under = ''): Map<string, string> => {
  const all = new Map<string, string>();
  for (const f of readdirSync(join(dir, under), { withFileTypes: true })) {
    const p = join(under, f.name);
    if (f.isDirectory()) for (const [k, v] of filesIn(dir, p)) all.set(k, v);
    else all.set(p, readFileSync(join(dir, p), 'utf8'));
  }
  return all;
};
const exported = await cli(['export', exportDir]);
const first = existsSync(exportDir) ? filesIn(exportDir) : new Map<string, string>();
const perCollection = Object.fromEntries(Object.keys(sample.records).map((c) => [c, existsSync(join(exportDir, c)) ? readdirSync(join(exportDir, c)).length : 0]));
check(exported.code === 0 && JSON.stringify(perCollection) === JSON.stringify(sample.records), `export writes one file per record for every collection, as many as company_overview counts (${Object.values(perCollection).reduce((a, b) => a + b, 0)})`);
const aboutIds = (JSON.parse((await cli(['get', 'abouts', '--json'])).stdout) as { id: string }[]).map((a) => a.id).sort();
const aboutFiles = readdirSync(join(exportDir, 'abouts')).map((f) => decodeURIComponent(f.replace(/\.json$/, ''))).sort();
check(aboutIds.some((id) => id.includes(':')) && aboutFiles.join() === aboutIds.join() && !readdirSync(join(exportDir, 'abouts')).some((f) => f.includes(':')), 'ids with a colon become file names without one, that decode back to the id');
const job = JSON.parse(first.get(join('jobs', `${sample.jobs[0].id}.json`)) ?? '{}');
check(job.id === sample.jobs[0].id, 'a record file holds the record');
const facts = readdirSync(join(exportDir, 'facts'));
const oneFact = JSON.parse(first.get(join('facts', `${sample.jobs[0].id}.json`)) ?? '{}');
check(facts.length === sample.jobs.length && oneFact.job_costs && oneFact.job_billing && oneFact.job_budgets, 'one facts file per job, with job_costs, job_billing and job_budgets');
const manifest = JSON.parse(first.get('manifest.json') ?? '{}');
check(manifest.exportedBy === 'buildtrack-cli' && manifest.url === app && manifest.company === 'Acme Design Build Co.' && JSON.stringify(manifest.records) === JSON.stringify(Object.fromEntries(Object.keys(sample.records).sort().map((c) => [c, sample.records[c]]))), 'manifest.json: the app, the company and the counts');
noteTokens();
check(![...first.values()].some((text) => [...tokens].some((t) => text.includes(t))) && !/token/i.test(first.get('manifest.json') ?? ''), 'no exported file holds a token');
check(mode(exportDir) === '700', 'the export folder is readable by this user only');
const again = await cli(['export', exportDir, '--json']);
const second = filesIn(exportDir);
const differ = [...new Set([...first.keys(), ...second.keys()])].filter((k) => first.get(k) !== second.get(k));
check(again.code === 0 && differ.join() === 'manifest.json', 'a second export into the same folder gives byte-identical record and facts files');
check(JSON.stringify({ ...JSON.parse(second.get('manifest.json')!), exportedAt: 0 }) === JSON.stringify({ ...manifest, exportedAt: 0 }), '…and a manifest that differs only in its time');

/** Starts an export and kills it once it has written its first collection. */
const stopped = (dir: string) => cli(['export', dir], { env: { BUILDTRACK_PAGE_SIZE: '1' }, talk: (stderr, _, child) => stderr.includes('  ') && child.kill('SIGKILL') });
const halfDir = join(home, 'half');
const half = await stopped(halfDir);
check(half.code !== 0 && !half.stdout.includes('Exported') && !existsSync(halfDir), 'an export killed part-way leaves no folder');
const kept = await stopped(exportDir);
check(kept.code !== 0 && JSON.stringify([...filesIn(exportDir)]) === JSON.stringify([...second]), '…and leaves an earlier export as it was');
const reruns = [await cli(['export', halfDir]), await cli(['export', exportDir])];
check(reruns.every((r) => r.code === 0) && !readdirSync(home).some((f) => /\.(export|old)-\d+$/.test(f)), 'the next export succeeds and clears what the killed one left');

const nested = join(home, 'backups/weekly/buildtrack');
check((await cli(['export', nested])).code === 0 && existsSync(join(nested, 'manifest.json')), 'export makes the folders above the export folder when they are missing');

const otherDir = join(home, 'other');
mkdirSync(otherDir);
writeFileSync(join(otherDir, 'notes.txt'), 'mine');
const refusedExport = await cli(['export', otherDir]);
check(refusedExport.code === 2 && readdirSync(otherDir).join() === 'notes.txt', 'export refuses a folder holding other files (exit 2) and leaves it alone');

// ---------- history ----------
type Hist = { changes: { id: string; run?: string; description: string; via: string }[] };
const hist = async (...args: string[]) => {
  const r = await cli(['history', ...args, '--json']);
  return r.code === 0 ? (JSON.parse(r.stdout) as Hist).changes : [];
};
const ofTask = await cli(['history', '--record', `tasks/${taskId}`]);
check(ofTask.code === 0 && ofTask.stdout.includes(made.id) && ofTask.stdout.includes('CLI · laptop for Dana Cole · nightly cost report'), 'history --record lists a change made earlier, who made it and how');
const byCli = (await hist('--cli', '--limit', '100')).find((c) => c.id === made.id);
const cliText = await cli(['history', '--cli', '--since', '1h', '--limit', '100']);
check(!!byCli?.run && cliText.stdout.includes(`run ${byCli.run}`), 'history --cli lists it with its run id');
check((await hist('--person')).every((c) => c.via === 'person'), 'history --person lists only changes made in the app');
check((await cli(['history', '--since', 'yesterday'])).code === 2 && (await cli(['history', '--cli', '--agent'])).code === 2, 'a --since it can\'t read, or two of --agent/--cli/--person, exit 2');

// ---------- undo ----------
const done = await cli(['call', 'complete_task', '--json', JSON.stringify({ taskId })]);
const [completed] = await hist('--record', `tasks/${taskId}`);
const isDone = async () => (JSON.parse((await cli(['get', 'tasks', '--where', `id=${taskId}`, '--json'])).stdout) as { done?: boolean }[])[0]?.done === true;
check(done.code === 0 && (await isDone()), 'a task is ticked off with call');
const unasked = await cli(['undo', completed.id]);
check(unasked.code === 1 && (await isDone()) && (await hist('--record', `tasks/${taskId}`))[0].id === completed.id, 'undo without --yes and without a terminal changes nothing and exits 1');
const undone = await cli(['undo', completed.id, '--yes', '--label', 'put it back']);
const [undoChange] = await hist('--record', `tasks/${taskId}`);
check(undone.code === 0 && undone.stdout.includes('Restored:') && !(await isDone()), 'undo <change id> --yes restores the record and says what it restored');
check(undoChange.description.startsWith('Undo: ') && undoChange.via === 'cli', 'history then shows the "Undo: …" change, made by the CLI');
check((await cli(['undo'])).code === 2 && (await cli(['undo', completed.id, '--run', 'r'])).code === 2, 'undo with neither or both of a change id and --run exits 2');

// a run of three changes, from a connection of its own
check((await cli(['login', '--name', 'nightly'])).code === 0, 'a third login for a run of its own');
const runTasks: string[] = [];
for (const name of ['Order tile', 'Call the inspector', 'Send the photos']) runTasks.push(JSON.parse((await cli(['call', 'create_task', '--json', JSON.stringify({ name })], { env: { BUILDTRACK_LABEL: 'three tasks' } })).stdout).id);
const runChanges = (await hist('--cli', '--limit', '100')).filter((c) => c.description.includes('Order tile') || c.description.includes('Call the inspector') || c.description.includes('Send the photos'));
const runId = runChanges[0]?.run ?? '';
check(runChanges.length === 3 && runChanges.every((c) => c.run === runId), 'the three changes share one run id');
const undoRun = await cli(['undo', '--run', runId, '--yes']);
const left = (JSON.parse((await cli(['get', 'tasks', '--json'])).stdout) as { id: string }[]).filter((t) => runTasks.includes(t.id));
check(undoRun.code === 0 && left.length === 0 && (await cli(['get', 'tasks', '--where', `id=${taskId}`, '--json'])).stdout.includes(taskId), 'undo --run undoes the three-change run, and nothing else');

// ---------- pdf ----------
type Doc = { number?: string; kind?: string };
const numbered = async (c: string) => (JSON.parse((await cli(['get', c, '--json'])).stdout) as Doc[]).filter((d) => d.number);
const [invoices, budgets, bills, bidPackages] = [await numbered('invoices'), await numbered('budgets'), await numbered('bills'), await numbered('bidPackages')];
const elsewhere = new Set([...budgets, ...bills, ...bidPackages].map((d) => d.number));
const unique = invoices.find((i) => !elsewhere.has(i.number))!.number!;
const shared = invoices.find((i) => budgets.some((b) => b.number === i.number))!.number!;
const pdfDir = join(home, 'pdfs');
mkdirSync(pdfDir);
const isPdf = (f: string) => existsSync(f) && readFileSync(f).subarray(0, 5).toString() === '%PDF-';
const named = await cli(['pdf', unique], { cwd: pdfDir });
check(named.code === 0 && isPdf(join(pdfDir, `Invoice ${unique}.pdf`)) && named.stdout.includes(`Saved Invoice ${unique}.pdf`), `pdf ${unique} finds the invoice by its number and writes "Invoice ${unique}.pdf", a file that starts with %PDF`);
const pdfAgain = await cli(['pdf', unique], { cwd: pdfDir });
check(pdfAgain.code === 2 && pdfAgain.stderr.includes('--force'), 'pdf refuses to replace an existing file without --force (exit 2)');
check((await cli(['pdf', unique, '--force'], { cwd: pdfDir })).code === 0, '…and replaces it with --force');
const ambiguous = await cli(['pdf', shared], { cwd: pdfDir });
check(ambiguous.code === 2 && ambiguous.stderr.includes('kind invoice') && ambiguous.stderr.includes('--kind'), `pdf ${shared}, a number documents of several kinds share, lists them and asks for --kind (exit 2)`);
const proposal = budgets.find((b) => b.kind === 'Proposal')!.number!;
const alone = await cli(['pdf', proposal, '--kind', 'proposal', '-o', join(pdfDir, 'proposal.pdf'), '--json']);
const contract = await cli(['pdf', proposal, '--kind', 'proposal', '--layout', 'proposal-contract', '-o', join(pdfDir, 'contract.pdf'), '--json']);
const [p1, p2] = [alone, contract].map((r) => (r.code === 0 ? JSON.parse(r.stdout) : {}) as { pages?: number; file?: string });
check(isPdf(join(pdfDir, 'contract.pdf')) && p2.pages! > p1.pages! && statSync(join(pdfDir, 'contract.pdf')).size > statSync(join(pdfDir, 'proposal.pdf')).size, `pdf --layout proposal-contract writes the package, longer than the proposal alone (${p2.pages} pages against ${p1.pages})`);
check((await cli(['pdf', unique, '--kind', 'invoice', '--layout', 'proposal-contract', '-o', join(pdfDir, 'x.pdf')])).code === 1 && !existsSync(join(pdfDir, 'x.pdf')), 'a layout not for its kind exits 1 and writes nothing');

// ---------- bundle ----------
const rowsOf = async (collection: string) => (await dev<HistoryRow[]>('/dev/history')).filter((r) => r.collection === collection).length;
const kitA = join(home, 'kit-standard');
const downloaded = await cli(['bundle', 'download', '-o', kitA]);
check(downloaded.code === 0 && existsSync(join(kitA, 'theme/style.css')) && existsSync(join(kitA, 'GUIDE.md')) && existsSync(join(kitA, 'documents/document.mustache')), 'bundle download unpacks the active templates (Standard) into the folder, GUIDE.md and all');
check((await cli(['bundle', 'download', '-o', kitA])).code === 2, 'bundle download refuses a folder that holds files without --force (exit 2)');
const upload1 = await cli(['bundle', 'upload', kitA, '--note', 'From the CLI', '--json']);
const v1 = upload1.code === 0 ? (JSON.parse(upload1.stdout) as { version: number; existing: boolean; canBeUsed: boolean }) : null;
check(v1 && !v1.existing && v1.canBeUsed, `bundle upload of Standard's folder keeps it as a new version (${v1?.version}) that can be used`);
const kitB = join(home, 'kit-v1');
check((await cli(['bundle', 'download', String(v1?.version), '-o', kitB])).code === 0, `bundle download ${v1?.version} saves that version`);
const [files0, versions0] = [await rowsOf('bundleFiles'), await rowsOf('documentBundles')];
const same = await cli(['bundle', 'upload', kitB]);
check(same.code === 0 && same.stdout.includes(`exactly version ${v1?.version}`) && (await rowsOf('bundleFiles')) === files0 && (await rowsOf('documentBundles')) === versions0, 'bundle download then bundle upload of the same folder is exactly that version: no new version and no new file records');
writeFileSync(join(kitB, 'theme/style.css'), `${readFileSync(join(kitB, 'theme/style.css'), 'utf8')}\n/* darker headings */\n`);
const changed = await cli(['bundle', 'upload', kitB, '--json']);
const v2 = changed.code === 0 ? (JSON.parse(changed.stdout) as { version: number; existing: boolean }) : null;
check(v2 && !v2.existing && v2.version === v1!.version + 1 && (await rowsOf('bundleFiles')) === files0 + 1, `with one file changed, upload makes version ${v2?.version} with exactly one new file record`);
writeFileSync(join(kitB, 'documents/document.mustache'), '{{#meta}}\n<p>{{label}}</p>\n');
const broken = await cli(['bundle', 'upload', kitB]);
check(broken.code === 1 && broken.stderr.includes('documents/document.mustache') && (await rowsOf('documentBundles')) === versions0 + 1, `a folder with a problem that stops it is refused (exit 1), naming the file ("${broken.stderr.trim().split('\n').slice(0, 2).join(' / ')}")`);
const previewDir = join(home, 'preview');
const preview = await cli(['bundle', 'preview', String(v1?.version), 'document', '--on', unique, '-o', previewDir, '--json']);
const shots = preview.code === 0 ? (JSON.parse(preview.stdout) as { files: string[] }).files : [];
check(shots.length >= 1 && shots.every((f) => readFileSync(f).subarray(1, 4).toString() === 'PNG'), `bundle preview saves the page images (${shots.length} PNG)`);
check((await cli(['bundle', 'activate', String(v1?.version), '--note', 'x'])).code === 2 && (await cli(['bundle', 'fly'])).code === 2, 'bundle with an option its subcommand doesn\'t take, or an unknown subcommand, exits 2');
const activeRows = async () => (await dev<HistoryRow[]>('/dev/history')).filter((r) => r.collection === '$meta' && r.record_id === 'documentBundle').length;
const activateUnasked = await cli(['bundle', 'activate', String(v1?.version)]);
check(activateUnasked.code === 1 && activateUnasked.stderr.includes('--yes') && (await activeRows()) === 0, 'bundle activate without --yes and without a terminal changes nothing and exits 1');
const activated = await cli(['bundle', 'activate', String(v1?.version), '--yes']);
check(activated.code === 0 && activated.stdout.includes(`Version ${v1?.version} is active`) && (await activeRows()) === 1, 'bundle activate --yes activates it');
check(!runs.some((r) => /\/object\/sign\/|token=/.test(r.stdout + r.stderr)), 'no command prints a signed link');

// ---------- files ----------
for (const sub of ['ls', 'tag', 'link', 'check']) {
  const h = await cli(['files', sub, '--help']);
  check(h.code === 0 && h.stdout.includes('buildtrack files'), `files ${sub} --help exits 0`);
}
const chosen = await cli(['files', 'ls', '--json']);
check(chosen.code === 0 && JSON.parse(chosen.stdout).chosen?.[0]?.name === 'Jobs', 'files ls with no arg lists the chosen Dropbox folders');
const byJob = await cli(['files', 'ls', '2243']);
check(byJob.code === 0 && byJob.stdout.includes('A101 Floor plan.pdf') && byJob.stdout.includes('Plans/'), 'files ls 2243 lists the 2243 Lincoln job folder');
const byPath = await cli(['files', 'ls', '/Jobs/2243 Lincoln Way/Plans', '--json']);
const planEntries = byPath.code === 0 ? (JSON.parse(byPath.stdout) as { entries?: { name: string; file?: string }[] }).entries ?? [] : [];
check(planEntries.some((e) => e.name === 'Permit set.pdf' && e.file === 'dropbox:id:permit'), 'files ls /Jobs/2243 Lincoln Way/Plans resolves the path and lists its files');
const outside = await cli(['files', 'ls', '/Private']);
check(outside.code === 1 && !outside.stdout.includes('payroll') && !outside.stderr.includes('payroll'), 'files ls refuses a path outside the chosen folders and leaks nothing');
const tagged = await cli(['files', 'tag', 'dropbox:id:permit', 'Plans', 'Permit', '--label', 'tag plans']);
check(tagged.code === 0 && tagged.stdout.includes('Permit set.pdf'), 'files tag tags a Dropbox file');
const afterTag = JSON.parse((await cli(['files', 'ls', '/Jobs/2243 Lincoln Way/Plans', '--json'])).stdout) as { entries?: { file?: string; tags?: string[] }[] };
const permit = afterTag.entries?.find((e) => e.file === 'dropbox:id:permit');
check(permit?.tags?.includes('Plans') && permit.tags.includes('Permit'), '…and files ls shows its tags');
const untagged = await cli(['files', 'tag', 'dropbox:id:permit', 'Permit', '--remove']);
check(untagged.code === 0 && untagged.stdout.includes('Removed'), 'files tag --remove takes a tag off');
const lincolnJob = (JSON.parse((await cli(['get', 'jobs', '--json'])).stdout) as { id: string; name: string }[]).find((j) => j.name.startsWith('2243 Lincoln'))!;
const linked = await cli(['files', 'link', 'dropbox:id:permit', `jobs/${lincolnJob.id}`]);
check(linked.code === 0 && linked.stdout.includes('Linked'), 'files link links a Dropbox file to a job');
const unlinked = await cli(['files', 'link', 'dropbox:id:permit', `jobs/${lincolnJob.id}`, '--remove']);
check(unlinked.code === 0 && unlinked.stdout.includes('Unlinked'), 'files link --remove unlinks it');
const checked = await cli(['files', 'check', '2243', '--json']);
const checkData = checked.code === 0 ? (JSON.parse(checked.stdout) as { job?: string; findings?: { kind: string; says: string }[] }) : {};
check(checkData.job?.startsWith('2243 Lincoln') && checkData.findings?.some((f) => f.kind === 'loose-file' && f.says.includes('A101 Floor plan.pdf')), 'files check 2243 reports the loose file finding');
check((await cli(['files', 'fly'])).code === 2 && (await cli(['files', 'link', 'dropbox:id:permit', 'not-a-record'])).code === 2, 'files with an unknown subcommand or bad record exits 2');

// ---------- projects ----------
const projHelp = await cli(['projects', '--help']);
check(projHelp.code === 0 && projHelp.stdout.includes('buildtrack projects'), 'projects --help explains the command');
const projList = await cli(['projects', 'ls', '--json']);
const allProjects = projList.code === 0 ? (JSON.parse(projList.stdout) as { id: string; name: string; jobId: string; status: string }[]) : [];
check(projList.code === 0 && allProjects.some((p) => p.name === 'Replace Siding and Windows') && allProjects.some((p) => p.name === 'Workers Comp Audit'), 'projects ls --json returns the sample projects');
const standaloneList = await cli(['projects', 'ls', '--standalone', '--json']);
const standaloneProjects = standaloneList.code === 0 ? (JSON.parse(standaloneList.stdout) as { id: string; jobId: string }[]) : [];
check(standaloneList.code === 0 && standaloneProjects.length >= 1 && standaloneProjects.every((p) => !p.jobId), 'projects ls --standalone returns only standalone projects');
const createdProj = await cli(['projects', 'create', 'Permit Closeout', '--job', lincolnJob.id, '--status', 'Active', '--owner', 'Dana Cole', '--target', '2026-12-22', '--json']);
const createdProjData = createdProj.code === 0 ? (JSON.parse(createdProj.stdout) as { id: string; name: string; jobId: string; status: string; targetDate: string }) : null;
check(
  createdProj.code === 0 && !!createdProjData?.id && createdProjData.name === 'Permit Closeout' && createdProjData.jobId === lincolnJob.id && createdProjData.status === 'Active' && createdProjData.targetDate === '2026-12-22',
  'projects create creates a job-linked project with status, owner and target date',
);
const firstPerson = (JSON.parse((await cli(['get', 'people', '--json'])).stdout) as { id: string; firstName: string; lastName: string }[])[0];
const linkedProjContact = await cli(['projects', 'link', createdProjData!.id, `${firstPerson.firstName} ${firstPerson.lastName}`, 'Customer', '--json']);
check(linkedProjContact.code === 0 && JSON.parse(linkedProjContact.stdout).role === 'Customer', 'projects link links a contact to the project by name');
const shownProj = await cli(['projects', 'show', 'Permit Closeout', '--json']);
const shownProjData = shownProj.code === 0 ? (JSON.parse(shownProj.stdout) as { project?: { id: string }; job?: { id: string }; links?: { partyId: string; role: string }[]; brief?: { record?: { id: string } } }) : null;
check(
  shownProj.code === 0 && shownProjData?.project?.id === createdProjData?.id && shownProjData?.job?.id === lincolnJob.id
  && shownProjData?.links?.some((l) => l.partyId === firstPerson.id && l.role === 'Customer')
  && shownProjData?.brief?.record?.id === createdProjData?.id,
  'projects show returns project_overview and brief for a project found by name',
);
const shownHuman = await cli(['projects', 'show', createdProjData!.id]);
check(shownHuman.code === 0 && shownHuman.stdout.includes('Permit Closeout') && shownHuman.stdout.includes(lincolnJob.name), 'projects show prints human-readable summary');
check((await cli(['projects', 'ls', '--job', lincolnJob.id, '--standalone'])).code === 2 && (await cli(['projects', 'fly'])).code === 2, 'projects refuses conflicting flags or an unknown subcommand (exit 2)');

// ---------- Confirmations ----------
const licence = async () => (await dev<HistoryRow[]>('/dev/history')).filter((r) => r.collection === '$meta' && r.record_id === 'companyLicense' && r.change_id !== 'seed');
const asks = ['call', 'set_company_details', '--json', '{"licenceNumber":"CSLB 1234"}'];
const refused = await cli(asks);
check(refused.code === 1 && refused.stdout.includes('Change the licence number to CSLB 1234?') && refused.stdout.includes('--yes'), 'a tool that asks first, with no terminal and no --yes, exits 1 with the sentence that needed a yes');
check((await licence()).length === 0, '…and changes nothing');
const yes = await cli([...asks, '--yes']);
const rows = await licence();
check(yes.code === 0 && rows.length === 1 && rows[0].context?.confirmed === 'flag', 'with --yes it runs, and history says confirmed: flag');

// ---------- Refreshing ----------
await dev('/dev/expire', 'POST'); // the server no longer accepts the token, though the file says it's good
const turnedAway = await cli(['whoami']);
check(turnedAway.code === 3 && turnedAway.stderr.includes('buildtrack login'), 'a token the server refuses exits 3 and says to log in again');

/** Makes the stored access token expired, on the server and in the file. */
const expire = async () => {
  await dev('/dev/expire', 'POST');
  writeFileSync(credsFile, JSON.stringify({ ...creds(), expiresAt: new Date(Date.now() - 1000).toISOString() }));
};
await expire();
const before = (await dev<{ refreshes: number }>('/dev/stats')).refreshes;
const oldAccess = creds()?.accessToken;
const both = await Promise.all([cli(['whoami', '--json']), cli(['call', 'company_overview'])]);
const refreshes = (await dev<{ refreshes: number }>('/dev/stats')).refreshes - before;
check(both.every((r) => r.code === 0), 'two commands started together with an expired token both succeed');
check(refreshes === 1 && creds()?.accessToken !== oldAccess && mode(credsFile) === '600', 'the token is refreshed once, and the new one is stored with mode 600');
check(!existsSync(`${credsFile}.lock`), 'the lock is released');

await expire();
writeFileSync(`${credsFile}.lock`, 'a command that died');
utimesSync(`${credsFile}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
check((await cli(['whoami'])).code === 0 && !existsSync(`${credsFile}.lock`), 'a lock older than 30 seconds is taken over');

const good = creds()!;
writeFileSync(credsFile, JSON.stringify({ ...good, refreshToken: 'revoked', expiresAt: new Date(0).toISOString() }));
const ended = await cli(['whoami']);
check(ended.code === 3 && ended.stderr.includes('buildtrack login'), 'a sign-in that can no longer be renewed exits 3 and says to log in again');
writeFileSync(credsFile, JSON.stringify(good));

// ---------- Logout ----------
const out = await cli(['logout']);
check(out.code === 0 && !existsSync(credsFile) && out.stderr.includes('Settings → Agents'), 'logout deletes the credentials and says where to disconnect');
check((await cli(['whoami'])).code === 3, 'after logout, commands exit 3');
check((await cli(['logout'])).code === 0, 'logout when signed out is fine');

// ---------- Tokens are never printed ----------
check(tokens.size >= 6, `saw ${tokens.size} tokens to look for`);
const leaks = runs.filter((r) => [...tokens].some((t) => r.stdout.includes(t) || r.stderr.includes(t)));
check(leaks.length === 0, `no command's output contains an access or refresh token (${runs.length} runs)`);

server.kill();
rmSync(home, { recursive: true, force: true });
console.log(failures ? `\n${failures} CLI check(s) failed` : '\nAll CLI checks passed');
process.exit(failures ? 1 : 0);

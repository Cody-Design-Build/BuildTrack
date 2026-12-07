// Generic wrapper for `npm run db:push` compatible with Supabase CLI 3.4+ (which requires
// `--remote=<project-ref>` when a checkout or git worktree has not run `supabase link`).
//
// Reads `.env.live.local` from the current directory or, when run inside a git worktree, from the
// main repository checkout. Never hardcodes any company project ref or secret in git.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function parseEnvFile(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function extractProjectRef(env) {
  const explicit = (env.SUPABASE_PROJECT_REF ?? '').trim();
  if (/^[a-z0-9]{10,40}$/i.test(explicit)) return explicit;
  const url = (env.VITE_SUPABASE_URL ?? env.SUPABASE_URL ?? '').trim();
  const match = url.match(/^https?:\/\/([a-z0-9-]+)\.supabase\.co(?:\/|$)/i);
  return match ? match[1] : '';
}

function findEnvFile(cwd) {
  const local = resolve(cwd, '.env.live.local');
  if (existsSync(local)) return local;
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (commonDir) {
      const mainRoot = dirname(resolve(cwd, commonDir));
      const mainEnv = resolve(mainRoot, '.env.live.local');
      if (existsSync(mainEnv)) return mainEnv;
    }
  } catch {
    // Not inside a git worktree; fall back to process.env only.
  }
  return null;
}

export function buildDbPushCommand(argv, env, cwd = process.cwd()) {
  const envFile = findEnvFile(cwd);
  const fileVars = envFile ? parseEnvFile(readFileSync(envFile, 'utf8')) : {};
  const mergedEnv = { ...fileVars, ...env };

  const forwarded = [];
  let dryRun = false;
  let hasRemoteFlag = false;
  for (const arg of argv) {
    if (arg === '--dry-run-wrapper') {
      dryRun = true;
      continue;
    }
    if (arg === '--remote' || arg.startsWith('--remote=')) {
      hasRemoteFlag = true;
    }
    forwarded.push(arg);
  }

  const ref = extractProjectRef(mergedEnv);
  const args = ['db', 'push'];
  if (!hasRemoteFlag) {
    args.push(ref ? `--remote=${ref}` : '--remote');
  }
  args.push(...forwarded);

  return { cmd: 'supabase', args, env: mergedEnv, envFile, ref, dryRun };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const plan = buildDbPushCommand(process.argv.slice(2), process.env);
  if (plan.dryRun) {
    console.log(JSON.stringify({ cmd: plan.cmd, args: plan.args, ref: plan.ref, envFile: plan.envFile }));
    process.exit(0);
  }
  const res = spawnSync(plan.cmd, plan.args, { stdio: 'inherit', env: plan.env });
  if (res.error) {
    console.error(`Failed to run ${plan.cmd}: ${res.error.message}`);
    process.exit(1);
  }
  process.exit(res.status ?? 1);
}

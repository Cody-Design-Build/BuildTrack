import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const suites = ['app', 'agent-tests', 'documents', 'connectors'];

export function plan(event, paths, verified = false) {
  if (event === 'push' && verified) return [];
  if (event !== 'pull_request' || !paths.length) return suites;
  const selected = new Set();
  for (const file of paths) {
    if (file.startsWith('docs/') || file === 'README.md' || file === 'CONTRIBUTING.md') continue;
    if (file.startsWith('connectors/')) {
      selected.add('connectors');
      continue;
    }
    if (!/^(src|agent|cli|api|supabase)\//.test(file)) return suites;
    selected.add('app');
    selected.add('agent-tests');
    if (file.startsWith('supabase/migrations/')) selected.add('connectors');
    // Server-only tools and Agent chat UI do not render documents. Keep the
    // full queue run and default to visual checks for shared or unknown paths.
    if (/^(cli|agent|supabase|src\/agent)\//.test(file)) continue;
    if (/^src\/components\/(NativeAgent|ActionReview|AgentReply|AgentActivity|AgentContext|AgentWorkflows|SessionRail)\.tsx$/.test(file)) continue;
    if (/^src\/plugins\/(?!documents\/)[^/]+\/tools\.ts$/.test(file)) continue;
    selected.add('documents');
  }
  return suites.filter(name => selected.has(name));
}

export function verifiedQueue(run, repo, sha) {
  return run.event === 'merge_group' && run.conclusion === 'success' &&
    run.path === '.github/workflows/check.yml' && run.head_repository?.full_name === repo &&
    run.head_sha === sha && run.head_branch?.startsWith('gh-readonly-queue/main/');
}

export function passed(selected, results) {
  return suites.every(name => results[name] === (selected.includes(name) ? 'success' : 'skipped'));
}

function select() {
  const { GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_REF: ref } = process.env;
  try {
    if (event === 'push' && ref === 'refs/heads/main') {
      const url = `repos/${repo}/actions/workflows/check.yml/runs?event=merge_group&status=success&head_sha=${sha}`;
      const { workflow_runs: runs } = JSON.parse(execFileSync('gh', ['api', url], { encoding: 'utf8', timeout: 15000 }));
      const run = runs.find(r => verifiedQueue(r, repo, sha));
      if (run) {
        console.log(`Reusing successful merge queue run ${run.id} for ${sha}`);
        return plan(event, [], true);
      }
    }
    if (event === 'pull_request') {
      // PR checkout is the synthetic merge. Include both sides of renames.
      const files = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' });
      return plan(event, files.split('\0').filter(Boolean));
    }
  } catch {
    console.warn('Could not verify the queue run or changed files. Running all suites.');
  }
  return suites;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'gate') {
    const needs = JSON.parse(process.env.RESULTS);
    const results = Object.fromEntries(suites.map(name => [name, needs[name]?.result]));
    console.log(results);
    if (needs.plan.result !== 'success' || !passed(JSON.parse(needs.plan.outputs.suites), results)) process.exitCode = 1;
  } else {
    const selected = select();
    console.log('Selected suites:', selected);
    appendFileSync(process.env.GITHUB_OUTPUT, `suites=${JSON.stringify(selected)}\n`);
  }
}

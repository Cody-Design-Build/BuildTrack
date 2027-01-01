import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, verifiedQueue, passed } from './ci-plan.mjs';

const all = ['app', 'agent-tests', 'documents', 'connectors'];
test('only PRs select by path, with conservative fallback', () => {
  for (const event of ['merge_group', 'workflow_dispatch', 'push']) {
    assert.deepEqual(plan(event, ['docs/example.md']), all);
  }
  assert.deepEqual(plan('pull_request', []), all);
  assert.deepEqual(plan('pull_request', ['.github/workflows/check.yml']), all);
  assert.deepEqual(plan('pull_request', ['docs/example.md']), []);
  assert.deepEqual(plan('pull_request', ['connectors/client.py']), ['connectors']);
  assert.deepEqual(plan('pull_request', ['cli/src/index.ts']), ['app', 'agent-tests']);
  assert.deepEqual(plan('pull_request', ['src/components/DocPage.tsx']), all.slice(0, 3));
  assert.deepEqual(plan('pull_request', ['src/index.css', 'connectors/client.py']), all);
});

test('reuse only a successful main queue run on the exact repository and SHA', () => {
  const run = { event: 'merge_group', path: '.github/workflows/check.yml', head_sha: 'abc',
    head_repository: { full_name: 'org/repo' }, head_branch: 'gh-readonly-queue/main/pr-1-base', conclusion: 'success' };
  const valid = r => verifiedQueue(r, 'org/repo', 'abc');
  assert.ok(valid(run));
  for (const field of Object.keys(run)) assert.ok(!valid({ ...run, [field]: 'other' }));
  assert.deepEqual(plan('push', [], true), []);
  assert.deepEqual(plan('merge_group', [], true), all);
});

test('unexpected skips, missing results and failures block build', () => {
  const results = { app: 'success', 'agent-tests': 'success', documents: 'skipped', connectors: 'skipped' };
  assert.ok(passed(all.slice(0, 2), results));
  assert.ok(!passed(all, results));
  for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
    assert.ok(!passed(all.slice(0, 2), { ...results, app: result }));
  }
});

test('unrelated PRs defer visual tests, but mixed changes and queue candidates keep coverage', () => {
  const chat = ['src/components/NativeAgent.tsx', 'src/components/ActionReview.tsx', 'agent/runtime.ts', 'src/plugins/jobs/tools.ts'];
  assert.deepEqual(plan('pull_request', chat), ['app', 'agent-tests']);
  assert.deepEqual(plan('pull_request', [...chat, 'src/styles.css']), all.slice(0, 3));
  assert.deepEqual(plan('pull_request', ['src/plugins/documents/tools.ts']), all.slice(0, 3));
  assert.deepEqual(plan('merge_group', chat), all);
});

test('database policy changes also exercise provider access and worker defaults', () => {
  assert.deepEqual(plan('pull_request', ['supabase/migrations/example.sql']),
    ['app', 'agent-tests', 'connectors']);
});

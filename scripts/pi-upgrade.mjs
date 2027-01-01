// Run from the repository root against the candidate merge's first parent.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { openRuntime } from '../agent/runtime.ts';
import manifest from '../agent/package.json' with { type: 'json' };

const packages = ['chord', 'pi-ai', 'pi-coding-agent', 'pi-durable'];
const version = manifest.dependencies['@earendil-works/pi-durable'];
assert.match(version, /^\d+\.\d+\.\d+$/);
for (const name of packages) assert.equal(manifest.dependencies['@earendil-works/' + name], version, name);

const base = process.argv[2] || 'origin/main';
const previous = JSON.parse(execFileSync('git', ['show', base + ':agent/package.json']));
const from = previous.dependencies['@earendil-works/pi-durable'];
if (from === version) {
  console.log('Pi version unchanged', version);
  process.exit(0);
}
console.log('Testing Pi storage upgrade', from, 'to', version);
const dir = await mkdtemp(join(tmpdir(), 'pi-upgrade-'));
const data = join(dir, 'sample');
try {
  const input = execFileSync('git', ['archive', base, 'agent'], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', dir], { input });
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: join(dir, 'agent') });
  const old = await import(pathToFileURL(join(dir, 'agent/runtime.ts')));
  const writer = await old.openRuntime(data, true);
  let active, stopped;
  try {
    active = await writer.send(null, 'Permit status');
    stopped = await writer.send(null, 'Siding estimate');
    await writer.stop(stopped);
    await delay(600);
    assert.ok((await writer.list()).find(s => s.id === active)?.running);
  } finally {
    await writer.close();
  }
  const reader = await openRuntime(data, true);
  try {
    const get = async id => (await reader.list()).find(s => s.id === id);
    for (let i = 0; i < 150 && (await get(active)).running; i++) await delay(100);
    const done = await get(active);
    assert.equal(done.running, false);
    assert.deepEqual(done.messages.map(m => m.role), ['user', 'assistant']);
    assert.match(done.messages[1].text, /Permit status/);
    assert.doesNotMatch(done.messages[1].text, /Siding estimate/);
    assert.equal((await get(stopped)).error, 'Stopped');
    assert.equal((await get(stopped)).running, false);
  } finally {
    await reader.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { parseSurface, readLibrary, revise, type Surface } from '../src/surface';

const id = crypto.randomUUID();
const page = { id: 'first', title: 'First', blocks: [] };
const value: Surface = { name: 'Personal', pages: [page] };
const parse = (input: unknown) => parseSurface(JSON.stringify(input));
assert.deepEqual(parse(value), value);
for (const pages of [[], [page, page], [{ ...page, id: '../jobs' }],
  [{ ...page, blocks: [{ kind: 'link', title: 'Bad', to: 'javascript:alert(1)' }] }],
  [{ ...page, blocks: [{ kind: 'card', title: 'Bad', source: 'payroll' }] }],
  [{ ...page, blocks: [{ kind: 'text', text: 'Hello', html: true }] }],
]) assert.throws(() => parse({ name: 'Invalid', pages }));
assert.throws(() => readLibrary('broken'));
let items = revise([], id, value);
const second = crypto.randomUUID();
items = revise(items, second, value);
for (let n = 1; n <= 12; n++) items = revise(items, id, { ...value, name: String(n) });
assert.equal(items[0].versions.length, 10);
assert.equal(items[1].versions.length, 1);
const restored = revise(readLibrary(JSON.stringify(items)), id, items[0].versions[1]);
assert.equal(restored[0].versions[0].name, '11');
assert.equal(restored[0].versions[1].name, '12');
console.log('PASS Surface definitions, storage and rollback');

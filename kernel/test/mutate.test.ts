import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMutant, findMutants, sample } from '../mutate.ts';

const ops = (src: string) => findMutants('f.ts', src).map((m) => `${m.from.trim()}→${m.to.trim()}`);

test('mutates operators, numbers, booleans and strings in code', () => {
  assert.deepEqual(ops("if (a === 1 && ok) x = 'hi';"), ['===→!==', '1→2', '&&→||', "'hi'→'hi_'"]);
  assert.deepEqual(ops('let v = true;'), ['true→false']);
});

test('leaves comments, templates, regexes, imports and arrows alone', () => {
  assert.deepEqual(ops('// a === 1\n/* b < 2 */'), []);
  assert.deepEqual(ops('const t = `a === ${b} < 1`;'), []); // ${b} has nothing to mutate
  assert.deepEqual(ops('const t = `x ${a + 1} y`;'), ['+→-', '1→2']);
  assert.deepEqual(ops("import fs from 'node:fs';\nconst r = /\\d{4}/;"), []);
  assert.deepEqual(ops('const f = (a) => a;\nconst g: Array<T> = [];'), []);
  assert.deepEqual(ops('const x = y1 + z2;'), ['+→-']);
});

test('applyMutant replaces exactly one spot', () => {
  const src = 'a < b; c < d;';
  const ms = findMutants('f.ts', src);
  assert.equal(applyMutant(src, ms[1]), 'a < b; c <= d;');
});

test('sample is deterministic and bounded', () => {
  const xs = Array.from({ length: 50 }, (_, i) => i);
  assert.deepEqual(sample(xs, 10, 7), sample(xs, 10, 7));
  assert.equal(sample(xs, 10, 7).length, 10);
  assert.notDeepEqual(sample(xs, 10, 7), sample(xs, 10, 8));
});

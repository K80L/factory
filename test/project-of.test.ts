import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { projectOf, localItemId, filterByProject } from '../src/project-of.ts';

test('contract literals exist', () => {
  assert.ok(existsSync(new URL('../src/project-of.ts', import.meta.url)));
  assert.ok(existsSync(new URL('../test/project-of.test.ts', import.meta.url)));
  assert.ok(existsSync(new URL('../src/', import.meta.url)));
});

test('projectOf', () => {
  assert.equal(projectOf('cookbook:007'), 'cookbook');
  assert.equal(projectOf('a:b:c'), 'a');
  assert.equal(projectOf('012'), 'factory');
  assert.equal(projectOf(''), 'factory');
  assert.equal(projectOf(':5'), 'factory');
  assert.equal(projectOf('x:'), 'x');
});

test('localItemId', () => {
  assert.equal(localItemId('cookbook:007'), '007');
  assert.equal(localItemId('a:b:c'), 'b:c');
  assert.equal(localItemId('012'), '012');
  assert.equal(localItemId(':5'), ':5');
  assert.equal(localItemId(''), '');
  assert.equal(localItemId('x:'), '');
});

test('filterByProject undefined keeps all, new array, order', () => {
  const rows = [{ item_id: 'b:1' }, { item_id: '002' }, { item_id: 'a:3' }, { item_id: 5 as any }];
  const out = filterByProject(rows);
  assert.notEqual(out, rows);
  assert.deepEqual(out, rows);
  assert.equal(out[3], rows[3]);
});

test('filterByProject by project, order, factory, case, non-string', () => {
  const rows = [
    { item_id: 'a:1', n: 1 },
    { item_id: '002', n: 2 },
    { item_id: 'b:1', n: 3 },
    { item_id: 'a:2', n: 4 },
    { item_id: ':5', n: 5 },
    { item_id: 'A:1', n: 6 },
    { item_id: null as any, n: 7 },
    { item_id: 9 as any, n: 8 },
  ];
  const copy = JSON.parse(JSON.stringify(rows));
  assert.deepEqual(filterByProject(rows, 'a').map((r) => r.n), [1, 4]);
  assert.deepEqual(filterByProject(rows, 'A').map((r) => r.n), [6]);
  assert.deepEqual(filterByProject(rows, 'factory').map((r) => r.n), [2, 5]);
  assert.deepEqual(filterByProject(rows, 'zzz'), []);
  assert.deepEqual(rows, copy);
  assert.equal(rows.length, 8);
  assert.equal(filterByProject(rows, 'a')[0], rows[0]);
});

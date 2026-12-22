import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer } from '../src/engine/main.ts';
import { repeatedTitles } from '../src/engine/repeats.ts';

const H = '# Items that repeated a stuck item';
const p = { name: 'cookbook', about: 'recipes', stack: 'node', setup: [], test: 'node --test', protected: [], writable: [], network: false, registries: [] };
const it = (id: string, title: string, status: string) => ({ id, title, status, source: 'factory' });
const count = (s: string) => s.split(H).length - 1;
const ask = (items: any) => answer({ op: 'proposer', project: p, charter: 'c', items, snapshotDb: '/x.db' });

test('heading appears once, names both ids, text equals repeatedTitles, ends the prompt', () => {
  const items = [it('001', 'Add recipe search endpoint', 'stuck'), it('002', 'Add recipe search endpoint v2', 'proposed')];
  const { prompt } = ask(items);
  assert.equal(count(prompt), 1);
  const block = repeatedTitles(items);
  assert.ok(block.includes('002 repeats 001'));
  assert.ok(prompt.endsWith(`\n\n${block}`));
  assert.ok(prompt.indexOf('# How to decide') < prompt.indexOf(H));
  assert.ok(!/\s$/.test(prompt));
});

test('block comes after the dropped-proposals block', () => {
  const items = [it('001', 'Add recipe search endpoint', 'parked'), it('002', 'Add recipe search endpoint again', 'proposed')];
  const { prompt } = answer({ op: 'proposer', project: p, charter: 'c', items, snapshotDb: '/x.db' }, { events: [] } as any);
  assert.equal(count(prompt), 1);
  assert.ok(prompt.endsWith(repeatedTitles(items)));
});

test('no repeat means heading absent', () => {
  const { prompt } = ask([it('001', 'Add recipe search endpoint', 'stuck'), it('002', 'Export shopping list as pdf', 'proposed')]);
  assert.equal(count(prompt), 0);
  assert.equal(count(ask([]).prompt), 0);
});

test('malformed items do not throw and the rest of the prompt is returned', () => {
  const items: any[] = [null, undefined, 5, 'x', { id: '003' }, { id: '004', title: 7, status: 'stuck' }, it('001', 'Add recipe search endpoint', 'stuck'), it('002', 'Add recipe search endpoint v2', 'proposed')];
  let prompt = '';
  assert.doesNotThrow(() => { prompt = ask(items).prompt; });
  assert.ok(prompt.includes('# How to decide'));
  assert.equal(count(prompt), 1);
  assert.doesNotThrow(() => ask(undefined));
  assert.doesNotThrow(() => ask('nope'));
  assert.ok(ask(undefined).prompt.includes('# How to decide'));
});

test('factory proposer (no project) still has its own single block', () => {
  const items = [it('001', 'Add recipe search endpoint', 'stuck'), it('002', 'Add recipe search endpoint v2', 'proposed')];
  const { prompt } = answer({ op: 'proposer', charter: 'c', items, snapshotDb: '/x.db' });
  assert.equal(count(prompt), 1);
  assert.ok(!prompt.includes('"cookbook"'));
});

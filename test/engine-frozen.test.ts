import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { frozenClaims } from '../src/engine/frozen.ts';
import { answer } from '../src/engine/main.ts';

const LINE = 'The prompt for another project (src/engine/project-prompts.ts) is unchanged byte for byte.';
const H = '# What finished items froze';

const bullets = (s: string) => s.split('\n').filter((l) => l.startsWith('- '));

test('one bullet, one heading', () => {
  const out = frozenClaims([{ id: '016', text: `x\n  ${LINE}  \ny` }, { id: '015', text: 'nothing' }]);
  assert.equal(out.split(H).length, 2);
  assert.deepEqual(bullets(out), [`- 016: ${LINE}`]);
  assert.ok(out.startsWith(`${H}\n`));
  assert.match(out.split('\n')[1], /hidden checks.*regression gate/);
  assert.ok(!out.endsWith('\n'));
});

test('non-claims and triggers', () => {
  assert.equal(frozenClaims([{ id: '1', text: 'It is unchanged.' }]), '');
  assert.equal(frozenClaims([{ id: '1', text: 'See src/a.ts for more' }]), '');
  assert.ok(frozenClaims([{ id: '1', text: 'must stay in docs/x' }]).startsWith(H));
  assert.ok(frozenClaims([{ id: '1', text: 'DO NOT EDIT a.json' }]).startsWith(H));
  assert.ok(frozenClaims([{ id: '1', text: 'exactly as today: b.md' }]).startsWith(H));
});

test('dedupe, limit, cut', () => {
  const t = 'a.ts is unchanged';
  const out = frozenClaims([{ id: 'a', text: t }, { id: 'b', text: `${t}\nb.ts is unchanged` }]);
  assert.deepEqual(bullets(out), ['- a: a.ts is unchanged', '- b: b.ts is unchanged']);
  const many = [{ id: 'a', text: 'a.ts unchanged\nb.ts unchanged\nc.ts unchanged' }, { id: 'b', text: 'd.ts unchanged' }];
  assert.equal(bullets(frozenClaims(many, 2)).length, 2);
  assert.equal(bullets(frozenClaims(many)).length, 4);
  assert.equal(frozenClaims(many, 0), '');
  const long = `a.ts unchanged ${'x'.repeat(400)}`;
  assert.equal(bullets(frozenClaims([{ id: 'a', text: long }]))[0], `- a: ${long.slice(0, 240)}…`);
  const exact = `a.ts unchanged ${'x'.repeat(225)}`;
  assert.equal(exact.length, 240);
  assert.ok(!frozenClaims([{ id: 'a', text: exact }]).includes('…'));
});

test('odd input', () => {
  assert.equal(frozenClaims([]), '');
  assert.equal(frozenClaims([{ id: 'a', text: 5 as any }, null as any]), '');
  assert.equal(frozenClaims(null as any), '');
});

const base = { op: 'proposer', charter: 'c', items: [{ id: '016', title: 't', status: 'done' }], snapshotDb: '/x', scorecard: 'CARD' };

test('answer: block before scorecard, none when empty', () => {
  const none = answer(base, { doneItems: [] }).prompt;
  const withIt = answer(base, { doneItems: [{ id: '016', text: LINE }] }).prompt;
  const cut = none.indexOf('\n\n# The v1 scorecard');
  assert.ok(withIt.startsWith(none.slice(0, cut)));
  assert.ok(withIt.indexOf(H) > cut - 1);
  assert.ok(withIt.indexOf(H) < withIt.indexOf('# The v1 scorecard'));
  assert.ok(!none.includes(H));
});

test('answer reads files from FACTORY_ROOT', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fz-'));
  mkdirSync(path.join(root, 'backlog'));
  writeFileSync(path.join(root, 'backlog', '016-x.md'), LINE);
  writeFileSync(path.join(root, 'backlog', '017-y.md'), LINE);
  const old = process.env.FACTORY_ROOT;
  try {
    delete process.env.FACTORY_ROOT;
    const before = answer(base).prompt;
    assert.ok(!before.includes(H));
    process.env.FACTORY_ROOT = root;
    const req = { ...base, items: [...base.items, { id: '017', status: 'open' }, { id: '099', status: 'done' }] };
    const p = answer(req).prompt;
    assert.equal(p.split(H).length, 2);
    assert.ok(p.includes(`- 016: ${LINE}`) && !p.includes('- 017:'));
    process.env.FACTORY_ROOT = path.join(root, 'nope');
    assert.equal(answer(base).prompt, before);
  } finally {
    if (old === undefined) delete process.env.FACTORY_ROOT; else process.env.FACTORY_ROOT = old;
  }
});

test('other ops unchanged', () => {
  const ctx = { doneItems: [{ id: '016', text: LINE }] };
  const proj = { name: 'p', about: '', stack: '', setup: '', test: '', protected: [], writable: [], network: false, registries: [] };
  for (const req of [
    { ...base, project: proj },
    { op: 'examiner', itemText: 'i', outPath: '/o', project: proj },
    { op: 'builder', item: { id: 'p:1', title: 't', body: 'b' }, attempt: 1, project: proj },
    { op: 'strengthen', itemText: 'i', currentChecks: 'c', survivors: [], subject: 's', outPath: '/o', score: 0.5, project: proj },
    { op: 'examiner', itemText: 'i', outPath: '/o' },
  ]) {
    assert.ok(!answer(req, ctx).prompt.includes(H));
  }
});

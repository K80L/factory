import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { contractSizeGuide } from '../src/engine/size-guide.ts';

const H = '# How big a contract can be';
const mk = (n: number) => `Goal\n\n## Contract\n${Array.from({ length: n }, (_, i) => `- b${i}`).join('\n')}\n`;
const it = (id: string, status: string, text: string) => ({ id, status, text });

test('empty cases', () => {
  assert.equal(contractSizeGuide([]), '');
  assert.equal(contractSizeGuide([it('1', 'done', mk(2))]), '');
  assert.equal(contractSizeGuide([it('1', 'stuck', mk(2))]), '');
  assert.equal(contractSizeGuide([it('1', 'done', 'no heading'), it('2', 'stuck', '## Contracts\n- a')]), '');
  assert.equal(contractSizeGuide(null as any), '');
  assert.equal(contractSizeGuide('x' as any), '');
  assert.equal(contractSizeGuide([null, 5, { status: 'done', text: 1 }, { status: 1, text: 'x' }, { status: 'done' }] as any), '');
  assert.equal(contractSizeGuide([it('1', 'done', mk(1)), it('2', 'merged', mk(3))]), '');
});

test('counting', () => {
  const text = 'x\n- before\n## Contract  \nprose\n- a\n  - b\n1. c\n12. d\n1.x\n-e\n## Other\n- no\n## Contract\n- no\n';
  const out = contractSizeGuide([it('1', 'done', text), it('2', 'parked', mk(1))]);
  assert.match(out, /- done: 1 items, median 4 contract bullets/);
  const end = contractSizeGuide([it('1', 'done', '## Contract\n- a'), it('2', 'parked', mk(1))]);
  assert.match(end, /median 1 contract bullets\n- stuck/);
});

test('medians and biggest', () => {
  const done = [1, 2, 4, 7].map((n, i) => it(`d${i}`, 'done', mk(n)));
  const odd = contractSizeGuide([...done.slice(0, 3), it('s', 'stuck', mk(1))]);
  assert.match(odd, /- done: 3 items, median 2 contract bullets/);
  const even = contractSizeGuide([...done, it('b', 'stuck', mk(5)), it('a', 'parked', mk(5)), it('c', 'stuck', mk(2))]);
  assert.match(even, /- done: 4 items, median 3 contract bullets/);
  assert.match(even, /- stuck or parked: 3 items, median 5 contract bullets/);
  assert.match(even, /\n- biggest stuck or parked: a \(5 bullets\)\n/);
  assert.ok(even.startsWith(`${H}\n`));
  assert.match(even, /median \+ 5.*at most 8 bullets/);
  assert.ok(!even.includes('\u2014'));
  assert.match(contractSizeGuide([it('d', 'done', mk(12)), it('s', 'stuck', mk(1))]), /at most 17 bullets/);
  assert.match(contractSizeGuide([it('d', 'done', mk(2)), it('d2', 'done', mk(3)), it('s', 'stuck', mk(1))]), /median 2 contract/);
});

function run(items: any[], texts: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'sg-'));
  mkdirSync(path.join(root, 'backlog'));
  for (const [id, t] of Object.entries(texts)) writeFileSync(path.join(root, 'backlog', `${id}-x.md`), t);
  const req = { op: 'proposer', charter: 'c', items, snapshotDb: '/x', scorecard: 'CARD' };
  const r = spawnSync('node', ['src/engine/main.ts'], { input: JSON.stringify(req), env: { ...process.env, FACTORY_ROOT: root }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).prompt as string;
}

test('proposer request through main.ts', () => {
  const items = [{ id: '001', title: 't', status: 'done' }, { id: '002', title: 't', status: 'stuck' }];
  const texts = { '001': `${mk(2)}\nThe file src/a.ts is unchanged byte for byte.\n`, '002': mk(9) };
  const p = run(items, texts);
  assert.equal(p.split(H).length, 2);
  assert.ok(p.indexOf('# What finished items froze') < p.indexOf(H));
  assert.ok(p.indexOf(H) < p.indexOf('# The v1 scorecard'));
  assert.match(p, /biggest stuck or parked: 002 \(9 bullets\)/);
  assert.ok(!run(items.slice(0, 1), texts).includes(H));
  assert.ok(!run(items, { '001': mk(2) }).includes(H));
});

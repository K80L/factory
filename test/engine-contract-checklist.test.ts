import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { contractChecklist, CHECKLIST_SENTENCE } from '../src/engine/contract-checklist.ts';

const H = '# Contract checklist';

test('bullets and numbered entries in order', () => {
  const body = '## Contract\n- one\n* two\n3. three\n';
  assert.equal(contractChecklist(body), `${H}\n1. one\n2. two\n3. three`);
});

test('nested items and continuation lines', () => {
  const body = '## Contract\n- a\n  more   text\n  - nested\n    deeper\nnot indented\n- b\n';
  assert.equal(contractChecklist(body), `${H}\n1. a more text\n2. nested deeper\n3. b`);
});

test('code fences skipped', () => {
  const body = '## Contract\n- a\n```\n- no\nstill no\n```\n- b\n';
  assert.equal(contractChecklist(body), `${H}\n1. a\n2. b`);
});

test('section ends at same-level heading, sub-headings continue', () => {
  const body = '# Goal\n- x\n## Contract\n- a\n### Sub\n- b\n## Why\n- c\n';
  assert.equal(contractChecklist(body), `${H}\n1. a\n2. b`);
  assert.equal(contractChecklist('### contract\n- a\n# Top\n- z'), `${H}\n1. a`);
});

test('empty cases', () => {
  assert.equal(contractChecklist('## Goal\n- a'), '');
  assert.equal(contractChecklist('## Contract\nplain text\n## Why\n- a'), '');
  assert.equal(contractChecklist('## Contract'), '');
});

test('25 entries, long entry, em dash, total cap', () => {
  const body = '## Contract\n' + Array.from({ length: 25 }, (_, i) => `- e${i + 1}`).join('\n');
  const lines = contractChecklist(body).split('\n');
  assert.equal(lines.length, 22);
  assert.equal(lines[20], '20. e20');
  assert.equal(lines[21], '- ... and 5 more');
  const long = contractChecklist(`## Contract\n- ${'x'.repeat(400)}`).split('\n')[1];
  assert.equal(long, `1. ${'x'.repeat(300)}`);
  assert.equal(contractChecklist('## Contract\n- a \u2014 b'), `${H}\n1. a - b`);
  const big = contractChecklist('## Contract\n' + Array.from({ length: 20 }, () => `- ${'y'.repeat(300)}`).join('\n'));
  assert.equal(big.length, 3000);
});

function run(req: unknown): string {
  const r = spawnSync('node', ['src/engine/main.ts'], { input: JSON.stringify(req), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).prompt;
}
const project = { name: 'demo', about: 'a', stack: 's', setup: 'x', test: 't', protected: ['p'], writable: null, network: false, registries: [] };
const withC = { id: '900', title: 'T', body: '## Contract\n- first thing\n- second thing\n' };
const without = { id: '901', title: 'T', body: 'Just do it, no heading.' };

for (const [label, extra] of [['factory', {}], ['project', { project }]] as const) {
  test(`prompt via main.ts (${label})`, () => {
    const p = run({ op: 'builder', attempt: 1, item: withC, ...extra });
    const list = `${H}\n1. first thing\n2. second thing\n\n${CHECKLIST_SENTENCE}\n`;
    assert.equal(p.split(H).length, 2);
    assert.ok(p.includes(list));
    assert.ok(p.indexOf(withC.body) < p.indexOf(H) && p.indexOf(H) < p.indexOf('\n# Rules\n'));
    assert.ok(p.includes('900'));
    const q = run({ op: 'builder', attempt: 1, item: without, ...extra });
    assert.ok(!q.includes(H) && !q.includes(CHECKLIST_SENTENCE));
    assert.ok(q.length > 200 && q.includes('901'));
  });
}

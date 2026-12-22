import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { projectProposerPrompt, projectExaminerPrompt, projectStrengthenPrompt, projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const p: any = { name: 'cook', about: 'a', stack: 'node', setup: 'npm i', test: 'npm test', protected: ['x'], writable: ['server'], network: false, registries: [] };
const gens: Record<string, () => string> = {
  proposer: () => projectProposerPrompt(p, 'charter', [{ id: '1', status: 'merged', source: 'human', title: 't' } as any], '/db'),
  examiner: () => projectExaminerPrompt(p, 'item', '/out/c.test.ts'),
  strengthen: () => projectStrengthenPrompt(p, 'item', 'checks', ['bug1'], '/subj', '/out/c.test.ts', 0.5),
};
const CMD = 'node /x/f/src/repo-map.ts .';
function withEnv<T>(v: string | undefined, f: () => T): T {
  const old = process.env.FACTORY_ROOT;
  if (v === undefined) delete process.env.FACTORY_ROOT;
  else process.env.FACTORY_ROOT = v;
  try {
    return f();
  } finally {
    if (old === undefined) delete process.env.FACTORY_ROOT;
    else process.env.FACTORY_ROOT = old;
  }
}
const count = (s: string, n: string) => s.split(n).length - 1;

for (const [name, g] of Object.entries(gens)) {
  test(`${name}: command exactly once when set`, () => {
    const out = withEnv('/x/f', g);
    assert.equal(count(out, CMD), 1);
    assert.match(out, /carry on without it if the command fails/);
  });
  test(`${name}: unset is deterministic, no repo-map; empty same`, () => {
    const a = withEnv(undefined, g);
    const b = withEnv(undefined, g);
    assert.equal(a, b);
    assert.ok(!a.includes('repo-map'));
    assert.equal(withEnv('', g), a);
  });
  test(`${name}: insertion only`, () => {
    const un = withEnv(undefined, g);
    const set = withEnv('/x/f', g);
    const extra = set.split('\n').filter((l) => l.includes('repo-map'));
    assert.equal(extra.length, 1);
    assert.equal(set.length, un.length + extra[0].length + 1);
    const ul = un.split('\n');
    let i = 0;
    for (const l of set.split('\n')) if (i < ul.length && l === ul[i]) i++;
    assert.equal(i, ul.length);
  });
}

test('outPath kept; strengthen says cwd', () => {
  for (const k of ['examiner', 'strengthen']) assert.ok(withEnv('/x/f', gens[k]).includes('/out/c.test.ts'));
  assert.match(withEnv('/x/f', gens.strengthen), /cwd/);
});

test('builder differs only by the 023 bullet', () => {
  const b = () => projectBuilderPrompt(p, { id: 'cook:1', title: 't', body: 'b' });
  const un = withEnv(undefined, b);
  const set = withEnv('/x/f', b);
  const unLines = un.split('\n');
  assert.equal(set.split('\n').filter((l) => !unLines.includes(l)).length, 1);
});

test('main.ts child process', () => {
  const run = (req: object) => {
    const r = spawnSync('node', ['src/engine/main.ts'], { input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, FACTORY_ROOT: '/x/f' } });
    return JSON.parse(r.stdout).prompt as string;
  };
  const proj = { name: 'cook', about: 'a', stack: 'node', setup: '', test: 'npm test', protected: [], writable: null, network: false, registries: [] };
  const base = { charter: 'c', items: [], snapshotDb: '/db' };
  assert.equal(count(run({ op: 'proposer', ...base, project: proj }), CMD), 1);
  assert.ok(!run({ op: 'proposer', ...base }).includes('repo-map'));
});

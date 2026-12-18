import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { answer } from '../src/engine/main.ts';

const MAIN = path.join(import.meta.dirname, '..', 'src', 'engine', 'main.ts');
const item = { id: '042', title: 'Thing', body: '## Contract\n`node src/thing.ts` prints ok.' };

test('builder prompt names the item and includes the previous failure on a retry', () => {
  const first = answer({ op: 'builder', item, attempt: 1 }).prompt;
  assert.match(first, /Backlog item 042: Thing/);
  assert.doesNotMatch(first, /previous attempt/);
  const retry = answer({ op: 'builder', item, attempt: 2, previousFailure: 'gate "tests" failed' }).prompt;
  assert.match(retry, /previous attempt was rejected[\s\S]*gate "tests" failed/);
});

test('examiner and strengthen prompts name the output file', () => {
  assert.match(answer({ op: 'examiner', itemText: 'x', outPath: '.exam/042-x.test.ts' }).prompt, /\.exam\/042-x\.test\.ts/);
  const s = answer({ op: 'strengthen', itemText: 'x', currentChecks: 'c', survivors: ['a → b'], subject: '/s', outPath: '.exam/o.test.ts', score: 0.4 }).prompt;
  assert.match(s, /40%/);
  assert.match(s, /a → b/);
});

test('proposer prompt lists the backlog', () => {
  const p = answer({ op: 'proposer', charter: 'C', items: [{ id: '001', title: 'First', status: 'done', source: 'human' }], snapshotDb: '/x.db' }).prompt;
  assert.match(p, /001 \[done\] \(human\) First/);
});

test('CLI: JSON in, JSON out; bad op exits 1', () => {
  const ok = spawnSync(process.execPath, [MAIN], { input: JSON.stringify({ op: 'builder', item }), encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(JSON.parse(ok.stdout).prompt, /042/);
  const bad = spawnSync(process.execPath, [MAIN], { input: '{"op":"nope"}', encoding: 'utf8' });
  assert.equal(bad.status, 1);
});

test('engine answers requests for other projects with project-specific prompts', async () => {
  const { answer } = await import('../src/engine/main.ts');
  const project = {
    name: 'todo-cli', about: 'A todo list on the command line.', stack: 'Python 3.12, pytest', setup: 'python3 -m venv .venv && .venv/bin/pip install -e .',
    test: '.venv/bin/pytest', protected: ['.git/', '.github/'], writable: null, network: true, registries: ['pypi.org'],
  };
  const item = { id: '004', title: 'Due dates', body: '## Contract\n`todo add x --due 2027-01-01` stores the date.' };
  const b = answer({ op: 'builder', item, attempt: 1, project }).prompt;
  assert.match(b, /todo-cli/);
  assert.match(b, /004/);
  assert.match(b, /\.venv\/bin\/pytest/);
  assert.doesNotMatch(b, /Change files only under src\//, 'no factory-only rules');
  const e = answer({ op: 'examiner', itemText: '# 004', outPath: '.exam/004-due.test.ts', project }).prompt;
  assert.match(e, /\.exam\/004-due\.test\.ts/);
  assert.match(e, /FACTORY_SUBJECT/);
  const pr = answer({ op: 'proposer', charter: 'Be the best todo app.', items: [], snapshotDb: '/tmp/s.db', project }).prompt;
  assert.match(pr, /Be the best todo app/);
  assert.match(pr, /planner for "todo-cli"/);
});

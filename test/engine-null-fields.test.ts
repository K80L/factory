import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { failureDigest } from '../src/engine/failure-digest.ts';
import { regressionDigest } from '../src/engine/regression-digest.ts';
import { withoutNullFields } from '../src/engine/null-fields.ts';

const root = path.resolve(import.meta.dirname, '..');
const db = path.join(mkdtempSync(path.join(tmpdir(), 'nullf-')), 'f.db');

function run(req: unknown): string {
  const r = spawnSync('node', ['src/engine/main.ts'], { cwd: root, input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, FACTORY_ROOT: root, FACTORY_DB: db } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).prompt;
}

const item = { id: '900', title: 'T', body: 'B', source: 'human' };
const project = { name: 'other', about: 'a', stack: 's', setup: '', test: 'npm test', protected: [], writable: ['src'], network: false, registries: [] };

test('builder previousFailure null equals omitted', () => {
  const a = run({ op: 'builder', item, attempt: 2, previousFailure: null });
  assert.equal(a, run({ op: 'builder', item, attempt: 2 }));
  assert.ok(a.length > 200);
});

test('project builder previousFailure null', () => {
  const a = run({ op: 'builder', item, attempt: 2, previousFailure: null, project });
  assert.equal(a, run({ op: 'builder', item, attempt: 2, project }));
  assert.ok(!a.includes('Failing tests (digest)'));
  assert.ok(!a.includes('Regression failure (digest)'));
});

test('empty previousFailure and non-null string', () => {
  assert.equal(run({ op: 'builder', item, attempt: 2, previousFailure: '' }), run({ op: 'builder', item, attempt: 2 }));
  const f = run({ op: 'builder', item, attempt: 2, previousFailure: 'not ok 1 - boom' });
  assert.ok(f.includes('boom'));
  assert.notEqual(f, run({ op: 'builder', item, attempt: 2 }));
});

test('examiner and strengthen null fields', () => {
  const ex = { op: 'examiner', itemText: '# Item\nx', outPath: '/tmp/out.ts' };
  assert.equal(run({ ...ex, feedback: null }), run(ex));
  assert.ok(run({ ...ex, feedback: 'bad' }).includes('bad'));
  const st = { op: 'strengthen', itemText: '# Item\nx', currentChecks: 'c', survivors: ['s'], subject: 'subj', outPath: '/tmp/o.ts', score: 0.5 };
  for (const k of ['currentChecks', 'subject', 'score']) {
    assert.equal(run({ ...st, [k]: null }), run({ ...st, [k]: undefined }), k);
  }
  assert.equal(run({ ...ex, project, feedback: null }), run({ ...ex, project }));
});

test('proposer project and snapshotDb null', () => {
  const pr = { op: 'proposer', charter: 'c', items: [{ id: '001', title: 't', status: 'done' }], snapshotDb: db };
  assert.equal(run({ ...pr, project: null }), run(pr));
  const { snapshotDb, ...noSnap } = pr;
  assert.equal(run({ ...noSnap, snapshotDb: null }), run(noSnap));
});

test('digest helpers accept null', () => {
  for (const v of [null, undefined, '']) {
    assert.equal(failureDigest(v as any), '');
    assert.equal(regressionDigest(v as any), '');
  }
  assert.notEqual(failureDigest('not ok 1 - x'), '');
});

test('withoutNullFields', () => {
  assert.deepEqual(withoutNullFields({ a: null, b: 0, c: '' }), { b: 0, c: '' });
  assert.equal(withoutNullFields(null), null);
  assert.deepEqual(withoutNullFields([null]), [null]);
  assert.equal(withoutNullFields('x'), 'x');
});

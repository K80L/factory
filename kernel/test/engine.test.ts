import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../db.ts';
import { failureKind, maybeRollback } from '../engine.ts';

// A database where each job's builder prompt came from a given engine version (null: built-in prompts).
function fixture(jobs: [item: string, status: string, failure: string | null, version: string | null][]): FactoryDb {
  const db = new FactoryDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-')), 'f.db'));
  for (const [item, status, failure, version] of jobs) {
    const id = db.createJob(item, 1);
    db.event('engine', version ? { op: 'builder', source: 'engine', version, commit: 'c' + version } : { op: 'builder', source: 'fallback' }, id);
    db.updateJob(id, { status: status as any, failure });
  }
  return db;
}
const REG = 'gate "regression" failed:\nx';
const OWN = 'gate "holdout" failed:\nx';

test('failure kind: the gate, or the first words; rollback relabeling is ignored', () => {
  assert.equal(failureKind(REG), 'regression');
  assert.equal(failureKind(`engine rolled back (this failure doesn't count): ${OWN}`), 'holdout');
  assert.equal(failureKind('the builder finished without changing any files'), 'the builder finished without changing an');
  assert.equal(failureKind(null), '');
});

test('rollback: three new failures across items with one new engine version pin the built-in prompts', async () => {
  const db = fixture([['001', 'failed', OWN, 'v2'], ['002', 'failed', OWN, 'v2'], ['003', 'failed', REG, 'v2']]);
  const r = await maybeRollback(db);
  assert.match(r ?? '', /^3 different items failed in new ways with engine v2/);
  assert.equal(db.getState('engine_pinned'), 'fallback');
  assert.deepEqual(db.jobs().map((j) => j.status), ['aborted', 'aborted', 'aborted']);
});

test('rollback: an item failing the same way again is one piece of evidence, not several', async () => {
  // A new item stuck after three identical failures, then one failure elsewhere: no rollback.
  const db = fixture([['001', 'failed', OWN, 'v2'], ['001', 'failed', OWN, 'v2'], ['001', 'failed', OWN, 'v2'], ['002', 'failed', OWN, 'v2']]);
  assert.equal(await maybeRollback(db), null);
  assert.equal(db.jobs().filter((j) => j.status === 'aborted').length, 0);
});

test('rollback: conflicts with newer work on main are never evidence', async () => {
  const db = fixture([
    ['001', 'failed', 'could not rebase onto main (conflict with newer work)', 'v2'],
    ['002', 'failed', 'after rebasing onto main, gate "regression" failed:\nx', 'v2'],
    ['003', 'failed', OWN, 'v2'],
  ]);
  assert.equal(await maybeRollback(db), null);
  assert.equal(failureKind('after rebasing onto main, gate "regression" failed:\nx'), 'reverify:regression');
});

test('rollback: no rollback when an item already failed the same way before this engine version', async () => {
  const db = fixture([
    ['002', 'failed', REG, 'v1'], // 002 already failed the regression gate with the older engine
    ['001', 'failed', OWN, 'v2'],
    ['002', 'failed', REG, 'v2'],
    ['001', 'failed', OWN, 'v2'],
  ]);
  assert.equal(await maybeRollback(db), null);
  assert.equal(db.getState('engine_pinned'), undefined);
  assert.equal(db.jobs().filter((j) => j.status === 'aborted').length, 0, 'failures keep counting');
});

test('rollback: an earlier failure at a different step is not a repeat', async () => {
  const db = fixture([
    ['002', 'failed', OWN, 'v1'], // own checks then, regression now: a new way of failing
    ['001', 'failed', OWN, 'v2'],
    ['002', 'failed', REG, 'v2'],
    ['003', 'failed', OWN, 'v2'],
  ]);
  assert.match((await maybeRollback(db)) ?? '', /engine v2/);
});

test("rollback reads each job's own engine version, not the latest one", async () => {
  // Three new failures on three items, but each with a different engine: no single version to blame.
  const db = fixture([['001', 'failed', OWN, 'v1'], ['002', 'failed', OWN, 'v2'], ['003', 'failed', OWN, 'v3']]);
  assert.equal(await maybeRollback(db), null);
  assert.deepEqual(db.recentEvents(20, 1, 'engine').map((e) => JSON.parse(e.data).version), ['v1'], 'a job id and a kind together filter by both');
});

test('rollback: a repeated failure does not count, but does not block the new ones either', async () => {
  const db = fixture([
    ['002', 'failed', REG, 'v1'],
    ['001', 'failed', OWN, 'v2'],
    ['003', 'failed', OWN, 'v2'],
    ['002', 'failed', REG, 'v2'], // a repeat: not evidence
    ['004', 'failed', OWN, 'v2'],
  ]);
  assert.match((await maybeRollback(db)) ?? '', /engine v2/);
  assert.deepEqual(db.jobs().map((j) => j.status), ['failed', 'aborted', 'aborted', 'failed', 'aborted'], 'only the evidence is relabeled');
});

test('rollback: failures before the last merge are not evidence', async () => {
  const db = fixture([['001', 'failed', OWN, 'v2'], ['002', 'failed', OWN, 'v2'], ['003', 'merged', null, 'v2'], ['004', 'failed', OWN, 'v2']]);
  assert.equal(await maybeRollback(db), null);
});

test('rollback: one item failing in three different ways is not enough (3 different items needed)', async () => {
  const db = fixture([['001', 'failed', OWN, 'v2'], ['001', 'failed', REG, 'v2'], ['001', 'failed', 'gate "tests" failed', 'v2']]);
  assert.equal(await maybeRollback(db), null);
});

test('rollback: each kind of conflict with newer work is excluded on its own', async () => {
  for (const conflict of ['could not rebase onto main (conflict with newer work)', 'after rebasing onto main, gate "tests" failed:\nx']) {
    const db = fixture([['001', 'failed', conflict, 'v2'], ['002', 'failed', OWN, 'v2'], ['003', 'failed', OWN, 'v2']]);
    assert.equal(await maybeRollback(db), null, conflict);
  }
});

test('rollback: failures an earlier rollback excused, or from before a retry, are not the item\'s history', async () => {
  // v2 was rolled back for these three failures; then v3 came with the same defect.
  const db = fixture([['001', 'failed', OWN, 'v2'], ['002', 'failed', OWN, 'v2'], ['003', 'failed', OWN, 'v2']]);
  assert.match((await maybeRollback(db)) ?? '', /engine v2/);
  for (const id of ['001', '002', '003']) {
    const j = db.createJob(id, 1);
    db.event('engine', { op: 'builder', source: 'engine', version: 'v3', commit: 'cv3' }, j);
    db.updateJob(j, { status: 'failed', failure: OWN });
  }
  assert.match((await maybeRollback(db)) ?? '', /engine v3/, 'the v2 failures were the engine, not the items');
  // After a retry, earlier failures of the item don't count as its history either.
  const r = fixture([['001', 'failed', OWN, 'v1']]);
  r.setState('retry_after:001', '1');
  for (const id of ['001', '002', '003']) {
    const j = r.createJob(id, 1);
    r.event('engine', { op: 'builder', source: 'engine', version: 'v2', commit: 'c' }, j);
    r.updateJob(j, { status: 'failed', failure: OWN });
  }
  assert.match((await maybeRollback(r)) ?? '', /engine v2/);
});

test('rollback: one item failing two new ways plus one other item is not enough (3 different items needed)', async () => {
  // What happened on 2026-12-22: 029 failed an older item's check, then its own; one other item failed.
  const db = fixture([['029', 'failed', REG, 'v2'], ['029', 'failed', OWN, 'v2'], ['051', 'failed', OWN, 'v2']]);
  assert.equal(await maybeRollback(db), null);
  assert.equal(db.jobs().filter((j) => j.status === 'aborted').length, 0);
});

test('rollback: when it fires, every new-kind failure with that engine is excused, not one per item', async () => {
  const db = fixture([['001', 'failed', REG, 'v2'], ['001', 'failed', OWN, 'v2'], ['002', 'failed', OWN, 'v2'], ['003', 'failed', OWN, 'v2']]);
  assert.match((await maybeRollback(db)) ?? '', /engine v2/);
  assert.deepEqual(db.jobs().map((j) => j.status), ['aborted', 'aborted', 'aborted', 'aborted']);
  // So a later engine with the same defect can be rolled back too.
  for (const [id, f] of [['001', REG], ['002', OWN], ['003', OWN]] as const) {
    const j = db.createJob(id, 1);
    db.event('engine', { op: 'builder', source: 'engine', version: 'v3', commit: 'cv3' }, j);
    db.updateJob(j, { status: 'failed', failure: f });
  }
  assert.match((await maybeRollback(db)) ?? '', /engine v3/);
});

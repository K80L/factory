import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../db.ts';
import { itemStatus, type BacklogItem } from '../backlog.ts';
import { testResults } from '../gates.ts';
import { scorecard } from '../scorecard.ts';
import { config } from '../config.ts';

const freshDb = () => new FactoryDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'm-')), 'f.db'));
const item = (id: string): BacklogItem => ({ id, title: id, priority: 100, slug: id, file: `${id}.md`, body: '', source: 'factory', examinerChecks: true, holdout: [`/h/${id}.test.ts`] });
const job = (db: FactoryDb, id: string, status: string, failure: string | null = null) => {
  const j = db.createJob(id, 1);
  db.updateJob(j, { status: status as any, failure, ended_at: Date.now() });
  return j;
};

test('build cap: rollback-excused failures count toward it; a retry resets it', () => {
  const db = freshDb();
  const RB = "engine rolled back (this failure doesn't count): gate \"holdout\" failed";
  job(db, '001', 'failed', 'gate "holdout" failed');
  for (let i = 0; i < config.maxBuilds - 2; i++) job(db, '001', 'aborted', RB);
  assert.equal(itemStatus(db, item('001'), config.maxAttempts), 'pending', `${config.maxBuilds - 1} builds: not yet`);
  const last = job(db, '001', 'aborted', RB);
  assert.equal(itemStatus(db, item('001'), config.maxAttempts), 'stuck', `${config.maxBuilds} builds: stuck`);
  // Interruptions and parking aren't builds that failed.
  job(db, '002', 'aborted', 'factory stopped mid-job');
  job(db, '002', 'aborted', 'recovered after restart');
  assert.equal(itemStatus(db, item('002'), config.maxAttempts), 'pending');
  db.setState('retry_after:001', String(last));
  assert.equal(itemStatus(db, item('001'), config.maxAttempts), 'pending', 'retry gives fresh builds');
});

test('TAP from real Node: leaf tests by outcome; only names that skip exactly one test are recorded', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tap-'));
  const f = path.join(dir, 'a.test.ts');
  fs.writeFileSync(f, `import { test, describe } from 'node:test';
test('plain', () => {});
test('hash ## kept', () => {});
test('nl\\nname', () => {});
test('back\\\\slash', () => {});
describe('cli', () => { test('works', () => { throw new Error('new'); }); });
test('cli works', () => {});
test('twice', () => {});
test('twice', () => {});
test('parent own fail', async (t) => { await t.test('child ok', () => {}); throw new Error('own'); });
test('parent only child fails', async (t) => { await t.test('bad child', () => { throw new Error('x'); }); });
test('skipped', { skip: true }, () => {});
`);
  // Inside a test run, NODE_TEST_CONTEXT would make the child report to its parent instead of printing TAP.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const tap = spawnSync(process.execPath, ['--test', '--test-reporter=tap', f], { encoding: 'utf8', env }).stdout;
  const r = testResults(tap);
  // 'cli works' would also skip the 'works' test inside describe('cli'); names with a
  // backslash can't be decoded; duplicates would skip both.
  assert.deepEqual(r.passed.sort(), ['child ok', 'hash ## kept', 'plain']);
  assert.deepEqual(r.failed.sort(), ['bad child', 'parent own fail', 'works']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scorecard: first try is each item\'s first finished build; stuck-or-parked counts rescued items; retries per merge', async () => {
  const db = freshDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
  fs.mkdirSync(path.join(dir, 'backlog')); fs.mkdirSync(path.join(dir, 'holdout'));
  for (const id of ['001', '002', '003']) {
    fs.writeFileSync(path.join(dir, 'backlog', `${id}-x.md`), `---\nid: ${id}\ntitle: T${id}\nsource: factory\n---\nbody\n`);
    fs.writeFileSync(path.join(dir, 'holdout', `${id}-x.test.ts`), '');
  }
  // 001: merged on its first build. 002: a rollback-excused build, then merged (not a first try),
  // after a retry. 003: an interruption, then failed (its first finished build failed).
  job(db, '001', 'merged');
  job(db, '002', 'aborted', "engine rolled back (this failure doesn't count): gate \"tests\" failed");
  job(db, '002', 'merged');
  job(db, '003', 'aborted', 'factory stopped mid-job');
  job(db, '003', 'failed', 'gate "holdout" failed');
  db.event('item_retried', { item: '002', was: 'stuck', after: 2 });
  const self = { name: 'factory', self: true, backlogDir: path.join(dir, 'backlog'), holdoutDir: path.join(dir, 'holdout'), root: dir, main: 'main', protectedPaths: [] } as any;
  const s = await scorecard(db, [self]);
  const c = (id: string) => s.criteria.find((x) => x.id === id)!;
  assert.match(c('first_try').value, /^1 of 3 /);
  assert.match(c('stuck_parked').value, /^1 of 2 /, '002 was rescued, so it counts even though it merged; 003 is still pending');
  assert.match(c('rescues').value, /^0\.50 \(1 retries, 2 merged\)/);
});

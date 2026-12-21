import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { JobStatus } from '../kernel/db.ts';
import { classifyFailure, projectOf, summarize, parseArgs } from '../src/failures.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'failures.ts');

type Fixture = [item: string, status: JobStatus, started: string, failure: string | null];

function fixture(t: TestContext, jobs: Fixture[]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'failures-')), 'factory.db');
  const db = new FactoryDb(file);
  for (const [item, status, started, failure] of jobs) {
    const start = Date.parse(started);
    const clock = t.mock.method(Date, 'now', () => start);
    const id = db.createJob(item, 1);
    clock.mock.restore();
    db.updateJob(id, { status, failure });
  }
  db.close();
  return file;
}

function run(...args: string[]) {
  const env = { ...process.env, TZ: 'America/New_York' };
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8', env });
}

test('classifyFailure follows each rule', () => {
  const cases: [string, string | null, string][] = [
    ['limited', null, 'usage-limit'],
    ['limited', 'gate "tests" failed', 'usage-limit'],
    ['aborted', 'billing guard: over budget', 'billing'],
    ['aborted', 'parked: calibration too weak', 'parked'],
    ['aborted', 'factory stopped mid-job', 'restart'],
    ['errored', 'factory error: boom', 'factory-error'],
    ['failed', 'could not fast-forward main', 'merge-blocked'],
    ['failed', 'could not rebase onto main: conflict in src/x.ts', 'rebase-conflict'],
    ['failed', 'after rebasing onto main, gate "tests" failed\nlog', 'reverify:tests'],
    ['failed', 'gate "tests" failed\nnot ok 1', 'gate:tests'],
    ['failed', 'gate "holdout" failed (strengthened checks)', 'gate:holdout'],
    ['failed', '  \n gate "scope" failed', 'gate:scope'],
    ['failed', 'the builder finished without changing any files', 'no-changes'],
    ['failed', 'hidden checks passed once and then failed', 'flaky-checks'],
    ['failed', 'session exceeded 45 min', 'timeout'],
    ['failed', 'session exceeded min', 'other'],
    ['errored', 'API error 500', 'agent-error'],
    ['errored', null, 'agent-error'],
    ['failed', 'Gate "tests" failed', 'other'],
    ['failed', null, 'other'],
    ['aborted', 'something', 'other'],
  ];
  for (const [status, failure, want] of cases) assert.equal(classifyFailure(status, failure), want, `${status} ${failure}`);
});

const JOBS: Fixture[] = [
  ['001', 'merged', '2026-12-01T10:00:00Z', null],
  ['004', 'failed', '2026-12-01T11:00:00Z', 'gate "tests" failed\nsecond line'],
  ['002', 'limited', '2026-12-02T00:00:00Z', 'gate "tests" failed'],
  ['007', 'failed', '2026-12-02T01:00:00Z', 'gate "tests" failed\nmore'],
  ['004', 'failed', '2026-12-02T02:00:00Z', `gate "tests" failed: ${'x'.repeat(300)}\nmore`],
  ['003', 'errored', '2026-12-02T03:00:00Z', 'factory error: boom'],
  ['003', 'errored', '2026-12-02T04:00:00Z', null],
  ['005', 'aborted', '2026-12-02T05:00:00Z', 'parked: weak tests'],
  ['006', 'running', '2026-12-02T06:00:00Z', null],
  ['006', 'failed', '2026-12-02T07:00:00Z', 'session exceeded 60 min'],
  ['006', 'aborted', '2026-12-02T08:00:00Z', 'billing guard tripped'],
  ['006', 'aborted', '2026-12-02T09:00:00Z', 'factory stopped mid-job'],
  ['006', 'failed', '2026-12-02T10:00:00Z', 'could not fast-forward main'],
  ['006', 'failed', '2026-12-02T11:00:00Z', 'could not rebase onto main'],
  ['006', 'failed', '2026-12-02T12:00:00Z', 'after rebasing onto main, gate "lint" failed'],
  ['006', 'failed', '2026-12-02T13:00:00Z', 'the builder finished without changing any files'],
  ['006', 'failed', '2026-12-02T14:00:00Z', 'hidden checks passed once and then failed'],
  ['006', 'failed', '2026-12-02T15:00:00Z', 'mystery'],
  ['006', 'merged', '2026-12-02T16:00:00Z', null],
];

test('text output groups causes in order', (t) => {
  const r = run('--db', fixture(t, JOBS));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(
    r.stdout,
    [
      '# Failure causes',
      'Unsuccessful jobs: 16 of 19',
      '',
      '| cause | jobs | counts as attempt | items | last job |',
      '|---|---|---|---|---|',
      '| gate:tests | 3 | 3 | 004, 007 | 5 |',
      '| agent-error | 1 | 0 | 003 | 7 |',
      '| billing | 1 | 0 | 006 | 11 |',
      '| factory-error | 1 | 0 | 003 | 6 |',
      '| flaky-checks | 1 | 1 | 006 | 17 |',
      '| merge-blocked | 1 | 1 | 006 | 13 |',
      '| no-changes | 1 | 1 | 006 | 16 |',
      '| other | 1 | 1 | 006 | 18 |',
      '| parked | 1 | 0 | 005 | 8 |',
      '| rebase-conflict | 1 | 1 | 006 | 14 |',
      '| restart | 1 | 0 | 006 | 12 |',
      '| reverify:lint | 1 | 1 | 006 | 15 |',
      '| timeout | 1 | 1 | 006 | 10 |',
      '| usage-limit | 1 | 0 | 002 | 3 |',
      '',
    ].join('\n'),
  );
});

test('json output', (t) => {
  const r = run('--db', fixture(t, JOBS), '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.total, 19);
  assert.equal(out.unsuccessful, 16);
  assert.equal(out.causes.length, 14);
  assert.deepEqual(out.causes[0], {
    cause: 'gate:tests',
    jobs: 3,
    attempts: 3,
    items: ['004', '007'],
    lastJob: 5,
    jobIds: [2, 4, 5],
    example: `gate "tests" failed: ${'x'.repeat(300)}`.slice(0, 200),
  });
  assert.equal(out.causes[0].example.length, 200);
  const agent = out.causes.find((c: { cause: string }) => c.cause === 'agent-error');
  assert.equal(agent.example, '');
  assert.deepEqual(agent.jobIds, [7]);
});

test('--since filters by started_at', (t) => {
  const file = fixture(t, JOBS);
  const r = run('--db', file, '--since', '2026-12-02T03:00:00Z', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.total, 14);
  assert.equal(out.unsuccessful, 12);
  assert.equal(out.causes.some((c: { cause: string }) => c.cause === 'gate:tests'), false);

  const day = run('--db', file, '--since', '2026-12-02');
  assert.equal(day.status, 0, day.stderr);
  assert.match(day.stdout, /^Unsuccessful jobs: 15 of 17$/m);
  assert.match(day.stdout, /^\| gate:tests \| 2 \| 2 \| 004, 007 \| 5 \|$/m);
});

test('empty database and no unsuccessful jobs', (t) => {
  const empty = fixture(t, []);
  let r = run('--db', empty);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '# Failure causes\nUnsuccessful jobs: 0 of 0\n\nNo unsuccessful jobs.\n');
  r = run('--db', empty, '--json');
  assert.deepEqual(JSON.parse(r.stdout), { total: 0, unsuccessful: 0, causes: [] });

  const ok = fixture(t, [['001', 'merged', '2026-12-01T00:00:00Z', null], ['002', 'running', '2026-12-01T00:00:00Z', null]]);
  r = run('--db', ok);
  assert.equal(r.stdout, '# Failure causes\nUnsuccessful jobs: 0 of 2\n\nNo unsuccessful jobs.\n');
});

test('projectOf', () => {
  assert.equal(projectOf('019'), 'factory');
  assert.equal(projectOf('cookbook:003'), 'cookbook');
  assert.equal(projectOf('a:b:c'), 'a');
  assert.equal(projectOf(''), 'factory');
});

test('summarize returns per-project rows sorted by name', () => {
  const job = (id: number, item_id: string, status: string) => ({ id, item_id, status, started_at: 0, failure: null });
  const s = summarize([job(1, '001', 'merged'), job(2, 'cookbook:001', 'failed'), job(3, 'cookbook:002', 'merged'), job(4, '002', 'failed'), job(5, 'alpha:1', 'limited')]);
  assert.deepEqual(s.projects, [
    { project: 'alpha', jobs: 1, unsuccessful: 1 },
    { project: 'cookbook', jobs: 2, unsuccessful: 1 },
    { project: 'factory', jobs: 2, unsuccessful: 1 },
  ]);
  assert.deepEqual(summarize([]).projects, []);
});

test('parseArgs --project', () => {
  assert.equal(parseArgs(['--db', 'x', '--project', 'cookbook']).project, 'cookbook');
  assert.equal(parseArgs(['--db', 'x']).project, undefined);
  assert.throws(() => parseArgs(['--db', 'x', '--project']));
  assert.throws(() => parseArgs(['--db', 'x', '--project', '']));
  assert.throws(() => parseArgs(['--db', 'x', '--project', '--json']));
});

const MIXED: Fixture[] = [
  ['001', 'failed', '2026-12-01T00:00:00Z', 'gate "tests" failed'],
  ['cookbook:003', 'failed', '2026-12-01T00:00:00Z', 'gate "regression" failed'],
  ['cookbook:004', 'merged', '2026-12-01T00:00:00Z', null],
];

test('--project filters end to end', (t) => {
  const file = fixture(t, MIXED);
  let r = run('--db', file, '--project', 'cookbook');
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n');
  assert.equal(lines[0], '# Failure causes');
  assert.equal(lines[1], 'Unsuccessful jobs: 1 of 2 (project: cookbook)');
  assert.match(r.stdout, /cookbook:003/);
  assert.doesNotMatch(r.stdout, /\| 001 \|/);
  assert.doesNotMatch(r.stdout, /## By project/);
  r = run('--db', file, '--project', 'factory');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /cookbook/);
  assert.match(r.stdout, /\| 001 \|/);
  r = run('--db', file, '--project', 'nope');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Unsuccessful jobs: 0 of 0 \(project: nope\)$/m);
  assert.match(r.stdout, /No unsuccessful jobs\./);
  assert.deepEqual(JSON.parse(run('--db', file, '--project', 'nope', '--json').stdout).projects, []);
});

test('By project section appears only with other projects failing', (t) => {
  const only = fixture(t, [MIXED[0]]);
  assert.doesNotMatch(run('--db', only).stdout, /## By project/);
  const r = run('--db', fixture(t, MIXED));
  assert.match(r.stdout, /\n\n## By project\n\| project \| jobs \| unsuccessful \|\n\|---\|---\|---\|\n\| cookbook \| 2 \| 1 \|\n\| factory \| 1 \| 1 \|\n$/);
  assert.equal(JSON.parse(run('--db', fixture(t, MIXED), '--json').stdout).projects.length, 2);
});

test('bad input exits 2 with nothing on stdout', (t) => {
  const file = fixture(t, JOBS);
  const bad = [
    [],
    ['--db'],
    ['--db', path.join(os.tmpdir(), 'no-such-dir-xyz', 'factory.db')],
    ['--db', file, '--bogus'],
    ['--db', file, '--since'],
    ['--db', file, '--since', 'yesterday'],
    ['--db', file, '--since', '2026-02-30'],
    ['--since', '2026-12-02'],
  ];
  for (const args of bad) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.notEqual(r.stderr, '', args.join(' '));
  }
});

test('does not modify the database', (t) => {
  const file = fixture(t, JOBS);
  const before = fs.readFileSync(file);
  run('--db', file, '--json');
  assert.deepEqual(fs.readFileSync(file), before);
});

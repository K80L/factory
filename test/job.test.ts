import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { EventRow, JobRow } from '../kernel/db.ts';
import { explainJob, renderText } from '../src/job.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'job.ts');
const T0 = Date.parse('2026-12-01T10:00:00Z');

function tmpDb(): { file: string; db: FactoryDb } {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'job-')), 'factory.db');
  return { file, db: new FactoryDb(file) };
}

/** Runs fn with Date.now() fixed at T0 + offset ms. */
function at<R>(t: TestContext, offset: number, fn: () => R): R {
  const clock = t.mock.method(Date, 'now', () => T0 + offset);
  try {
    return fn();
  } finally {
    clock.mock.restore();
  }
}

function run(...args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
}

/** Job 1: failed with everything. Job 2: merged. Job 3: running. Job 4: no events. */
function fixture(t: TestContext): string {
  const { file, db } = tmpDb();
  const j1 = at(t, 0, () => db.createJob('004', 2, 'job/1-x'));
  const j2 = at(t, 0, () => db.createJob('005', 1, 'job/2-y'));
  const ev = (offset: number, kind: string, data: unknown, job: number | null) => at(t, offset, () => db.event(kind, data, job));
  ev(0, 'phase', { phase: 'setup' }, j1);
  ev(0, 'phase', { phase: 'setup' }, j2);
  ev(2000, 'phase', { phase: 'build' }, j1);
  ev(3000, 'tool', { name: 'Bash' }, j1);
  ev(3100, 'tool', { name: 'Read' }, j1);
  ev(3200, 'tool', { name: 'Bash' }, j1);
  ev(3300, 'tool', { name: 'Edit' }, j1);
  ev(3400, 'tool', { name: 'Bash' }, j2); // other job
  ev(3500, 'api_retry', { attempt: 1 }, j1);
  ev(4000, 'agent_result', { role: 'builder', outcome: 'success', turns: 30, cost_usd: 0.75 }, j1);
  ev(5000, 'phase', { phase: 'gates' }, j1);
  ev(5100, 'gate', { gate: 'scope', ok: true, ms: 10 }, j1);
  ev(5200, 'gate', { gate: 'tests', ok: false, ms: 812, detail: 'not ok 1 - adds\nmore lines' }, j1);
  ev(5300, 'calibration', { score: 0.6, killed: 6, total: 10 }, j1);
  ev(5400, 'gate', { gate: 'holdout', ok: false, ms: 99, after: 'strengthen', detail: 'x'.repeat(300) }, j1);
  ev(6000, 'job_end', { status: 'failed' }, j1);
  db.updateJob(j1, {
    status: 'failed', phase: 'gates', ended_at: T0 + 600000, cost_usd: 0.75, turns: 30,
    failure: 'gate "tests" failed:\nnot ok 1 - adds',
  });
  ev(60000, 'phase', { phase: 'merge' }, j2);
  db.updateJob(j2, { status: 'merged', phase: 'done', ended_at: T0 + 90000, cost_usd: 1.234, turns: 12, commit_sha: 'abc123' });
  const j3 = at(t, 0, () => db.createJob('006', 1));
  ev(0, 'phase', { phase: 'setup' }, j3);
  ev(1500, 'phase', { phase: 'build' }, j3);
  at(t, 0, () => db.createJob('007', 1));
  db.close();
  return file;
}

function load(file: string, id: number): { job: JobRow; events: EventRow[] } {
  const db = new FactoryDb(file, { readOnly: true });
  try {
    return { job: db.job(id)!, events: db.recentEvents(Number.MAX_SAFE_INTEGER, id) };
  } finally {
    db.close();
  }
}

test('failed job: full explanation', (t) => {
  const file = fixture(t);
  const { job, events } = load(file, 1);
  const x = explainJob(job, events); // events arrive newest-first; explainJob sorts them
  assert.deepEqual(x.job, {
    id: 1, item: '004', attempt: 2, status: 'failed', branch: 'job/1-x', started_at: T0, ended_at: T0 + 600000,
    minutes: 10, cost_usd: 0.75, turns: 30, commit_sha: null,
  });
  assert.equal(x.failure, 'gate "tests" failed:\nnot ok 1 - adds');
  assert.equal(x.cause, 'gate:tests');
  assert.deepEqual(x.phases, [
    { phase: 'setup', ts: T0, ms: 2000 },
    { phase: 'build', ts: T0 + 2000, ms: 3000 },
    { phase: 'gates', ts: T0 + 5000, ms: 595000 },
  ]);
  assert.deepEqual(x.gates, [
    { gate: 'scope', ok: true, ms: 10, after: null, detail: '' },
    { gate: 'tests', ok: false, ms: 812, after: null, detail: 'not ok 1 - adds' },
    { gate: 'holdout', ok: false, ms: 99, after: 'strengthen', detail: 'x'.repeat(200) },
  ]);
  assert.deepEqual(x.sessions, [{ role: 'builder', outcome: 'success', turns: 30, cost_usd: 0.75 }]);
  assert.deepEqual(x.tools, [{ name: 'Bash', calls: 2 }, { name: 'Edit', calls: 1 }, { name: 'Read', calls: 1 }]);
  assert.deepEqual(x.calibrations, [{ score: 0.6, killed: 6, total: 10 }]);
  assert.equal(x.retries, 1);

  assert.equal(renderText(x), [
    '# Job 1 (item 004, attempt 2): failed',
    'Started: 2026-12-01T10:00:00Z  Minutes: 10.0  Cost: $0.75  Turns: 30',
    'Cause: gate:tests',
    '',
    '## Failure',
    'gate "tests" failed:',
    'not ok 1 - adds',
    '',
    '## Phases',
    '- setup 2.0s',
    '- build 3.0s',
    '- gates 595.0s',
    '',
    '## Gates',
    '- scope PASS',
    '- tests FAIL: not ok 1 - adds',
    `- holdout FAIL (after strengthen): ${'x'.repeat(200)}`,
    '',
    '## Sessions',
    '- builder success turns=30 cost=$0.75',
    '',
    '## Tools',
    '- Bash 2',
    '- Edit 1',
    '- Read 1',
    '',
    '## Calibration',
    '- 6/10 (60%)',
    '',
    'API retries: 1',
    '',
  ].join('\n'));
});

test('merged job: no cause, no failure section, other jobs ignored', (t) => {
  const file = fixture(t);
  const { job, events } = load(file, 2);
  const x = explainJob(job, events);
  assert.equal(x.cause, null);
  assert.equal(x.failure, null);
  assert.equal(x.job.minutes, 1.5);
  assert.equal(x.job.commit_sha, 'abc123');
  assert.deepEqual(x.tools, [{ name: 'Bash', calls: 1 }]);
  assert.deepEqual(x.phases, [{ phase: 'setup', ts: T0, ms: 60000 }, { phase: 'merge', ts: T0 + 60000, ms: 30000 }]);
  const text = renderText(x);
  assert.ok(!text.includes('## Failure'));
  assert.ok(!text.includes('## Calibration'));
  assert.ok(!text.includes('API retries'));
  assert.match(text, /Cause: -\n/);
  assert.match(text, /Cost: \$1\.23 {2}Turns: 12/);
  assert.match(text, /## Sessions\n\(none\)\n/);
});

test('running job: minutes null, last phase ms null', (t) => {
  const file = fixture(t);
  const { job, events } = load(file, 3);
  const x = explainJob(job, events);
  assert.equal(x.job.minutes, null);
  assert.equal(x.cause, null);
  assert.deepEqual(x.phases, [{ phase: 'setup', ts: T0, ms: 1500 }, { phase: 'build', ts: T0 + 1500, ms: null }]);
  const text = renderText(x);
  assert.match(text, /Minutes: - {2}Cost/);
  assert.match(text, /- setup 1\.5s\n- build -\n/);
});

test('job with no events', (t) => {
  const file = fixture(t);
  const { job, events } = load(file, 4);
  assert.equal(events.length, 0);
  const x = explainJob(job, events);
  assert.deepEqual([x.phases, x.gates, x.sessions, x.tools, x.calibrations, x.retries], [[], [], [], [], [], 0]);
  assert.equal(renderText(x), [
    '# Job 4 (item 007, attempt 1): running',
    'Started: 2026-12-01T10:00:00Z  Minutes: -  Cost: $0.00  Turns: 0',
    'Cause: -',
    '', '## Phases', '(none)',
    '', '## Gates', '(none)',
    '', '## Sessions', '(none)',
    '', '## Tools', '(none)',
    '',
  ].join('\n'));
});

test('malformed data and fallbacks', () => {
  const job: JobRow = {
    id: 9, item_id: '001', attempt: 1, status: 'aborted', phase: 'x', branch: null, started_at: 0, ended_at: 100,
    cost_usd: 0, turns: 0, input_tokens: 0, output_tokens: 0, summary: null, failure: 'parked: weak checks', commit_sha: null,
  };
  const e = (id: number, kind: string, data: string): EventRow => ({ id, ts: id * 10, job_id: 9, kind, data });
  const events = [
    e(7, 'calibration', '{"killed":3,"total":4}'),
    e(1, 'phase', 'not json'),
    e(2, 'gate', '[1,2]'),
    e(3, 'agent_result', '{"role":"","turns":"5","cost_usd":null}'),
    e(4, 'tool', 'null'),
    e(5, 'tool', '{"name":""}'),
    e(6, 'calibration', '{}'),
    e(8, 'gate', '{"gate":"tests","ok":"yes","ms":"1","after":5,"detail":7}'),
    e(9, 'say', '{"text":"hi"}'),
  ];
  const x = explainJob(job, events);
  assert.equal(x.cause, 'parked');
  assert.deepEqual(x.phases, [{ phase: '?', ts: 10, ms: 90 }]);
  assert.deepEqual(x.gates, [
    { gate: '?', ok: false, ms: null, after: null, detail: '' },
    { gate: 'tests', ok: false, ms: null, after: null, detail: '' },
  ]);
  assert.deepEqual(x.sessions, [{ role: 'builder', outcome: null, turns: 0, cost_usd: 0 }]);
  assert.deepEqual(x.tools, [{ name: 'unknown', calls: 2 }]);
  assert.deepEqual(x.calibrations, [{ score: 0, killed: 0, total: 0 }, { score: 0.75, killed: 3, total: 4 }]);
  const text = renderText(x);
  assert.match(text, /- \? FAIL\n- tests FAIL\n/);
  assert.match(text, /- builder - turns=0 cost=\$0\.00/);
  assert.match(text, /## Calibration\n- 0\/0 \(0%\)\n- 3\/4 \(75%\)\n/);
});

test('failure text is cut to 20 lines', () => {
  const failure = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
  const job: JobRow = {
    id: 1, item_id: '001', attempt: 1, status: 'failed', phase: 'x', branch: null, started_at: 0, ended_at: null,
    cost_usd: 0, turns: 0, input_tokens: 0, output_tokens: 0, summary: null, failure, commit_sha: null,
  };
  const text = renderText(explainJob(job, []));
  assert.match(text, /line 20\n\n## Phases/);
  assert.ok(!text.includes('line 21'));
});

test('CLI: json and text modes, arguments in any order', (t) => {
  const file = fixture(t);
  const before = fs.readFileSync(file);
  const json = run('1', '--json', '--db', file);
  assert.equal(json.status, 0, json.stderr);
  assert.ok(json.stdout.endsWith('}\n'));
  const { job, events } = load(file, 1);
  assert.deepEqual(JSON.parse(json.stdout), explainJob(job, events));
  const text = run('--db', file, '1');
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stdout, renderText(explainJob(job, events)));
  assert.ok(fs.readFileSync(file).equals(before), 'database unchanged');
});

test('CLI: exit codes', (t) => {
  const file = fixture(t);
  const bad: string[][] = [
    ['--db', file, '--verbose', '1'],
    ['1'],
    ['1', '--db'],
    ['--db', '--json', '1'],
    ['--db', path.join(path.dirname(file), 'missing.db'), '1'],
    ['--db', path.dirname(file), '1'],
    ['--db', file],
    ['--db', file, '1', '2'],
    ['--db', file, '0'],
    ['--db', file, '01'],
    ['--db', file, 'abc'],
    ['--db', file, '-1'],
  ];
  for (const args of bad) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '');
    assert.notEqual(r.stderr, '');
  }
  const missing = run('--db', file, '99');
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /99/);
});

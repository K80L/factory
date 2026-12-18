import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { quotaReport } from '../src/quota.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'quota.ts');

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quota-')), 'factory.db');
}

function run(...args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
}

const R1 = 1_800_000_000_000;
const R2 = 1_800_018_000_000;

function rl(fh: number | undefined, reset = R1, extra: Record<string, unknown> = {}, sd?: number) {
  const unifiedWindows: Record<string, unknown> = {};
  if (fh !== undefined) unifiedWindows.five_hour = { utilization: fh, resetsAt: reset };
  if (sd !== undefined) unifiedWindows.seven_day = { utilization: sd, resetsAt: 1_900_000_000_000 };
  return { status: 'allowed', unifiedWindows, ...extra };
}

/** Builds a database with builders, proposer/examiner readings, a reset, a drop and malformed rows. */
function fixture(t: TestContext): string {
  const file = tmpDb();
  const db = new FactoryDb(file);
  let now = Date.parse('2026-01-01T00:00:00Z');
  const clock = t.mock.method(Date, 'now', () => now);
  const at = (iso: string) => (now = Date.parse(iso));

  at('2026-01-01T10:00:00Z');
  const j1 = db.createJob('001', 1);
  db.event('rate_limit', rl(0.10, R1, {}, 0.20), j1); // first: 0 points
  at('2026-01-01T10:05:00Z');
  db.event('rate_limit', rl(0.13, R1, {}, 0.21), j1); // builder 001 +3 (seven_day +1)
  db.event('tool', { name: 'Bash' }, j1);
  at('2026-01-01T10:10:00Z');
  db.event('rate_limit', rl(0.12, R1), j1); // drop: clamped to 0
  at('2026-01-01T10:20:00Z');
  db.event('rate_limit', rl(0.20, R1, { role: 'proposer' }), null); // proposer -, +8
  db.event('rate_limit', rl(0.25, R1, { role: 'examiner' }), null); // examiner -, +5 (same ts, later id)
  db.event('pause', { reason: 'usage' });
  at('2026-01-01T12:00:00Z');
  const j2 = db.createJob('002', 1);
  db.event('rate_limit', rl(0.05, R2), j2); // reset: 0 points
  at('2026-01-01T12:30:00Z');
  db.event('rate_limit', rl(0.22, R2, {}, 0.25), j2); // builder 002 +17 (seven_day +4)
  db.event('rate_limit', rl(0.24, R2), 999); // missing job: builder ? +2
  db.event('rate_limit', rl(0.25, R2), null); // no job, no role: unknown - +1
  db.event('rate_limit', { unifiedWindows: { five_hour: { utilization: 'x', resetsAt: R2 } } }, j2); // ignored
  db.db.prepare("insert into events(ts, job_id, kind, data) values (?, ?, 'rate_limit', 'not json')").run(now, j2);
  db.db.prepare("insert into events(ts, job_id, kind, data) values (?, ?, 'rate_limit', '[1,2]')").run(now, j2);
  db.db.prepare("insert into events(ts, job_id, kind, data) values (?, ?, 'rate_limit', 'null')").run(now, j2);

  clock.mock.restore();
  db.close();
  return file;
}

function report(file: string, opts: { window?: string; since?: number } = {}) {
  const db = new FactoryDb(file, { readOnly: true });
  try {
    return quotaReport(db, opts);
  } finally {
    db.close();
  }
}

test('quotaReport credits points per role and item, with resets and clamping', (t) => {
  const r = report(fixture(t));
  assert.equal(r.pauses, 1);
  assert.equal(r.skipped, 3);
  assert.deepEqual(r.windows.map((w) => w.window), ['five_hour', 'seven_day']);
  const fh = r.windows[0];
  assert.equal(fh.readings, 9);
  assert.equal(fh.resets, 1);
  assert.equal(fh.first, 0.10);
  assert.equal(fh.last, 0.25);
  assert.equal(fh.max, 0.25);
  assert.equal(fh.total_points, 36);
  assert.deepEqual(fh.rows, [
    { role: 'builder', item: '002', points: 17, readings: 2 },
    { role: 'proposer', item: null, points: 8, readings: 1 },
    { role: 'examiner', item: null, points: 5, readings: 1 },
    { role: 'builder', item: '001', points: 3, readings: 3 },
    { role: 'builder', item: '?', points: 2, readings: 1 },
    { role: 'unknown', item: null, points: 1, readings: 1 },
  ]);
  const sd = r.windows[1];
  assert.equal(sd.readings, 3);
  assert.equal(sd.resets, 0);
  assert.equal(sd.total_points, 5);
  assert.deepEqual(sd.rows, [
    { role: 'builder', item: '002', points: 4, readings: 1 },
    { role: 'builder', item: '001', points: 1, readings: 2 },
  ]);
});

test('quotaReport --window filter and unknown window', (t) => {
  const file = fixture(t);
  assert.deepEqual(report(file, { window: 'seven_day' }).windows.map((w) => w.window), ['seven_day']);
  const none = report(file, { window: 'nope' });
  assert.deepEqual(none, { windows: [], pauses: 1, skipped: 3 });
});

test('since drops earlier readings, including the baseline', (t) => {
  const file = fixture(t);
  const r = report(file, { since: Date.parse('2026-01-01T10:20:00Z') });
  const fh = r.windows[0];
  // The proposer reading at 10:20 is now the first: 0 points.
  assert.equal(fh.first, 0.20);
  assert.equal(fh.readings, 6);
  assert.equal(fh.resets, 1);
  assert.deepEqual(fh.rows.find((x) => x.role === 'proposer'), { role: 'proposer', item: null, points: 0, readings: 1 });
  assert.deepEqual(fh.rows.find((x) => x.role === 'examiner'), { role: 'examiner', item: null, points: 5, readings: 1 });
  assert.equal(fh.total_points, 25);
  assert.equal(r.pauses, 1);
  const later = report(file, { since: Date.parse('2026-01-01T12:30:00Z') });
  assert.equal(later.pauses, 0);
  assert.equal(later.windows[0].rows.find((x) => x.item === '002')!.points, 0);
});

test('null job with role, rounding, and missing resetsAt counts as equal', (t) => {
  const file = tmpDb();
  const db = new FactoryDb(file);
  let now = 1000;
  t.mock.method(Date, 'now', () => now++);
  db.event('rate_limit', { role: 'examiner', unifiedWindows: { five_hour: { utilization: 0.1 } } });
  db.event('rate_limit', { role: 'examiner', unifiedWindows: { five_hour: { utilization: 0.1234 } } });
  db.event('rate_limit', { unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: 5 } } });
  db.event('rate_limit', { unifiedWindows: { five_hour: { utilization: Infinity, resetsAt: 5 } } });
  db.event('rate_limit', { role: 'proposer' }); // no windows: not skipped, no readings
  db.close();
  const r = report(file);
  assert.equal(r.skipped, 0);
  const fh = r.windows[0];
  assert.equal(fh.resets, 1);
  assert.equal(fh.readings, 3);
  assert.deepEqual(fh.rows, [
    { role: 'examiner', item: null, points: 2.3, readings: 2 },
    { role: 'unknown', item: null, points: 0, readings: 1 },
  ]);
  assert.equal(fh.total_points, 2.3);
});

test('CLI json and text output', (t) => {
  const file = fixture(t);
  const before = fs.readFileSync(file);
  const j = run('--json', '--db', file);
  assert.equal(j.status, 0, j.stderr);
  const parsed = JSON.parse(j.stdout);
  assert.deepEqual(parsed, report(file));
  assert.match(j.stdout, /"item":null/);

  const txt = run('--db', file, '--window', 'five_hour');
  assert.equal(txt.status, 0, txt.stderr);
  const lines = txt.stdout.split('\n');
  assert.ok(lines.some((l) => l.includes('five_hour')));
  assert.ok(!txt.stdout.includes('seven_day'));
  assert.ok(lines.includes('| role | item | points | readings |'));
  const rows = lines.filter((l) => /^\| (builder|proposer|examiner|unknown) /.test(l));
  assert.deepEqual(rows, [
    '| builder | 002 | 17.0 | 2 |',
    '| proposer | - | 8.0 | 1 |',
    '| examiner | - | 5.0 | 1 |',
    '| builder | 001 | 3.0 | 3 |',
    '| builder | ? | 2.0 | 1 |',
    '| unknown | - | 1.0 | 1 |',
  ]);
  assert.ok(lines.some((l) => l.includes('total 36.0')));
  assert.deepEqual(fs.readFileSync(file), before);

  const since = run('--since', '2026-01-01T10:20:00Z', '--db', file, '--json');
  assert.equal(since.status, 0);
  assert.equal(JSON.parse(since.stdout).windows[0].first, 0.2);
});

test('CLI with no readings', () => {
  const file = tmpDb();
  new FactoryDb(file).close();
  const j = run('--db', file, '--json');
  assert.equal(j.status, 0);
  assert.equal(j.stdout, '{"windows":[],"pauses":0,"skipped":0}\n');
  const txt = run('--db', file);
  assert.equal(txt.status, 0);
  assert.match(txt.stdout, /No rate_limit readings/);
});

test('CLI usage errors exit 2 with nothing on stdout', () => {
  const file = tmpDb();
  new FactoryDb(file).close();
  const cases = [
    [],
    ['--json'],
    ['--db', path.join(os.tmpdir(), 'no-such-dir-quota', 'x.db')],
    ['--db', file, '--bogus'],
    ['--db'],
    ['--db', file, '--window'],
    ['--db', file, '--since'],
    ['--db', file, '--since', 'not a date'],
  ];
  for (const args of cases) {
    const r = run(...args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`);
    assert.equal(r.stdout, '');
    assert.notEqual(r.stderr, '');
  }
});

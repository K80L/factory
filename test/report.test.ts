import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { JobStatus } from '../kernel/db.ts';
import { parseSince } from '../src/report.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'report.ts');
const HEADER = '| job | item | attempt | status | started | minutes | cost |\n|---|---|---|---|---|---|---|\n';

type Fixture = [item: string, attempt: number, status: JobStatus, started: string, minutes: number | null, cost: number];

const JOBS: Fixture[] = [
  ['002', 1, 'merged', '2026-12-01T23:59:59.999Z', 1.25, 1.5],
  ['001', 1, 'failed', '2026-12-02T00:00:00Z', 30, 0.1],
  ['001', 2, 'merged', '2026-12-02T09:00:00Z', 12, 0.75],
  ['003', 1, 'limited', '2026-12-02T10:00:00Z', 0, 0],
  ['003', 1, 'errored', '2026-12-02T11:00:00Z', 2, 0.2],
  ['003', 1, 'aborted', '2026-12-02T12:00:00Z', 3, 0],
  ['001', 3, 'merged', '2026-12-02T13:00:00Z', 4, 0],
  ['003', 1, 'running', '2026-12-02T14:05:59Z', null, 0],
];

function fixture(t: TestContext, jobs: Fixture[]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'report-')), 'factory.db');
  const db = new FactoryDb(file);
  for (const [item, attempt, status, started, minutes, cost] of jobs) {
    const start = Date.parse(started);
    const clock = t.mock.method(Date, 'now', () => start); // createJob stamps started_at itself
    const id = db.createJob(item, attempt);
    clock.mock.restore();
    db.updateJob(id, { status, cost_usd: cost, ended_at: minutes === null ? null : start + minutes * 60_000 });
  }
  db.close();
  return file;
}

function run(...args: string[]) {
  // A non-UTC zone, so that any use of local time shows up.
  const env = { ...process.env, TZ: 'America/New_York' };
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8', env });
}

test('reports every job in the contract format', (t) => {
  const r = run('--db', fixture(t, JOBS));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `# Factory report
Jobs: 8 (merged 3, failed 1, interrupted 3)
API-equivalent cost: $2.55
Items done: 001, 002

${HEADER}| 1 | 002 | 1 | merged | 2026-12-01T23:59Z | 1.3 | $1.50 |
| 2 | 001 | 1 | failed | 2026-12-02T00:00Z | 30.0 | $0.10 |
| 3 | 001 | 2 | merged | 2026-12-02T09:00Z | 12.0 | $0.75 |
| 4 | 003 | 1 | limited | 2026-12-02T10:00Z | 0.0 | $0.00 |
| 5 | 003 | 1 | errored | 2026-12-02T11:00Z | 2.0 | $0.20 |
| 6 | 003 | 1 | aborted | 2026-12-02T12:00Z | 3.0 | $0.00 |
| 7 | 001 | 3 | merged | 2026-12-02T13:00Z | 4.0 | $0.00 |
| 8 | 003 | 1 | running | 2026-12-02T14:05Z | - | $0.00 |
`);
});

test('--since is inclusive and filters both totals and rows', (t) => {
  const file = fixture(t, JOBS);
  const day = run('--db', file, '--since', '2026-12-02').stdout;
  assert.match(day, /^Jobs: 7 \(merged 2, failed 1, interrupted 3\)\nAPI-equivalent cost: \$1\.05\nItems done: 001$/m);
  assert.doesNotMatch(day, /^\| 1 \|/m);
  const time = run('--since', '2026-12-02T09:00:00Z', '--db', file).stdout;
  assert.match(time, /^Jobs: 6 /m);
  assert.match(time, /^\| 3 \| 001 \| 2 \|/m);
});

test('zero jobs prints the summary and the table header', (t) => {
  const expected = `# Factory report\nJobs: 0 (merged 0, failed 0, interrupted 0)\nAPI-equivalent cost: $0.00\nItems done: none\n\n${HEADER}`;
  const empty = run('--db', fixture(t, []));
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, expected);
  assert.equal(run('--db', fixture(t, JOBS), '--since', '2027-01-01').stdout, expected);
});

test('bad input exits 2 with an error on stderr only', (t) => {
  const file = fixture(t, []);
  const dir = path.dirname(file);
  const missing = path.join(dir, 'missing.db');
  const notDb = path.join(dir, 'notes.txt');
  fs.writeFileSync(notDb, 'this is not a database, just some text\n'.repeat(50));
  const cases = [
    [], ['--db'], ['--db', missing], ['--db', dir], ['--db', notDb],
    ['--db', file, '--bogus'], ['--db', file, 'extra'],
    ['--db', file, '--since'], ['--db', file, '--since', 'yesterday'],
  ];
  for (const args of cases) {
    const r = run(...args);
    assert.equal(r.status, 2, `args: ${args.join(' ')}`);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^report: ./);
  }
  assert.equal(fs.existsSync(missing), false);
});

test('parseSince reads dates as UTC and rejects impossible ones', () => {
  assert.equal(parseSince('2026-12-02'), Date.UTC(2026, 11, 2));
  assert.equal(parseSince('2026-12-02T09:00'), Date.UTC(2026, 11, 2, 9));
  assert.equal(parseSince('2026-12-02T09:00:00Z'), Date.UTC(2026, 11, 2, 9));
  assert.equal(parseSince('2026-12-02T09:00:00+02:00'), Date.UTC(2026, 11, 2, 7));
  for (const bad of ['2026-02-30', '2026-13-01', '2026-12-02T25:00:00Z', '12/02/2026', '2026']) {
    assert.throws(() => parseSince(bad), /invalid --since/);
  }
});

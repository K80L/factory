import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { FactoryDb } from '../kernel/db.ts';
import type { JobStatus } from '../kernel/db.ts';
import { parseArgs, renderReport } from '../src/report.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'report.ts');

function makeDb(jobs: [string, JobStatus, number][]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'report-proj-')), 'factory.db');
  const db = new FactoryDb(file);
  for (const [item, status, started] of jobs) {
    const clock = mock.method(Date, 'now', () => started); // createJob stamps started_at itself
    const id = db.createJob(item, 1);
    clock.mock.restore();
    db.updateJob(id, { status, ended_at: started + 60_000, cost_usd: 1 });
  }
  db.close();
  return file;
}

const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const D1 = Date.parse('2026-12-01T00:00:00Z');
const D2 = Date.parse('2026-12-03T00:00:00Z');
const MIXED: [string, JobStatus, number][] = [
  ['cookbook:002', 'merged', D1],
  ['001', 'merged', D1],
  ['cookbook:001', 'failed', D1],
  ['cookbook:001', 'merged', D2],
  ['cookbook:001', 'merged', D2],
  ['002', 'failed', D2],
  ['alpha:001', 'aborted', D2],
];

test('factory-only db has no ## By project', () => {
  const file = makeDb([['001', 'merged', D1], ['002', 'failed', D1]]);
  const r = run('--db', file);
  assert.equal(r.status, 0);
  assert.ok(!r.stdout.includes('## By project'));
  assert.ok(r.stdout.startsWith('# Factory report\n'));
});

test('single non-factory project has no ## By project', () => {
  const file = makeDb([['cookbook:001', 'merged', D1]]);
  assert.ok(!run('--db', file).stdout.includes('## By project'));
});

test('mixed db lists factory first, then others sorted, before the table', () => {
  const file = makeDb(MIXED);
  const lines = run('--db', file).stdout.split('\n');
  const h = lines.indexOf('## By project');
  assert.equal(h, lines.findIndex((l) => l.startsWith('Items done:')) + 1);
  assert.deepEqual(lines.slice(h + 1, h + 4), [
    '- factory: 2 jobs, 1 merged, 1 items done',
    '- alpha: 1 jobs, 0 merged, 0 items done',
    '- cookbook: 4 jobs, 3 merged, 2 items done',
  ]);
  assert.equal(lines[h + 4], '');
  assert.ok(lines[h + 5].startsWith('| job |'));
});

test('--project cookbook keeps only cookbook jobs', () => {
  const file = makeDb(MIXED);
  const r = run('--db', file, '--project', 'cookbook');
  assert.match(r.stdout, /^# Factory report\nJobs: 4 \(merged 3, failed 1, interrupted 0\)\n/);
  assert.match(r.stdout, /Items done: cookbook:001, cookbook:002\n/);
  assert.ok(!r.stdout.includes('## By project'));
  assert.ok(!r.stdout.includes('alpha:'));
  assert.equal(r.stdout.split('\n').filter((l) => /^\| \d+ \|/.test(l)).length, 4);
});

test('--project factory excludes colon jobs', () => {
  const file = makeDb(MIXED);
  const r = run('--db', file, '--project', 'factory');
  assert.match(r.stdout, /Jobs: 2 \(merged 1, failed 1, interrupted 0\)/);
  assert.match(r.stdout, /Items done: 001\n/);
  assert.ok(!r.stdout.includes('cookbook:') && !r.stdout.includes('alpha:'));
});

test('--since combined with --project', () => {
  const file = makeDb(MIXED);
  const r = run('--db', file, '--project', 'cookbook', '--since', '2026-12-02');
  assert.match(r.stdout, /Jobs: 2 \(merged 2, failed 0, interrupted 0\)/);
  assert.match(r.stdout, /Items done: cookbook:001\n/);
});

test('unknown project gives the empty report', () => {
  const file = makeDb(MIXED);
  const r = run('--db', file, '--project', 'nope');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^# Factory report\nJobs: 0 \(merged 0, failed 0, interrupted 0\)\n/);
  assert.match(r.stdout, /Items done: none\n/);
});

test('renderReport(jobs, project?) filters directly', () => {
  const file = makeDb(MIXED);
  const db = new FactoryDb(file, { readOnly: true });
  const jobs = db.jobs();
  db.close();
  assert.match(renderReport(jobs, 'alpha'), /Jobs: 1 \(merged 0, failed 0, interrupted 1\)/);
  assert.match(renderReport(jobs), /## By project/);
});

test('parseArgs handles --project', () => {
  assert.equal(parseArgs(['--db', 'x', '--project', 'cookbook']).project, 'cookbook');
  assert.equal(parseArgs(['--db', 'x']).project, undefined);
  assert.throws(() => parseArgs(['--db', 'x', '--project']), /--project needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--project', '--since']), /--project needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--bogus']), /unknown argument: --bogus/);
});

test('CLI missing value exits 2', () => {
  const r = run('--db', makeDb([]), '--project');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--project needs a value/);
});

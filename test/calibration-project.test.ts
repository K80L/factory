import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { filterCalibrationByProject, parseArgs, summarizeCalibration } from '../src/calibration.ts';
import type { CalibrationRow } from '../src/calibration.ts';
import { projectOf } from '../src/project-of.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'calibration.ts');
const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
const SURV = 'src/a.ts:1  true → false   in: const x = true;';

function fixture(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'calproj-')), 'f.db');
  const db = new FactoryDb(file);
  const j1 = db.createJob('002', 1);
  const j2 = db.createJob('cookbook:001', 1);
  db.event('calibration', { item: '002', source: 'human', score: 1, killed: 2, total: 2, survivors: [] }, j1);
  db.event('calibration', { item: 'cookbook:001', source: 'human', score: 0.5, killed: 1, total: 2, survivors: [SURV] }, j2);
  db.event('calibration', { item: 'cookbook:001', source: 'human', score: 1, killed: 2, total: 2, survivors: [] }, j2);
  db.event('calibration', { item: 'other:009', source: 'human', score: 0, killed: 0, total: 4, survivors: [] }, null);
  db.close();
  return file;
}

const row = (id: number, data: string): CalibrationRow => ({ id, ts: 0, job_id: null, data });

test('parseArgs project', () => {
  assert.equal(parseArgs(['--db', 'x']).project, undefined);
  assert.equal(parseArgs(['--db', 'x', '--project', 'cookbook']).project, 'cookbook');
  for (const bad of [['--project'], ['--project', ''], ['--project', '--json']]) {
    assert.throws(() => parseArgs(['--db', 'x', ...bad]), /--project needs a value/);
  }
});

test('filterCalibrationByProject', () => {
  const rows = [
    row(1, JSON.stringify({ item: '002' })),
    row(2, JSON.stringify({ item: 'cookbook:1' })),
    row(3, 'not json'),
    row(4, JSON.stringify({ item: '' })),
    row(5, JSON.stringify({ item: 7 })),
    row(6, JSON.stringify({})),
    row(7, JSON.stringify({ item: 'Cookbook:1' })),
  ];
  const all = filterCalibrationByProject(rows);
  assert.deepEqual(all, rows);
  assert.notEqual(all, rows);
  assert.deepEqual(filterCalibrationByProject(rows, 'cookbook').map((r) => r.id), [2]);
  assert.deepEqual(filterCalibrationByProject(rows, 'factory').map((r) => r.id), [1, 3, 4, 5, 6]);
  assert.equal(projectOf('cookbook:1'), 'cookbook');
  assert.deepEqual(filterCalibrationByProject(rows, 'nope'), []);
});

test('CLI filters and recomputes rounds, summary, byKind, byFile', () => {
  const file = fixture();
  const r = run('--db', file, '--project', 'cookbook', '--json');
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.project, 'cookbook');
  assert.equal(out.summary.runs, 2);
  assert.deepEqual(out.runs.map((x: { round: number }) => x.round), [1, 2]);
  assert.equal(out.summary.killed, 3);
  assert.deepEqual(out.byKind, [{ kind: 'boolean', survivors: 1 }]);
  assert.equal(out.byFile.length, 1);
  const rows = [row(1, JSON.stringify({ item: 'cookbook:001', killed: 1, total: 2 }))];
  assert.equal(summarizeCalibration(rows, 0.7).summary.runs, 1);
  const plain = JSON.parse(run('--db', file, '--json').stdout);
  assert.equal('project' in plain, false);
  assert.equal(plain.summary.runs, 4);
  assert.equal(JSON.parse(run('--db', file, '--project', 'cookbook', '--min', '0.9', '--json').stdout).summary.below, 1);
  assert.equal(JSON.parse(run('--db', file, '--project', 'cookbook', '--since', '2100-01-01', '--json').stdout).summary.runs, 0);
});

test('text title and unknown project', () => {
  const file = fixture();
  const t = run('--db', file, '--project', 'cookbook');
  assert.equal(t.stdout.split('\n')[0], '# Calibration (project: cookbook)');
  assert.equal(run('--db', file).stdout.split('\n')[0], '# Calibration');
  const u = run('--db', file, '--project', 'nobody');
  assert.equal(u.status, 0);
  const empty = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'calproj-')), 'e.db');
  new FactoryDb(empty).close();
  assert.equal(u.stdout.split('\n').slice(1).join('\n'), run('--db', empty).stdout.split('\n').slice(1).join('\n'));
});

test('missing value: stderr, no stdout, exit 2, usage line', () => {
  const file = fixture();
  for (const bad of [['--project'], ['--project', ''], ['--project', '--json']]) {
    const r = run('--db', file, ...bad);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /--project needs a value/);
    assert.match(r.stderr, /\[--project <name>\]/);
  }
});

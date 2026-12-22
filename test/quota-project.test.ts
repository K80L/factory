import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { quotaReport, parseArgs, renderText, main } from '../src/quota.ts';
import { projectOf } from '../src/project-of.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'quota.ts');
const R = 1_800_000_000_000;

function rl(u: number, window = 'five_hour') {
  return { unifiedWindows: { [window]: { utilization: u, resetsAt: R } } };
}

// Events: factory job 001, cookbook job, Cookbook job, null job, orphan job id.
function fixture(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quotap-')), 'factory.db');
  const db = new FactoryDb(file);
  const j1 = db.createJob('001', 1);
  const j2 = db.createJob('cookbook:003', 1);
  const j3 = db.createJob('Cookbook:004', 1);
  db.event('rate_limit', rl(0.1), j1);
  db.event('rate_limit', rl(0.2), j1);
  db.event('rate_limit', rl(0.5), j2);
  db.event('rate_limit', rl(0.6, 'seven_day'), j2);
  db.event('rate_limit', rl(0.7), j3);
  db.event('rate_limit', rl(0.8), null);
  db.event('rate_limit', rl(0.9), 9999);
  db.event('pause', {}, j2);
  db.close();
  return file;
}

const open = (f: string) => new FactoryDb(f, { readOnly: true });
const run = (...a: string[]) => spawnSync(process.execPath, ['--no-warnings', CLI, ...a], { encoding: 'utf8' });

test('quotaReport without opts.project is unchanged', () => {
  const db = open(fixture());
  assert.deepEqual(quotaReport(db, { project: undefined }), quotaReport(db));
  assert.equal(quotaReport(db).windows[0].readings, 6);
  db.close();
});

test('projectOf(item_id) === project filtering, exact and case-sensitive', () => {
  const db = open(fixture());
  assert.equal(projectOf('cookbook:003'), 'cookbook');
  const c = quotaReport(db, { project: 'cookbook' });
  assert.equal(c.windows.find((w) => w.window === 'five_hour')!.readings, 1);
  assert.equal(c.windows.find((w) => w.window === 'seven_day')!.readings, 1);
  assert.equal(quotaReport(db, { project: 'Cookbook' }).windows[0].readings, 1);
  assert.equal(quotaReport(db, { project: 'cook' }).windows.length, 0);
  db.close();
});

test('null job_id and unknown job_id count as factory', () => {
  const db = open(fixture());
  const f = quotaReport(db, { project: 'factory', window: 'five_hour' });
  assert.equal(f.windows[0].readings, 4);
  assert.deepEqual(f.windows[0].rows.map((r) => r.item).sort(), ['001', '?', null]);
  db.close();
});

test('--window and --since still apply with --project', () => {
  const db = open(fixture());
  const w = quotaReport(db, { project: 'cookbook', window: 'seven_day' });
  assert.deepEqual(w.windows.map((x) => x.window), ['seven_day']);
  assert.equal(quotaReport(db, { project: 'cookbook', since: Date.now() + 100000 }).windows.length, 0);
  db.close();
});

test('project with no events matches an empty database', () => {
  const file = fixture();
  const db = open(file);
  const r = quotaReport(db, { project: 'nope' });
  assert.equal(r.windows.length, 0);
  assert.equal(renderText(r, 'nope'), `No rate_limit readings (pauses: ${r.pauses}, skipped: 0)\n`);
  db.close();
  const p = run('--db', file, '--project', 'nope');
  assert.equal(p.status, 0);
  assert.match(p.stdout, /^No rate_limit readings/);
});

test('parseArgs accepts --project <name> and rejects bad values', () => {
  assert.equal(parseArgs(['--db', 'x', '--project', 'cookbook']).project, 'cookbook');
  assert.equal(parseArgs(['--db', 'x']).project, undefined);
  assert.throws(() => parseArgs(['--db', 'x', '--project']), /--project needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--project', '']), /--project needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--project', '--json']), /--project needs a value/);
});

test('main prints the error and usage to stderr with non-zero code', () => {
  const p = run('--db', 'x', '--project');
  assert.notEqual(p.status, 0);
  assert.match(p.stderr, /--project needs a value/);
  assert.match(p.stderr, /\[--project <name>\]/);
  assert.equal(typeof main, 'function');
});

test('text output has Project: <name> under the title; --json has project field', () => {
  const file = fixture();
  const t = run('--db', file, '--project', 'cookbook');
  assert.equal(t.status, 0);
  const lines = t.stdout.split('\n');
  assert.equal(lines[0], '# Quota burn');
  assert.equal(lines[1], 'Project: cookbook');
  const j = JSON.parse(run('--db', file, '--project', 'cookbook', '--json').stdout);
  assert.equal(j.project, 'cookbook');
  assert.equal(j.windows.length, 2);
  assert.doesNotMatch(run('--db', file).stdout, /Project:/);
  assert.equal('project' in JSON.parse(run('--db', file, '--json').stdout), false);
});

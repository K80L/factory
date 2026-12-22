import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { summarizeUsage, parseArgs, renderText } from '../src/usage.ts';
import { projectOf } from '../src/project-of.ts';
import { projectOf as projectOfUsage } from '../src/usage.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'usage.ts');
const run = (...a: string[]) => spawnSync(process.execPath, ['--no-warnings', CLI, ...a], { encoding: 'utf8' });

function fixture(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usagep-')), 'factory.db');
  const db = new FactoryDb(file);
  const j1 = db.createJob('001', 1);
  const j2 = db.createJob('cookbook:003', 1);
  const j3 = db.createJob('Cookbook:004', 1);
  db.event('agent_result', { role: 'builder', turns: 10, cost_usd: 1 }, j1);
  db.event('agent_result', { role: 'builder', turns: 20, cost_usd: 2 }, j2);
  db.event('agent_result', { role: 'examiner', turns: 5, cost_usd: 0.5 }, j2);
  db.event('agent_result', { role: 'builder', turns: 7, cost_usd: 4 }, j3);
  db.event('agent_result', { role: 'proposer', turns: 3, cost_usd: 0.25 }, null);
  db.event('agent_result', { role: 'builder', turns: 1, cost_usd: 0.125 }, 9999);
  db.event('tool', { name: 'Read' }, j1);
  db.event('tool', { name: 'Bash' }, j2);
  db.event('tool', { name: 'Bash' }, j2);
  db.event('tool', { name: 'Edit' }, j3);
  db.event('tool', { name: 'Grep' }, null);
  db.event('tool', { name: 'Glob' }, 9999);
  db.close();
  return file;
}

function summary(project?: string) {
  const file = fixture();
  const db = new FactoryDb(file, { readOnly: true });
  const jobItems = new Map(db.jobs().map((j) => [j.id, j.item_id] as [number, string]));
  const rows = (kind: string) =>
    (db.db.prepare('select ts, job_id, data from events where kind = ?').all(kind) as any[]).map((r) => ({
      ts: Number(r.ts), job_id: r.job_id === null ? null : Number(r.job_id), data: String(r.data),
    }));
  const s = summarizeUsage(rows('agent_result'), rows('tool'), jobItems, project);
  db.close();
  return s;
}

test('summarizeUsage without project counts everything; projectOf is used', () => {
  const s = summary();
  assert.equal(s.sessions, 6);
  assert.equal(s.turns, 46);
  assert.equal(s.cost_usd, 7.875);
  assert.equal(projectOf('cookbook:003'), 'cookbook');
});

test('summarizeUsage with project: factory includes null and unknown job_id', () => {
  const s = summary('factory');
  assert.equal(s.sessions, 3);
  assert.equal(s.turns, 14);
  assert.equal(s.cost_usd, 1.375);
  assert.deepEqual(s.byRole.map((r) => [r.role, r.sessions]), [['builder', 2], ['proposer', 1]]);
  assert.deepEqual(s.byItem.map((i) => [i.item, i.toolCalls]), [['001', 1], ['?', 1]]);
  assert.deepEqual(s.byTool.map((t) => t.name), ['Glob', 'Grep', 'Read']);
});

test('summarizeUsage with project: exact and case-sensitive', () => {
  const s = summary('cookbook');
  assert.equal(s.sessions, 2);
  assert.equal(s.turns, 25);
  assert.equal(s.cost_usd, 2.5);
  assert.deepEqual(s.byRole.map((r) => r.role), ['builder', 'examiner']);
  assert.deepEqual(s.byItem.map((i) => [i.item, i.sessions, i.toolCalls]), [['cookbook:003', 2, 2]]);
  assert.deepEqual(s.byTool, [{ name: 'Bash', calls: 2 }]);
  assert.equal(summary('Cookbook').sessions, 1);
  assert.equal(summary('cook').sessions, 0);
});

test('unmatched project gives the empty summary', () => {
  assert.deepEqual(summary('nope'), summarizeUsage([], [], new Map(), 'nope'));
});

test('parseArgs handles --project <name>', () => {
  assert.equal(parseArgs(['--db', 'x']).project, undefined);
  assert.equal(parseArgs(['--db', 'x', '--project', 'cookbook']).project, 'cookbook');
  assert.throws(() => parseArgs(['--db', 'x', '--project']), /--project needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--project', '']), /needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--project', '--json']), /needs a value/);
});

test('renderText labels the project under the title', () => {
  const s = summarizeUsage([], [], new Map());
  assert.equal(renderText(s, 'cookbook').split('\n').slice(0, 2).join('|'), '# Usage|Project: cookbook');
  assert.ok(!renderText(s).includes('Project:'));
});

test('main (CLI): exit codes and output', () => {
  const f = fixture();
  const bad = run('--db', f, '--project');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--project needs a value/);
  assert.match(bad.stderr, /\[--project <name>\]/);
  const j = run('--db', f, '--project', 'cookbook', '--json');
  assert.equal(j.status, 0);
  const o = JSON.parse(j.stdout);
  assert.equal(o.project, 'cookbook');
  assert.equal(o.sessions, 2);
  const t = run('--db', f, '--project', 'cookbook');
  assert.match(t.stdout, /^# Usage\nProject: cookbook\n/);
  const n = JSON.parse(run('--db', f, '--json').stdout);
  assert.ok(!('project' in n));
  assert.ok(!run('--db', f).stdout.includes('Project:'));
  const none = run('--db', f, '--project', 'zzz', '--json');
  assert.equal(none.status, 0);
  assert.equal(JSON.parse(none.stdout).sessions, 0);
  assert.equal(run('--db', f, '--project', 'cookbook', '--since', '2999-01-01', '--json').status, 0);
});

function fixture2(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usagep2-')), 'factory.db');
  const db = new FactoryDb(file);
  const a = db.createJob('007', 1);
  const b = db.createJob('cookbook:001', 1);
  const c = db.createJob('cookbook:002', 1);
  db.event('agent_result', { role: 'builder', turns: 10, cost_usd: 1 }, a);
  db.event('agent_result', { role: 'builder', turns: 20, cost_usd: 2 }, b);
  db.event('agent_result', { role: 'examiner', turns: 5, cost_usd: 0.5 }, c);
  db.event('agent_result', { role: 'proposer', turns: 3, cost_usd: 0.25 }, null);
  db.event('tool', { name: 'Bash' }, b);
  db.close();
  return file;
}

test('projectOf from usage.ts', () => {
  assert.equal(projectOfUsage('cookbook:001'), 'cookbook');
  assert.equal(projectOfUsage('007'), 'factory');
  assert.equal(projectOfUsage('?'), 'factory');
});

test('--project cookbook, --project factory, unknown project', () => {
  const f = fixture2();
  const c = JSON.parse(run('--db', f, '--project', 'cookbook', '--json').stdout);
  assert.equal(c.sessions, 2);
  assert.equal(c.turns, 25);
  assert.equal(c.cost_usd, 2.5);
  assert.ok(!('projects' in c));
  const fa = JSON.parse(run('--db', f, '--project', 'factory', '--json').stdout);
  assert.equal(fa.sessions, 2);
  assert.equal(fa.cost_usd, 1.25);
  const u = run('--db', f, '--project', 'nope');
  assert.equal(u.status, 0);
  assert.ok(!u.stdout.includes('## By project'));
  assert.equal(run('--db', f, '--project', '--json').status, 2);
});

test('By project section in text and JSON', () => {
  const f = fixture2();
  const t = run('--db', f).stdout;
  assert.ok(t.endsWith('\n## By project\n| project | sessions | turns | cost_usd |\n|---|---|---|---|\n| cookbook | 2 | 25 | 2.5 |\n| factory | 2 | 13 | 1.25 |\n'));
  assert.deepEqual(JSON.parse(run('--db', f, '--json').stdout).projects, [
    { project: 'cookbook', sessions: 2, turns: 25, cost_usd: 2.5 },
    { project: 'factory', sessions: 2, turns: 13, cost_usd: 1.25 },
  ]);
});

test('all-factory data has no section; null job is factory', () => {
  const s = summarizeUsage([{ ts: 1, job_id: null, data: '{"turns":2,"cost_usd":1}' }], [], new Map());
  assert.deepEqual(s.projects, [{ project: 'factory', sessions: 1, turns: 2, cost_usd: 1 }]);
  assert.ok(!renderText(s).includes('## By project'));
  assert.deepEqual(summarizeUsage([], [], new Map()).projects, []);
});

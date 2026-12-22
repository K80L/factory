import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { summarizeUsage } from '../src/usage.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'usage.ts');

function tmpDb(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')), 'factory.db');
}

function run(...args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
}

/** Builds a database resembling the snapshot: two builder jobs, proposer/examiner sessions with no job. */
function fixture(t: TestContext): string {
  const file = tmpDb();
  const db = new FactoryDb(file);
  let now = Date.parse('2026-01-01T00:00:00Z');
  const clock = t.mock.method(Date, 'now', () => now);
  const at = (iso: string) => (now = Date.parse(iso));

  at('2026-01-01T10:00:00Z');
  const j1 = db.createJob('001', 1);
  db.event('tool', { name: 'Bash' }, j1);
  db.event('tool', { name: 'Read' }, j1);
  db.event('agent_result', { turns: 7, cost_usd: 0.5 }, j1); // old builder row, no role
  db.event('agent_result', { role: 'proposer', turns: 7, cost_usd: 0.3 }, null);

  at('2026-01-02T10:00:00Z');
  const j2 = db.createJob('002', 1);
  db.event('tool', { name: 'Bash' }, j2);
  db.event('tool', { name: 'Bash' }, j2);
  db.event('tool', { name: 'Edit' }, j2);
  db.event('tool', {}, j2);
  db.event('agent_result', { role: 'builder', turns: 24, cost_usd: 1.89 }, j2);
  db.event('agent_result', { role: 'examiner', turns: 9, cost_usd: 0.66 }, null);
  db.event('tool', { name: 'Grep' }, null);
  db.event('tool', { name: 'Bash' }, 999); // job that doesn't exist
  db.event('agent_result', { turns: 'x', cost_usd: null }, null); // no role, no job
  db.db.prepare("insert into events(ts, job_id, kind, data) values (?, ?, 'agent_result', 'not json')").run(now, j2);

  clock.mock.restore();
  db.close();
  return file;
}

const EMPTY = '{"sessions":0,"turns":0,"cost_usd":0,"byRole":[],"byItem":[],"byTool":[],"projects":[]}\n';

test('summarizeUsage normalises roles, items, tools and sorts', () => {
  const ev = (job_id: number | null, data: unknown) => ({ ts: 0, job_id, data: typeof data === 'string' ? data : JSON.stringify(data) });
  const s = summarizeUsage(
    [
      ev(1, { turns: 5, cost_usd: 1.00004 }),
      ev(null, { role: 'proposer', turns: 3, cost_usd: 1.00004 }),
      ev(null, { role: '', turns: Infinity, cost_usd: 'x' }),
      ev(7, 'garbage'),
      ev(2, { role: 'builder', turns: 8, cost_usd: 0.25 }),
    ],
    [ev(1, { name: 'Bash' }), ev(3, { name: 'Read' }), ev(null, { name: '' }), ev(7, null), ev(1, { name: 'Bash' })],
    new Map([[1, 'b'], [2, 'a'], [3, 'c']]),
  );
  assert.deepEqual(s, {
    sessions: 5,
    turns: 16,
    cost_usd: 2.2501,
    byRole: [
      { role: 'builder', sessions: 3, turns: 13, cost_usd: 1.25, maxTurns: 8 },
      { role: 'proposer', sessions: 1, turns: 3, cost_usd: 1, maxTurns: 3 },
      { role: 'unknown', sessions: 1, turns: 0, cost_usd: 0, maxTurns: 0 },
    ],
    byItem: [
      { item: 'b', sessions: 1, turns: 5, cost_usd: 1, toolCalls: 2 },
      { item: 'a', sessions: 1, turns: 8, cost_usd: 0.25, toolCalls: 0 },
      { item: '?', sessions: 1, turns: 0, cost_usd: 0, toolCalls: 1 },
      { item: 'c', sessions: 0, turns: 0, cost_usd: 0, toolCalls: 1 },
    ],
    byTool: [
      { name: 'Bash', calls: 2 },
      { name: 'Read', calls: 1 },
      { name: 'unknown', calls: 2 },
    ].sort((a, b) => b.calls - a.calls || (a.name < b.name ? -1 : 1)),
    projects: [{ project: 'factory', sessions: 5, turns: 16, cost_usd: 2.2501 }],
  });
});

test('summarizeUsage on nothing', () => {
  assert.equal(`${JSON.stringify(summarizeUsage([], [], new Map()))}\n`, EMPTY);
});

test('CLI --json over the whole log', (t) => {
  const file = fixture(t);
  const r = run('--json', '--db', file);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(r.stdout.endsWith('}\n'));
  assert.deepEqual(JSON.parse(r.stdout), {
    sessions: 6,
    turns: 47,
    cost_usd: 3.35,
    byRole: [
      { role: 'builder', sessions: 3, turns: 31, cost_usd: 2.39, maxTurns: 24 },
      { role: 'examiner', sessions: 1, turns: 9, cost_usd: 0.66, maxTurns: 9 },
      { role: 'proposer', sessions: 1, turns: 7, cost_usd: 0.3, maxTurns: 7 },
      { role: 'unknown', sessions: 1, turns: 0, cost_usd: 0, maxTurns: 0 },
    ],
    byItem: [
      { item: '002', sessions: 2, turns: 24, cost_usd: 1.89, toolCalls: 4 },
      { item: '001', sessions: 1, turns: 7, cost_usd: 0.5, toolCalls: 2 },
      { item: '?', sessions: 0, turns: 0, cost_usd: 0, toolCalls: 1 },
    ],
    byTool: [
      { name: 'Bash', calls: 4 },
      { name: 'Edit', calls: 1 },
      { name: 'Grep', calls: 1 },
      { name: 'Read', calls: 1 },
      { name: 'unknown', calls: 1 },
    ],
    projects: [{ project: 'factory', sessions: 6, turns: 47, cost_usd: 3.35 }],
  });
});

test('CLI text output with --since', (t) => {
  const file = fixture(t);
  const r = run('--since', '2026-01-02', '--db', file);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    [
      '# Usage',
      'Sessions: 4, turns: 33, cost: $2.55',
      '',
      '## By role',
      '| role | sessions | turns | max turns | cost |',
      '|---|---|---|---|---|',
      '| builder | 2 | 24 | 24 | $1.89 |',
      '| examiner | 1 | 9 | 9 | $0.66 |',
      '| unknown | 1 | 0 | 0 | $0.00 |',
      '',
      '## By item',
      '| item | sessions | turns | tool calls | cost |',
      '|---|---|---|---|---|',
      '| 002 | 2 | 24 | 4 | $1.89 |',
      '| ? | 0 | 0 | 1 | $0.00 |',
      '',
      '## By tool',
      '| tool | calls |',
      '|---|---|',
      '| Bash | 3 |',
      '| Edit | 1 |',
      '| Grep | 1 |',
      '| unknown | 1 |',
      '',
    ].join('\n'),
  );
  // An offset is honoured: 2026-01-02T06:00+01:00 is 05:00Z, still before the second batch.
  const j = JSON.parse(run('--db', file, '--since', '2026-01-02T06:00+01:00', '--json').stdout);
  assert.equal(j.sessions, 4);
  const later = run('--db', file, '--since', '2026-01-03', '--json');
  assert.equal(later.stdout, EMPTY);
});

test('CLI on an empty database, both formats', () => {
  const file = tmpDb();
  new FactoryDb(file).close();
  assert.equal(run('--db', file, '--json').stdout, EMPTY);
  const text = run('--db', file);
  assert.equal(text.status, 0);
  assert.equal(
    text.stdout,
    '# Usage\nSessions: 0, turns: 0, cost: $0.00\n\n## By role\n| role | sessions | turns | max turns | cost |\n|---|---|---|---|---|\n\n## By item\n| item | sessions | turns | tool calls | cost |\n|---|---|---|---|---|\n\n## By tool\n| tool | calls |\n|---|---|\n',
  );
});

test('CLI rejects bad input with exit 2 and no stdout', (t) => {
  const file = fixture(t);
  const cases: string[][] = [
    [],
    ['--json'],
    ['--db'],
    ['--db', ''],
    ['--db', '--json'],
    ['--db', file, '--since'],
    ['--db', file, '--since', ''],
    ['--db', file, '--since', '--json'],
    ['--db', file, '--since', '2026-02-30'],
    ['--db', file, '--since', 'yesterday'],
    ['--db', file, '--bogus'],
    ['--db', file, 'extra'],
    ['--db', path.join(path.dirname(file), 'missing.db')],
    ['--db', path.dirname(file)],
  ];
  for (const args of cases) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.notEqual(r.stderr, '', args.join(' '));
  }
});

test('CLI leaves the database unchanged', (t) => {
  const file = fixture(t);
  const before = fs.readFileSync(file);
  assert.equal(run('--db', file).status, 0);
  assert.equal(run('--db', file, '--json', '--since', '2026-01-01').status, 0);
  assert.deepEqual(fs.readFileSync(file), before);
});

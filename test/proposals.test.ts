import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { EventRow } from '../kernel/db.ts';
import { cell, summarizeProposals } from '../src/proposals.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'proposals.ts');

type Ev = [kind: string, data: unknown, ts: string, jobId?: number | null];

function fixture(t: TestContext, events: Ev[]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proposals-')), 'factory.db');
  const db = new FactoryDb(file);
  for (const [kind, data, ts, jobId = null] of events) {
    const at = Date.parse(ts);
    const clock = t.mock.method(Date, 'now', () => at);
    db.event(kind, data, jobId);
    clock.mock.restore();
  }
  db.close();
  return file;
}

function readEvents(file: string): EventRow[] {
  const db = new FactoryDb(file, { readOnly: true });
  try {
    return db.recentEvents(1000).reverse();
  } finally {
    db.close();
  }
}

function run(...args: string[]) {
  const env = { ...process.env, TZ: 'America/New_York' };
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8', env });
}

const FUNNEL: Ev[] = [
  // 1. accepted on the first round
  ['proposal', { outcome: 'proposed', id: '003', title: 'Failure causes', rationale: 'r' }, '2026-12-10T10:00Z'],
  ['exam', { id: '003', round: 1, ok: true, tests: 4 }, '2026-12-10T10:05Z'],
  ['item_added', { id: '003', title: 'Failure causes', source: 'factory' }, '2026-12-10T10:06Z'],
  // 2. skip
  ['proposal', { outcome: 'skip', rationale: 'nothing worth doing' }, '2026-12-11T10:00Z'],
  // 3. rejected after two failed rounds
  ['proposal', { outcome: 'proposed', id: '004', title: 'Bad idea', rationale: 'r' }, '2026-12-12T10:00Z'],
  ['exam', { id: '004', round: 1, ok: false, tests: 3, fail: 0, reason: 'checks pass on main' }, '2026-12-12T10:05Z'],
  ['exam', { id: '004', round: 2, tests: 3, fail: 1, reason: 'still weak' }, '2026-12-12T10:10Z'],
  ['proposal', { outcome: 'rejected', id: '004', reason: 'examiner could not write red checks' }, '2026-12-12T10:11Z'],
  // strengthen exam during a build
  ['exam', { id: '003', round: 'strengthen', ok: true }, '2026-12-12T11:00Z', 7],
  // 4. invalid
  ['proposal', { outcome: 'invalid', errors: ['missing Contract', 'title too long'], title: 'Oops' }, '2026-12-13T10:00Z'],
  // stray events that match nothing
  ['exam', { id: '999', round: 1, ok: false }, '2026-12-13T10:01Z'],
  ['item_added', { id: '999', title: 'x', source: 'human' }, '2026-12-13T10:02Z'],
  // 5. reused id 004 after its rejection, accepted after a failed then passing round
  ['proposal', { outcome: 'proposed', id: '004', title: 'Better idea', rationale: 'r' }, '2026-12-14T10:00Z'],
  ['exam', { id: '004', round: 1, ok: false, tests: 2, fail: 0, reason: 'weak' }, '2026-12-14T10:05Z'],
  ['exam', { id: '004', round: 2, ok: true, tests: 2, fail: 2 }, '2026-12-14T10:10Z'],
  ['item_added', { id: '004', title: 'Better idea', source: 'factory' }, '2026-12-14T10:11Z'],
  ['exam', { id: '004', round: 'strengthen', ok: false }, '2026-12-14T12:00Z', 9],
  // 6. pending
  ['proposal', { outcome: 'proposed', id: '005', title: 'Waiting', rationale: 'r' }, '2026-12-15T10:00Z'],
  ['exam', { id: '005', round: 1, ok: true }, '2026-12-15T10:05Z'],
];

test('summarizeProposals groups every outcome', (t) => {
  const events = readEvents(fixture(t, FUNNEL));
  const s = summarizeProposals([...events].reverse());
  assert.equal(s.total, 6);
  assert.deepEqual(s.outcomes, { accepted: 2, rejected: 1, invalid: 1, skip: 1, pending: 1 });
  assert.deepEqual(s.examRounds, { total: 6, ok: 3, failed: 3 });
  assert.deepEqual(s.firstRound, { passed: 2, of: 4 });
  assert.deepEqual(s.strengthen, { runs: 2, ok: 1 });
  assert.deepEqual(
    s.proposals.map((p) => [p.outcome, p.id, p.title, p.rounds, p.reason]),
    [
      ['accepted', '003', 'Failure causes', 1, null],
      ['skip', null, null, 0, 'nothing worth doing'],
      ['rejected', '004', 'Bad idea', 2, 'examiner could not write red checks'],
      ['invalid', null, 'Oops', 0, 'missing Contract; title too long'],
      ['accepted', '004', 'Better idea', 2, null],
      ['pending', '005', 'Waiting', 1, null],
    ],
  );
  assert.equal(s.proposals[0].ts, Date.parse('2026-12-10T10:00Z'));
  assert.deepEqual(s.proposals[2].exams, [
    { round: 1, ok: false, tests: 3, fail: 0, reason: 'checks pass on main' },
    { round: 2, ok: false, tests: 3, fail: 1, reason: 'still weak' },
  ]);
  assert.deepEqual(s.proposals[0].exams, [{ round: 1, ok: true, tests: 4, fail: null, reason: null }]);
});

test('summarizeProposals treats bad JSON as {} and handles no events', () => {
  const bad: EventRow[] = [{ id: 1, ts: 5, job_id: null, kind: 'proposal', data: 'not json' }];
  const s = summarizeProposals(bad);
  assert.equal(s.total, 0);
  const empty = summarizeProposals([]);
  assert.deepEqual(empty, {
    total: 0,
    outcomes: { accepted: 0, rejected: 0, invalid: 0, skip: 0, pending: 0 },
    examRounds: { total: 0, ok: 0, failed: 0 },
    firstRound: { passed: 0, of: 0 },
    strengthen: { runs: 0, ok: 0 },
    proposals: [],
  });
});

test('CLI --json matches summarizeProposals', (t) => {
  const file = fixture(t, FUNNEL);
  const r = run('--json', '--db', file);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), summarizeProposals(readEvents(file)));
});

test('CLI text output', (t) => {
  const file = fixture(t, FUNNEL);
  const r = run('--db', file);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    [
      'Proposals: 6 (accepted 2, rejected 1, invalid 1, skip 1, pending 1)',
      'Exam rounds: 6 (ok 3, failed 3); first round passed: 2 of 4',
      'Strengthen runs: 2 (ok 1)',
      '',
      '| time | outcome | id | title | rounds | reason |',
      '|---|---|---|---|---|---|',
      '| 2026-12-10T10:00Z | accepted | 003 | Failure causes | 1 | - |',
      '| 2026-12-11T10:00Z | skip | - | - | 0 | nothing worth doing |',
      '| 2026-12-12T10:00Z | rejected | 004 | Bad idea | 2 | examiner could not write red checks |',
      '| 2026-12-13T10:00Z | invalid | - | Oops | 0 | missing Contract; title too long |',
      '| 2026-12-14T10:00Z | accepted | 004 | Better idea | 2 | - |',
      '| 2026-12-15T10:00Z | pending | 005 | Waiting | 1 | - |',
      '',
      '## Failed exam rounds',
      '| id | round | tests | fail | reason |',
      '|---|---|---|---|---|',
      '| 004 | 1 | 3 | 0 | checks pass on main |',
      '| 004 | 2 | 3 | 1 | still weak |',
      '| 004 | 1 | 2 | 0 | weak |',
      '',
    ].join('\n'),
  );
});

test('CLI --since keeps proposals opened on or after the date', (t) => {
  const file = fixture(t, FUNNEL);
  const r = run('--db', file, '--json', '--since', '2026-12-14');
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.equal(s.total, 2);
  assert.deepEqual(s.outcomes, { accepted: 1, rejected: 0, invalid: 0, skip: 0, pending: 1 });
  assert.deepEqual(s.examRounds, { total: 3, ok: 2, failed: 1 });
  assert.deepEqual(s.firstRound, { passed: 1, of: 2 });
  assert.deepEqual(s.strengthen, { runs: 1, ok: 0 });

  const late = JSON.parse(run('--db', file, '--json', '--since', '2026-12-14T10:01').stdout);
  assert.equal(late.total, 1);
  const zoned = JSON.parse(run('--db', file, '--json', '--since', '2026-12-14T05:00-05:00').stdout);
  assert.equal(zoned.total, 2);
});

test('CLI with no proposals prints only the header', (t) => {
  const file = fixture(t, [['job_start', { item: '001' }, '2026-12-10T10:00Z']]);
  const r = run('--db', file);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    'Proposals: 0 (accepted 0, rejected 0, invalid 0, skip 0, pending 0)\n' +
      'Exam rounds: 0 (ok 0, failed 0); first round passed: 0 of 0\n' +
      'Strengthen runs: 0 (ok 0)\n\n' +
      '| time | outcome | id | title | rounds | reason |\n|---|---|---|---|---|---|\n',
  );
});

test('cells escape pipes, flatten newlines and truncate', (t) => {
  assert.equal(cell(null), '-');
  assert.equal(cell('a|b\nc'), 'a\\|b c');
  assert.equal(cell('x'.repeat(120)), 'x'.repeat(120));
  assert.equal(cell('x'.repeat(121)), `${'x'.repeat(117)}...`);
  const long = 'y'.repeat(200);
  const file = fixture(t, [
    ['proposal', { outcome: 'proposed', id: '006', title: 'A | B\nC', rationale: 'r' }, '2026-12-10T10:00Z'],
    ['exam', { id: '006', round: 1, ok: false, reason: long }, '2026-12-10T10:01Z'],
  ]);
  const r = run('--db', file);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\| 2026-12-10T10:00Z \| pending \| 006 \| A \\\| B C \| 1 \| - \|/);
  assert.ok(r.stdout.includes(`| 006 | 1 | - | - | ${'y'.repeat(117)}... |`));
});

test('CLI exits 2 on bad input', (t) => {
  const file = fixture(t, FUNNEL);
  const cases: string[][] = [
    [],
    ['--json'],
    ['--db'],
    ['--db', path.join(os.tmpdir(), 'no-such-dir-proposals', 'x.db')],
    ['--db', file, '--since'],
    ['--db', file, '--since', '2026-02-30'],
    ['--db', file, '--since', 'yesterday'],
    ['--db', file, '--bogus'],
    ['--db', file, 'extra'],
  ];
  for (const args of cases) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.notEqual(r.stderr, '', args.join(' '));
  }
});

test('CLI does not modify the database', (t) => {
  const file = fixture(t, FUNNEL);
  const before = fs.readFileSync(file);
  assert.equal(run('--db', file).status, 0);
  assert.equal(run('--db', file, '--json').status, 0);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(readEvents(file).length, FUNNEL.length);
});

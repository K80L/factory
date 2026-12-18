import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { describeMutant } from '../kernel/mutate.ts';
import { parseSurvivor, summarizeCalibration } from '../src/calibration.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'calibration.ts');

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'calibration-'));
}

function run(...args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
}

const S_STRING = "src/dashboard/server.ts:12  'duplicate-id' → 'duplicate-id_'   in: throw new Error('duplicate-id');";
const S_OP = 'src/report.ts:40  ?? → ||   in: const x = a ?? b;';
const S_BOOL = 'src/usage.ts:150  true → false   in: new FactoryDb(file, { readOnly: true });';
const S_NUM = 'src/report.ts:7  60 → 61   in: const m = 60;';

/** Two jobs: 002 scored low then was strengthened (round 2); 004 passed; one event without a job. */
function fixture(t: TestContext): string {
  const file = path.join(tmpDir(), 'factory.db');
  const db = new FactoryDb(file);
  let now = 0;
  const clock = t.mock.method(Date, 'now', () => now);
  const at = (iso: string) => (now = Date.parse(iso));

  at('2026-01-01T10:00:00Z');
  const j1 = db.createJob('002', 1);
  db.event('calibration', { item: '002', source: 'human', score: 1 / 3, killed: 10, total: 30, baselineOk: true, survivors: [S_STRING, S_STRING, S_OP, 'garbage'] }, j1);
  db.event('job_start', { item: '002' }, j1);
  at('2026-01-01T11:00:00Z');
  db.event('calibration', { item: '002', source: 'human', score: 0.75, killed: 15, total: 20, survivors: [S_STRING] }, j1);

  at('2026-01-03T10:00:00Z');
  const j2 = db.createJob('004', 1);
  db.event('calibration', { item: '004', source: 'factory', killed: 9, total: 10, baselineOk: false, survivors: [S_BOOL, S_NUM, 5] }, j2);
  db.event('calibration', { item: '005', score: 0.7, killed: 7, total: 10, survivors: [S_OP] }, null);

  clock.mock.restore();
  db.close();
  return file;
}

const EMPTY_JSON = '{"min":0.7,"runs":[],"summary":{"runs":0,"below":0,"meanScore":0,"killed":0,"total":0},"byKind":[],"byFile":[]}\n';

test('parseSurvivor classifies each kind', () => {
  assert.deepEqual(parseSurvivor(S_STRING), {
    file: 'src/dashboard/server.ts', line: 12, from: "'duplicate-id'", to: "'duplicate-id_'", kind: 'string',
    code: "throw new Error('duplicate-id');",
  });
  assert.equal(parseSurvivor(S_OP).kind, 'operator');
  assert.equal(parseSurvivor(S_OP).from, '??');
  assert.equal(parseSurvivor(S_OP).to, '||');
  assert.equal(parseSurvivor(S_BOOL).kind, 'boolean');
  assert.equal(parseSurvivor('a.ts:1  false → true   in: x').kind, 'boolean');
  assert.equal(parseSurvivor(S_NUM).kind, 'number');
  assert.equal(parseSurvivor(S_NUM).line, 7);
  assert.equal(parseSurvivor('a.ts:1  "x" → "x_"   in: y').kind, 'string');
  assert.equal(parseSurvivor('a.ts:1  `x` → `x_`   in: y').kind, 'string');
  assert.equal(parseSurvivor('a.ts:1  1.5 → 2.5   in: y').kind, 'operator');
  assert.equal(parseSurvivor('a.ts:3  === → !==   in: ').code, '');
});

test('parseSurvivor handles unparseable strings', () => {
  assert.deepEqual(parseSurvivor('garbage'), { file: '?', line: 0, from: '', to: '', kind: 'unparsed', code: 'garbage' });
  assert.equal(parseSurvivor('a.ts:1 x → y in: z').kind, 'unparsed');
});

test('parseSurvivor reads the real describeMutant format', () => {
  const src = "const a = 1;\nif (x === 'ok') return true;\n";
  const text = describeMutant({ file: 'src/x.ts', line: 2, from: " 'ok' ", to: "'ok_'" } as never, src);
  const s = parseSurvivor(text);
  assert.equal(s.file, 'src/x.ts');
  assert.equal(s.line, 2);
  assert.equal(s.from, "'ok'");
  assert.equal(s.to, "'ok_'");
  assert.equal(s.kind, 'string');
  assert.equal(s.code, "if (x === 'ok') return true;");
});

test('summarizeCalibration numbers rounds and applies defaults', () => {
  const r = summarizeCalibration([
    { id: 1, ts: 0, job_id: 5, data: JSON.stringify({ item: 'A', score: 0.5, killed: 1, total: 2 }) },
    { id: 2, ts: 0, job_id: null, data: 'not json' },
    { id: 3, ts: 0, job_id: 5, data: JSON.stringify({ item: '', source: '', killed: 3, total: 4, baselineOk: 0, survivors: 'x' }) },
    { id: 4, ts: 0, job_id: null, data: JSON.stringify({ score: 'high', killed: 'x', total: null, baselineOk: false, survivors: [1, null, S_OP] }) },
    { id: 5, ts: 0, job_id: 6, data: JSON.stringify([1, 2]) },
    { id: 6, ts: 0, job_id: 5, data: JSON.stringify({ score: Infinity, killed: 0, total: 3 }) },
  ], 0.7);
  assert.deepEqual(r.runs.map((x) => x.round), [1, 1, 2, 1, 1, 3]);
  assert.deepEqual(r.runs[1], {
    id: 2, job: null, item: '?', source: 'unknown', round: 1, score: 0, killed: 0, total: 0, baselineOk: true, below: true, survivors: 0,
  });
  assert.equal(r.runs[2].item, '?');
  assert.equal(r.runs[2].source, 'unknown');
  assert.equal(r.runs[2].score, 0.75);
  assert.equal(r.runs[2].baselineOk, true);
  assert.equal(r.runs[2].survivors, 0);
  assert.equal(r.runs[3].baselineOk, false);
  assert.equal(r.runs[3].score, 0);
  assert.equal(r.runs[3].survivors, 1);
  assert.equal(r.runs[5].score, 0);
  assert.deepEqual(r.byKind, [{ kind: 'operator', survivors: 1 }]);
  assert.deepEqual(r.byFile, [{ file: 'src/report.ts', survivors: 1, items: ['?'] }]);
  assert.deepEqual(r.summary, { runs: 6, below: 5, meanScore: round4((0.5 + 0.75) / 6), killed: 4, total: 9 });
});

function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

test('summarizeCalibration compares the unrounded score with min', () => {
  const r = summarizeCalibration([{ id: 1, ts: 0, job_id: null, data: JSON.stringify({ score: 0.69999 }) }], 0.7);
  assert.equal(r.runs[0].score, 0.7);
  assert.equal(r.runs[0].below, true);
  assert.equal(summarizeCalibration([{ id: 1, ts: 0, job_id: null, data: '{"score":0.7}' }], 0.7).runs[0].below, false);
});

test('summarizeCalibration sorts byKind and byFile with ties by name', () => {
  const r = summarizeCalibration([
    { id: 1, ts: 0, job_id: 1, data: JSON.stringify({ item: 'b', survivors: ['z.ts:1  a → b   in: c', 'B.ts:1  1 → 2   in: c', 'x'] }) },
    { id: 2, ts: 0, job_id: 2, data: JSON.stringify({ item: 'a', survivors: ['z.ts:2  true → false   in: c', 'B.ts:1  1 → 2   in: c', 'a.ts:1  1 → 2   in: c'] }) },
  ], 0.7);
  assert.deepEqual(r.byKind, [
    { kind: 'number', survivors: 3 },
    { kind: 'boolean', survivors: 1 },
    { kind: 'operator', survivors: 1 },
    { kind: 'unparsed', survivors: 1 },
  ]);
  assert.deepEqual(r.byFile, [
    { file: 'B.ts', survivors: 2, items: ['a', 'b'] },
    { file: 'z.ts', survivors: 2, items: ['a', 'b'] },
    { file: 'a.ts', survivors: 1, items: ['a'] },
  ]);
});

test('CLI --json on the fixture', (t) => {
  const file = fixture(t);
  const res = run('--json', '--db', file);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.ok(res.stdout.endsWith('}\n'));
  assert.equal(res.stdout.split('\n').length, 2);
  const r = JSON.parse(res.stdout);
  assert.equal(r.min, 0.7);
  assert.deepEqual(r.runs, [
    { id: 1, job: 1, item: '002', source: 'human', round: 1, score: 0.3333, killed: 10, total: 30, baselineOk: true, below: true, survivors: 4 },
    { id: 3, job: 1, item: '002', source: 'human', round: 2, score: 0.75, killed: 15, total: 20, baselineOk: true, below: false, survivors: 1 },
    { id: 4, job: 2, item: '004', source: 'factory', round: 1, score: 0.9, killed: 9, total: 10, baselineOk: false, below: false, survivors: 2 },
    { id: 5, job: null, item: '005', source: 'unknown', round: 1, score: 0.7, killed: 7, total: 10, baselineOk: true, below: false, survivors: 1 },
  ]);
  assert.deepEqual(r.summary, { runs: 4, below: 1, meanScore: round4((1 / 3 + 0.75 + 0.9 + 0.7) / 4), killed: 41, total: 70 });
  assert.deepEqual(r.byKind, [
    { kind: 'string', survivors: 3 },
    { kind: 'operator', survivors: 2 },
    { kind: 'boolean', survivors: 1 },
    { kind: 'number', survivors: 1 },
    { kind: 'unparsed', survivors: 1 },
  ]);
  assert.deepEqual(r.byFile, [
    { file: 'src/dashboard/server.ts', survivors: 3, items: ['002'] },
    { file: 'src/report.ts', survivors: 3, items: ['002', '004', '005'] },
    { file: 'src/usage.ts', survivors: 1, items: ['004'] },
  ]);
});

test('CLI --min changes below', (t) => {
  const file = fixture(t);
  const r = JSON.parse(run('--db', file, '--min', '0.8', '--json').stdout);
  assert.equal(r.min, 0.8);
  assert.deepEqual(r.runs.map((x: { below: boolean }) => x.below), [true, true, false, true]);
  assert.equal(r.summary.below, 3);
  assert.equal(JSON.parse(run('--min', '0', '--db', file, '--json').stdout).summary.below, 0);
  assert.equal(JSON.parse(run('--min', '1', '--db', file, '--json').stdout).summary.below, 4);
});

test('CLI --since filters by event time', (t) => {
  const file = fixture(t);
  const r = JSON.parse(run('--db', file, '--since', '2026-01-02', '--json').stdout);
  assert.deepEqual(r.runs.map((x: { id: number }) => x.id), [4, 5]);
  assert.equal(r.summary.killed, 16);
  const r2 = JSON.parse(run('--db', file, '--since', '2026-01-01T11:00Z', '--json').stdout);
  assert.deepEqual(r2.runs.map((x: { id: number }) => x.id), [3, 4, 5]);
  assert.equal(run('--db', file, '--since', '2027-01-01', '--json').stdout, EMPTY_JSON);
});

test('CLI text output', (t) => {
  const file = fixture(t);
  const res = run('--db', file);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, [
    '# Calibration',
    'Runs: 4, below 0.7: 1, mean score: 67%, caught 41/70',
    '',
    '## Runs',
    '| event | job | item | source | round | score | caught | baseline | below |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 1 | 002 | human | 1 | 33% | 10/30 | ok | yes |',
    '| 3 | 1 | 002 | human | 2 | 75% | 15/20 | ok | no |',
    '| 4 | 2 | 004 | factory | 1 | 90% | 9/10 | FAILED | no |',
    '| 5 | - | 005 | unknown | 1 | 70% | 7/10 | ok | no |',
    '',
    '## Survivors by kind',
    '| kind | survivors |',
    '|---|---|',
    '| string | 3 |',
    '| operator | 2 |',
    '| boolean | 1 |',
    '| number | 1 |',
    '| unparsed | 1 |',
    '',
    '## Survivors by file',
    '| file | survivors | items |',
    '|---|---|---|',
    '| src/dashboard/server.ts | 3 | 002 |',
    '| src/report.ts | 3 | 002, 004, 005 |',
    '| src/usage.ts | 1 | 004 |',
    '',
  ].join('\n'));
});

test('CLI on an empty database', () => {
  const file = path.join(tmpDir(), 'factory.db');
  new FactoryDb(file).close();
  assert.equal(run('--db', file, '--json').stdout, EMPTY_JSON);
  assert.equal(run('--db', file, '--json', '--min', '0.5').stdout, EMPTY_JSON.replace('0.7', '0.5'));
  const text = run('--db', file);
  assert.equal(text.status, 0);
  assert.equal(text.stdout, [
    '# Calibration',
    'Runs: 0, below 0.7: 0, mean score: 0%, caught 0/0',
    '', '## Runs', '| event | job | item | source | round | score | caught | baseline | below |', '|---|---|---|---|---|---|---|---|---|',
    '', '## Survivors by kind', '| kind | survivors |', '|---|---|',
    '', '## Survivors by file', '| file | survivors | items |', '|---|---|---|',
    '',
  ].join('\n'));
  const blank = path.join(tmpDir(), 'blank.db');
  fs.writeFileSync(blank, '');
  assert.equal(run('--db', blank, '--json').stdout, EMPTY_JSON);
});

test('CLI bad input exits 2 with nothing on stdout', (t) => {
  const file = fixture(t);
  const dir = tmpDir();
  const cases: string[][] = [
    [],
    ['--json'],
    ['--db', file, '--bogus'],
    ['--db', file, 'extra'],
    ['--db'],
    ['--db', ''],
    ['--db', '--json'],
    ['--db', path.join(dir, 'missing.db')],
    ['--db', dir],
    ['--db', file, '--since'],
    ['--db', file, '--since', ''],
    ['--db', file, '--since', '--json'],
    ['--db', file, '--since', 'yesterday'],
    ['--db', file, '--since', '2026-02-30'],
    ['--db', file, '--min'],
    ['--db', file, '--min', ''],
    ['--db', file, '--min', '--json'],
    ['--db', file, '--min', 'abc'],
    ['--db', file, '--min', '1.5'],
    ['--db', file, '--min', '-0.1'],
    ['--db', file, '--min', 'Infinity'],
    ['--db', file, '--min', 'NaN'],
    ['--db', file, '--min', ' '],
  ];
  for (const args of cases) {
    const res = run(...args);
    assert.equal(res.status, 2, `args ${JSON.stringify(args)}`);
    assert.equal(res.stdout, '', `args ${JSON.stringify(args)}`);
    assert.ok(res.stderr.length > 0, `args ${JSON.stringify(args)}`);
  }
});

test('CLI never writes to the database', (t) => {
  const file = fixture(t);
  const before = fs.readFileSync(file);
  assert.equal(run('--db', file).status, 0);
  assert.equal(run('--db', file, '--json', '--since', '2026-01-01', '--min', '0.5').status, 0);
  assert.deepEqual(fs.readFileSync(file), before);
  // Rows are unchanged too (a read-only open may still create SQLite's -wal/-shm sidecars).
  const db = new FactoryDb(file, { readOnly: true });
  assert.equal(db.countEvents('calibration', 0), 4);
  db.close();
});

test('importing the module does not run the CLI', async () => {
  const mod = await import('../src/calibration.ts');
  assert.equal(typeof mod.summarizeCalibration, 'function');
});

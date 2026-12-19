import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { survivorLessons } from '../src/engine/lessons.ts';
import { parseSurvivor } from '../src/calibration.ts';
import type { CalibrationRow } from '../src/calibration.ts';
import { FactoryDb } from '../kernel/db.ts';
import { answer } from '../src/engine/main.ts';

const MAIN = path.join(import.meta.dirname, '..', 'src', 'engine', 'main.ts');
const sv = (file: string, line: number, from: string, to: string, code: string) => `${file}:${line}  ${from} → ${to}   in: ${code}`;
const row = (id: number, item: unknown, survivors: unknown): CalibrationRow => ({ id, ts: id, job_id: id, data: JSON.stringify({ item, survivors }) });
const lines = (s: string) => s.split('\n');

test('empty and all-filtered give an empty string', () => {
  assert.equal(survivorLessons([]), '');
  const r = row(1, '001', ['garbage', 5, sv('a.ts', 1, "'a'", "'a_'", '  export type X = "a"'), sv('a.ts', 2, "'a'", "'b'", 'import x from "a"'), sv('a.ts', 3, "'a'", "'b'", 'interface Q { k: "a" }')]);
  assert.equal(survivorLessons([r]), '');
});

test('kinds sort by count then name; header and examples', () => {
  const out = survivorLessons([
    row(1, '001', [sv('a.ts', 1, '===', '!==', 'x === y'), sv('a.ts', 2, '5', '6', 'n = 5'), sv('a.ts', 3, 'true', 'false', 'f = true'), sv('a.ts', 4, '>=', '>', 'a >= b')]),
  ]);
  const l = lines(out);
  assert.equal(l[0], '# Bugs earlier checks missed');
  assert.equal(l.filter((x) => x.startsWith('Kinds: ')).length, 1);
  assert.ok(l.includes('Kinds: operator 2, boolean 1, number 1'));
  assert.ok(l.includes('- 001 a.ts:1 `===` → `!==` in: x === y'));
});

test('newest first, limit, row order kept inside a row', () => {
  const rows = [
    row(1, 'old', [sv('o.ts', 1, '<', '<=', 'a < b')]),
    row(2, 'mid', [sv('m.ts', 1, '<', '<=', 'a < b'), sv('m.ts', 2, '>', '>=', 'a > b')]),
    row(3, 'new', [sv('n.ts', 1, '<', '<=', 'a < b')]),
  ];
  const copy = JSON.stringify(rows);
  const ex = lines(survivorLessons(rows, 3)).filter((x) => x.startsWith('- '));
  assert.deepEqual(ex.map((x) => x.split(' ')[1]), ['new', 'mid', 'mid']);
  assert.match(ex[1], /m\.ts:1/);
  assert.equal(lines(survivorLessons(rows)).filter((x) => x.startsWith('- ')).length, 4);
  assert.equal(JSON.stringify(rows), copy);
  assert.equal(survivorLessons(rows), survivorLessons(rows));
  assert.ok(lines(survivorLessons(rows, 1)).includes('Kinds: operator 4'));
});

test('160-character truncation boundary', () => {
  const c160 = 'a'.repeat(160);
  const a = survivorLessons([row(1, 'i', [sv('a.ts', 1, '<', '>', c160)])]);
  assert.ok(a.endsWith(`in: ${c160}`));
  const b = survivorLessons([row(1, 'i', [sv('a.ts', 1, '<', '>', c160 + 'b')])]);
  assert.ok(b.endsWith(`in: ${c160}…`));
});

test('bad JSON rows are skipped and a missing item shows ?', () => {
  const rows: CalibrationRow[] = [
    { id: 1, ts: 1, job_id: 1, data: '{nope' },
    { id: 2, ts: 2, job_id: 1, data: '{"item":"x"}' },
    row(3, undefined, [sv('a.ts', 1, '<', '>', 'a < b')]),
    row(4, 7, [sv('a.ts', 2, '<', '>', 'a < b')]),
  ];
  const ex = lines(survivorLessons(rows)).filter((x) => x.startsWith('- '));
  assert.equal(ex.length, 2);
  assert.ok(ex.every((x) => x.startsWith('- ? ')));
});

test('local parsing agrees with parseSurvivor', () => {
  const s = parseSurvivor(sv('src/x.ts', 12, '"a"', '"b"', 'k = "a"'));
  const out = survivorLessons([row(1, 'i', [sv('src/x.ts', 12, '"a"', '"b"', 'k = "a"')])]);
  assert.ok(out.includes(`- i ${s.file}:${s.line} \`${s.from}\` → \`${s.to}\` in: ${s.code}`));
  assert.ok(out.includes(`Kinds: ${s.kind} 1`));
});

test('answer: lessons go after item text and before feedback; other ops unchanged', () => {
  const req = { op: 'examiner', itemText: 'ITEMTEXT', outPath: '.exam/o.ts', feedback: 'FB' };
  const base = answer(req).prompt;
  const calibration = [row(1, 'i', [sv('a.ts', 1, '<', '>', 'a < b')])];
  assert.equal(answer(req, { calibration: [] }).prompt, base);
  const p = answer(req, { calibration }).prompt;
  const i = p.indexOf('# Bugs earlier checks missed');
  assert.ok(i > p.indexOf('ITEMTEXT') && i < p.indexOf('FB'));
  assert.equal(p.split('# Bugs earlier checks missed').length, 2);
  assert.ok(p.includes('.exam/o.ts'));
  const b = { op: 'builder', item: { id: '1', title: 't', body: 'b' } };
  assert.equal(answer(b, { calibration }).prompt, answer(b).prompt);
});

test('CLI reads calibration from FACTORY_DB; bad DB path still exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lessons-'));
  const file = path.join(dir, 'f.db');
  const db = new FactoryDb(file);
  db.event('calibration', { item: '009', survivors: [sv('src/a.ts', 3, '>=', '>', 'if (n >= 3) return')], score: 0.5, killed: 1, total: 2 });
  db.close();
  const req = JSON.stringify({ op: 'examiner', itemText: 'T', outPath: '.exam/o.ts' });
  const run = (env: Record<string, string>) => spawnSync(process.execPath, [MAIN], { input: req, encoding: 'utf8', env: { ...process.env, FACTORY_ROOT: '', ...env } });
  const ok = run({ FACTORY_DB: file });
  assert.equal(ok.status, 0, ok.stderr);
  const prompt = JSON.parse(ok.stdout).prompt;
  assert.match(prompt, /# Bugs earlier checks missed/);
  assert.match(prompt, /- 009 src\/a\.ts:3/);
  for (const env of [{ FACTORY_DB: path.join(dir, 'missing.db') }, { FACTORY_DB: '' }]) {
    const r = run(env);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(JSON.parse(r.stdout).prompt, /Bugs earlier checks missed/);
    assert.match(JSON.parse(r.stdout).prompt, /\.exam\/o\.ts/);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

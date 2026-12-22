import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hotFiles } from '../src/engine/hot-files.ts';
import { answer } from '../src/engine/main.ts';

const H = '# Files where earlier items got stuck';
const it = (id: string, status: string, text: string) => ({ id, status, text });

test('no hot file gives the empty string', () => {
  assert.equal(hotFiles([]), '');
  assert.equal(hotFiles([it('1', 'stuck', 'src/a.ts'), it('2', 'done', 'src/a.ts')]), '');
  assert.equal(hotFiles([it('1', 'open', 'src/a.ts'), it('2', 'open', 'src/a.ts')]), '');
  assert.equal(hotFiles(null as any), '');
});

test('a file with 2 stuck items', () => {
  const out = hotFiles([it('2', 'stuck', 'edit src/a.ts.'), it('1', 'parked', 'see src/a.ts, ok')]);
  const lines = out.split('\n');
  assert.equal(lines[0], H);
  assert.equal(lines[1], '- src/a.ts: 2 stuck or parked (1, 2), 0 done');
  assert.equal(lines.length, 3);
  assert.ok(lines[2].includes('touch a different file'));
  assert.ok(lines[2].includes('smaller'));
});

test('sorted by count desc then path asc', () => {
  const out = hotFiles([
    it('1', 'stuck', 'src/b.ts src/a.ts src/c.ts'),
    it('2', 'stuck', 'src/b.ts src/a.ts src/c.ts'),
    it('3', 'parked', 'src/c.ts'),
  ]);
  const bullets = out.split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(bullets.map((b) => b.split(':')[0]), ['- src/c.ts', '- src/a.ts', '- src/b.ts']);
});

test('done list, sorted ids', () => {
  const out = hotFiles([
    it('1', 'stuck', 'src/a.ts'),
    it('2', 'stuck', 'src/a.ts'),
    it('9', 'done', 'src/a.ts'),
    it('4', 'done', 'src/a.ts'),
    it('5', 'done', 'src/other.ts'),
  ]);
  assert.ok(out.includes('- src/a.ts: 2 stuck or parked (1, 2), 2 done (4, 9)'));
  assert.ok(!out.includes('other.ts'));
});

test('an item counts once per file', () => {
  assert.equal(hotFiles([it('1', 'stuck', 'src/a.ts src/a.ts, src/a.ts.')]), '');
  assert.ok(hotFiles([it('1', 'stuck', 'src/a.ts'), it('2', 'stuck', 'src/a.ts')]).includes('2 stuck'));
});

test('malformed entries are skipped', () => {
  const bad: any[] = [null, 5, 'x', {}, { id: '1', status: 1, text: 'src/a.ts' }, { id: '1', status: 'stuck' }, { id: '1', status: 'stuck', text: 3 }];
  assert.equal(hotFiles([...bad, it('2', 'stuck', 'src/a.ts')]), '');
  assert.ok(hotFiles([...bad, it('2', 'stuck', 'src/a.ts'), it('3', 'stuck', 'src/a.ts')]).startsWith(H));
});

test('answer adds the block once for the proposer', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hot-'));
  mkdirSync(path.join(root, 'backlog'));
  writeFileSync(path.join(root, 'backlog', '001-a.md'), '# A\nedit src/calibration.ts\n');
  writeFileSync(path.join(root, 'backlog', '002-b.md'), '# B\nedit src/calibration.ts\n');
  const old = process.env.FACTORY_ROOT;
  process.env.FACTORY_ROOT = root;
  try {
    const req = { op: 'proposer', charter: 'c', snapshotDb: '/x', items: [{ id: '001', title: 'A', status: 'stuck' }, { id: '002', title: 'B', status: 'parked' }] };
    const { prompt } = answer(req);
    assert.equal(prompt.split(H).length - 1, 1);
    assert.ok(prompt.includes('- src/calibration.ts: 2 stuck or parked (001, 002), 0 done'));
    const none = answer({ ...req, items: [{ id: '001', title: 'A', status: 'stuck' }] }).prompt;
    assert.ok(!none.includes(H));
  } finally {
    if (old === undefined) delete process.env.FACTORY_ROOT;
    else process.env.FACTORY_ROOT = old;
  }
});

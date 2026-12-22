import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { precisionBlock, precisionAfterSizeGuide } from '../src/engine/precision.ts';
import { answer } from '../src/engine/main.ts';

const H = '# Make the contract precise';
const SIZE = '# How big a contract can be';
const count = (s: string, h: string) => s.split(h).length - 1;

test('precisionBlock shape', () => {
  const b = precisionBlock();
  assert.ok(b.startsWith(`${H}\n`));
  assert.equal(count(b, H), 1);
  const bullets = b.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(bullets.length, 4);
  assert.match(bullets[0], /sort by/);
  assert.match(bullets[0], /direction/);
  assert.match(bullets[0], /tie-break/);
  assert.match(bullets[1], /same fields\/measures as X/);
  assert.match(bullets[2], /Markdown section or JSON key/);
  assert.match(bullets[3], /missing or zero/);
  assert.match(b, /item 040/);
  assert.match(b, /sorted by those measures descending/);
  assert.ok(b.length < 1200);
});

test('no size guide, no block', () => {
  const out = answer({ op: 'proposer', charter: 'c', items: [], snapshotDb: '/x', scorecard: 'SCORE-LINE' }).prompt;
  assert.equal(count(out, H), 0);
  assert.equal(precisionAfterSizeGuide(''), '');
  assert.equal(precisionAfterSizeGuide('other'), '');
  assert.equal(precisionAfterSizeGuide(`\n\n${SIZE}\n- x`), `\n\n${precisionBlock()}`);
});

test('size guide heading precedes the block when present', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'prec-'));
  mkdirSync(path.join(root, 'backlog'));
  writeFileSync(path.join(root, 'backlog', '001-a.md'), '# a\n## Contract\n- x\n');
  writeFileSync(path.join(root, 'backlog', '002-b.md'), '# b\n## Contract\n- x\n- y\n');
  const old = process.env.FACTORY_ROOT;
  process.env.FACTORY_ROOT = root;
  try {
    const items = [{ id: '001', status: 'done' }, { id: '002', status: 'stuck' }];
    const out = answer({ op: 'proposer', charter: 'c', items, snapshotDb: '/x', scorecard: 'SC' }).prompt;
    assert.equal(count(out, H), 1);
    assert.ok(out.indexOf(SIZE) >= 0);
    assert.ok(out.indexOf(SIZE) < out.indexOf(H));
    assert.ok(out.indexOf(H) < out.indexOf('# The v1 scorecard'));
  } finally {
    if (old === undefined) delete process.env.FACTORY_ROOT;
    else process.env.FACTORY_ROOT = old;
  }
});

test('other ops do not get the block', () => {
  const item = { id: '900', title: 't', body: 'b' };
  assert.equal(count(answer({ op: 'builder', item, attempt: 1 }).prompt, H), 0);
  assert.equal(count(answer({ op: 'examiner', itemText: 'x', outPath: '/o' }).prompt, H), 0);
  assert.equal(count(answer({ op: 'strengthen', itemText: 'x', currentChecks: '', survivors: [], subject: 's', outPath: '/o', score: 1 }).prompt, H), 0);
});

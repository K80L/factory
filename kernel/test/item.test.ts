import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FactoryDb } from '../db.ts';
import { buildItem, section, failingLines } from '../item.ts';
import { itemSnapshot, createWatch } from '../watch.ts';
import type { BacklogItem } from '../backlog.ts';

const body = '## Goal\n\nMake **it** work.\n\n## Contract\n\n- exact\n\n## Observable effect\nYou see it.\n\n## Why\nBecause.\n';
const item = (id: string, holdout = true): BacklogItem => ({
  id, title: `Item ${id}`, priority: 1, slug: id, file: `${id}.md`, body, source: 'factory', examinerChecks: true, holdout: holdout ? [`holdout/${id}-x.test.ts`] : [],
});

// A git repo with one file change per commit, for numstat and merge lookups.
function repo(commits: { file: string; lines: number; message: string }[]): { root: string; shas: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'item-git-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  const shas = commits.map((c) => {
    fs.writeFileSync(path.join(root, c.file), Array.from({ length: c.lines }, (_, i) => `l${i}`).join('\n') + '\n');
    g('add', '-A'); g('commit', '-q', '-m', c.message);
    return g('rev-parse', 'HEAD');
  });
  return { root, shas };
}

function db() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'item-'));
  return { dir, db: new FactoryDb(path.join(dir, 'f.db')) };
}

test('item: sections and the failure lines worth reading', () => {
  assert.equal(section(body, 'Goal'), 'Make **it** work.');
  assert.equal(section(body, 'Observable effect'), 'You see it.');
  assert.equal(section(body, 'Missing'), null);
  assert.equal(section('## Goal\n\n## Next', 'Goal'), null);
  const out = 'gate "tests" failed:\n✔ passes (1ms)\n✖ breaks (2ms)\n  AssertionError: nope\n    expected: 1,\n✖ breaks (2ms)';
  assert.deepEqual(failingLines(out), ['gate "tests" failed:', '✖ breaks (2ms)', '  AssertionError: nope', '    expected: 1,']);
  assert.deepEqual(failingLines('the builder finished without changing any files'), ['the builder finished without changing any files']);
  assert.deepEqual(failingLines(null), []);
});

test('item: a stuck item shows each attempt, which failures still count, and how to retry', () => {
  const { db: d } = db();
  const its = [item('001'), item('002')];
  const ids = [1, 2, 3, 4].map((n) => {
    const j = d.createJob('001', n, `job/${n}`);
    d.updateJob(j, { status: 'failed', phase: 'verifying', failure: `gate "holdout" failed:\n✖ case ${n}`, ended_at: Date.now(), cost_usd: 0.5, summary: 'I did it.' });
    return j;
  });
  d.setState('retry_after:001', String(ids[0]));
  const x = buildItem(d, its, '001')!;
  assert.equal(x.status, 'stuck');
  assert.match(x.headline, /^Stuck: 3 builds failed .*Gates.*npm run retry -- 001\.$/);
  assert.equal(x.goal, 'Make **it** work.');
  assert.equal(x.effect, 'You see it.');
  assert.equal(x.why, 'Because.');
  assert.equal(x.hiddenChecks, 1);
  assert.equal(x.built, null);
  assert.deepEqual(x.attempts.map((a) => [a.job, a.counts]), [[ids[3], true], [ids[2], true], [ids[1], true], [ids[0], false]]);
  assert.equal(x.attempts[0].reached, 'Gates');
  assert.deepEqual(x.attempts[0].failingLines, ['gate "holdout" failed:', '✖ case 4']);
  assert.match(buildItem(d, its, '002')!.headline, /^Waiting to be built: next in line\.$/);
  assert.equal(buildItem(d, its, '404'), null);
});

test('item: an item you requested with npm run add says so', () => {
  const { db: d } = db();
  const requested = { ...item('001'), source: 'human' as const, examinerChecks: true };
  const own = { ...item('002'), source: 'human' as const, examinerChecks: false };
  assert.equal(buildItem(d, [requested, own], '001')!.requested, true);
  assert.equal(buildItem(d, [requested, own], '002')!.requested, false);
  assert.equal(buildItem(d, [item('003')], '003')!.requested, false, 'a factory item is not a request');
});

test('item: queue position, parked and blocked items', () => {
  const { db: d } = db();
  const its = [item('001'), item('002'), item('003'), item('004', false)];
  d.setState('parked:002', 'hidden checks catch only 40% of planted bugs (need 70%)');
  const pk = d.createJob('002', 1, 'job/p');
  d.event('calibration', { item: '002', score: 0.4, killed: 12, total: 30 }, pk);
  d.event('phase', { phase: 'strengthening' }, pk);
  d.updateJob(pk, { status: 'aborted', failure: 'parked: hidden checks catch only 40%', ended_at: Date.now() });
  assert.equal(buildItem(d, its, '002')!.attempts[0].strengthened, 'tried');
  assert.match(buildItem(d, its, '003')!.headline, /1 item ahead of it/);
  assert.equal(buildItem(d, its, '002')!.headline, 'Parked: hidden checks catch only 40% of planted bugs (need 70%). Strengthen its hidden checks, then run npm run retry -- 002.');
  assert.match(buildItem(d, its, '004')!.headline, /^Blocked/);
  const r = d.createJob('001', 2, 'job/r');
  d.updateJob(r, { phase: 'calibrating' });
  assert.equal(buildItem(d, its, '001')!.headline, 'Being built now: try 2, at the Plant bugs step.');
});

test('item: a merged item shows the builder summary, its checks score and the files the merge changed', () => {
  const { db: d } = db();
  const { root, shas: [, sha] } = repo([{ file: 'a.ts', lines: 2, message: 'start' }, { file: 'b.ts', lines: 5, message: 'Thing (backlog 001)\n\nFactory-Job: 2' }]);
  const f = d.createJob('001', 1, 'job/1');
  d.updateJob(f, { status: 'failed', phase: 'building', failure: 'the builder finished without changing any files', ended_at: Date.now() });
  const m = d.createJob('001', 2, 'job/2');
  d.event('calibration', { item: '001', score: 0.5, killed: 15, total: 30 }, m);
  d.event('agent_result', { role: 'builder', cost_usd: 0.5 }, m);
  d.event('phase', { phase: 'strengthening' }, m);
  d.event('agent_result', { role: 'examiner', cost_usd: 0.25 }, m);
  d.event('calibration', { item: '001', score: 0.8, killed: 24, total: 30 }, m);
  d.updateJob(m, { status: 'merged', phase: 'merging', commit_sha: sha, summary: 'Added the thing.', ended_at: Date.now() });
  const x = buildItem(d, [item('001')], '001', root)!;
  assert.equal(x.status, 'done');
  assert.equal(x.headline, 'Merged into main after 1 failed build.');
  assert.equal(x.built!.sha, sha);
  assert.equal(x.built!.elsewhere, false);
  assert.equal(x.built!.summary, 'Added the thing.');
  assert.deepEqual(x.built!.checks, { killed: 24, total: 30, score: 0.8 });
  assert.deepEqual(x.built!.files, [{ path: 'b.ts', added: 5, removed: 0 }]);
  assert.equal(x.attempts[0].strengthened, 'measured');
  assert.equal(x.attempts[1].strengthened, 'no');
  assert.equal(x.attempts[0].costUsd, 0.75);
  assert.equal(x.attempts[1].costUsd, null);
  assert.deepEqual(x.attempts[0].failingLines, []);
});

test('item: an item merged by another machine is found on main by its subject and Factory-Job trailer', () => {
  const { db: d } = db();
  const { root, shas } = repo([
    { file: 'a.ts', lines: 1, message: 'start' },
    { file: 'b.ts', lines: 3, message: 'Mentions (backlog 007) but has no trailer' },
    { file: 'c.ts', lines: 4, message: 'Report (backlog 007)\n\nFactory-Job: 12' },
    { file: 'd.ts', lines: 2, message: 'Later (backlog 0070)\n\nFactory-Job: 13' },
    // newer than the real merge, each failing exactly one of the two rules:
    { file: 'e.ts', lines: 6, message: 'By hand (backlog 007)\n\nno trailer here' },
    { file: 'f.ts', lines: 7, message: 'Fix (backlog 007) leftovers\n\nFactory-Job: 14' },
  ]);
  d.setState('merged:007', '1');
  d.updateJob(d.createJob('007', 1, 'job/1'), { status: 'failed', failure: 'nope', ended_at: Date.now() });
  const x = buildItem(d, [item('007')], '007', root)!;
  assert.equal(x.status, 'done');
  assert.equal(x.headline, 'Merged into main by another machine.');
  assert.equal(x.built!.elsewhere, true);
  assert.equal(x.built!.sha, shas[2]);
  assert.deepEqual(x.built!.files, [{ path: 'c.ts', added: 4, removed: 0 }]);
  // git can't find it: still "by another machine", with no build record
  const y = buildItem(d, [item('007')], '007', fs.mkdtempSync(path.join(os.tmpdir(), 'not-git-')))!;
  assert.equal(y.headline, 'Merged into main by another machine.');
  assert.equal(y.built, null);
});

test('item: /api/item answers an item from the backlog, 404 for an unknown item or a missing database', async () => {
  const { dir } = db();
  assert.equal(itemSnapshot('001', path.join(dir, 'missing.db')).status, 404);
  const srv = createWatch(path.join(dir, 'f.db'));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/api/item`;
    const ok = await fetch(`${base}?id=001`);
    assert.equal(ok.status, 200);
    const x = await ok.json();
    assert.equal(x.id, '001');
    assert.equal(typeof x.headline, 'string');
    for (const bad of ['nope', '../../etc/passwd', '', 'x%3A001']) {
      const r = await fetch(`${base}?id=${bad}`);
      assert.equal(r.status, 404, bad);
      assert.match((await r.json()).error, /no backlog item/);
    }
    assert.equal((await fetch(base)).status, 404);
  } finally {
    srv.close();
  }
});

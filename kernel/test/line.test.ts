import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../db.ts';
import { buildLine } from '../line.ts';
import type { BacklogItem } from '../backlog.ts';

const item = (id: string, title: string, source: 'human' | 'factory' = 'human'): BacklogItem => ({
  id, title, priority: 1, slug: id, file: `${id}.md`, body: '', source, examinerChecks: source === 'factory', holdout: [`holdout/${id}-x.test.ts`],
});

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-'));
  const db = new FactoryDb(path.join(dir, 'f.db'));
  const now = Date.now();
  db.event('factory_start', { pid: 1 });
  // 001: merged on the first try, checks measured
  const a = db.createJob('001', 1, 'job/1');
  db.event('job_start', { item: '001', title: 'One', attempt: 1 }, a);
  db.event('calibration', { item: '001', score: 0.9, killed: 27, total: 30 }, a);
  db.updateJob(a, { status: 'merged', ended_at: now });
  // 002: proposed by the factory, failed three times at the gates → stuck
  db.event('proposal', { outcome: 'proposed', id: '002', title: 'Two' });
  db.event('exam', { id: '002', round: 1, ok: true, tests: 5, fail: 5 });
  for (let i = 1; i <= 3; i++) {
    const j = db.createJob('002', i, `job/2-${i}`);
    db.updateJob(j, { status: 'failed', failure: 'gate "holdout" failed:\nnope', ended_at: now });
  }
  // 003: in flight at the gates, two gates done
  const c = db.createJob('003', 1, 'job/3');
  db.event('phase', { phase: 'verifying' }, c);
  db.event('gate', { gate: 'scope', ok: true }, c);
  db.event('gate', { gate: 'tests', ok: true }, c);
  db.updateJob(c, { phase: 'verifying' });
  // 004: parked
  db.setState('parked:004', 'hidden checks caught 40% of planted bugs');
  db.setState('heartbeat', String(now));
  db.setState('phase', 'verifying');
  db.setState('usage', JSON.stringify({ overageStatus: 'rejected', unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1 } } }));
  const items = [item('001', 'One'), item('002', 'Two', 'factory'), item('003', 'Three'), item('004', 'Four', 'factory'), item('005', 'Five')];
  return { db, items, stopFile: path.join(dir, 'STOP') };
}

test('line: current work, gates, stuck and parked items, panels', () => {
  const { db, items, stopFile } = fixture();
  const l = buildLine(db, items, { stopFile });
  assert.equal(l.factory.state, 'running');
  assert.equal(l.current?.item, '003');
  assert.equal(l.current?.station, 'gates');
  assert.deepEqual(l.current?.gates, { scope: 'pass', tests: 'pass', holdout: 'running', regression: 'waiting' });
  const by = Object.fromEntries(l.items.map((i) => [i.id, i]));
  assert.equal(by['001'].status, 'done');
  assert.equal(by['001'].checks, 0.9);
  assert.deepEqual(by['001'].path, ['written by you', 'built', 'gates ✓', '90% bugs caught', 'merged']);
  assert.equal(by['002'].status, 'stuck');
  assert.equal(by['002'].endedAt, 'gates');
  assert.deepEqual(by['002'].path.slice(0, 2), ['proposed', '5 hidden checks']);
  assert.equal(by['004'].status, 'parked');
  assert.equal(by['004'].endedAt, 'calibrate');
  assert.deepEqual(l.hopper.map((h) => h.id), ['005']);
  assert.deepEqual(l.shipped.map((s) => s.id), ['001']);
  assert.ok(l.needsYou.some((n) => /002 "Two" is stuck after 3 tries/.test(n.text)));
  assert.ok(l.needsYou.some((n) => /004 "Four" is parked/.test(n.text)));
  assert.equal(l.usage?.windows[0].pct, 42);
  assert.equal(l.usage?.extra, 'off');
  assert.equal(l.counters.merged, 1);
  assert.equal(l.counters.failedToday, 3);
  assert.equal(l.counters.firstTry, 1);
  assert.ok(l.feed.some((f) => f.text === 'gate tests passed' && f.tone === 'ok'));
});

test('line: no heartbeat means stopped; a STOP file means halted', () => {
  const { db, items, stopFile } = fixture();
  db.setState('heartbeat', String(Date.now() - 60_000));
  let l = buildLine(db, items, { stopFile });
  assert.equal(l.factory.state, 'stopped');
  assert.equal(l.current, null);
  fs.writeFileSync(stopFile, '2026-12-17T00:00:00Z extra usage turned on\n');
  l = buildLine(db, items, { stopFile });
  assert.equal(l.factory.state, 'halted');
  assert.equal(l.factory.reason, 'extra usage turned on');
  assert.equal(l.needsYou[0].level, 'stop');
});

test('line: today\'s API-key spend; activity from an earlier run is not shown as the builder going quiet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-'));
  const db = new FactoryDb(path.join(dir, 'f.db'));
  const now = Date.now();
  db.event('factory_start', { pid: 1 });
  db.event('agent_result', { role: 'builder', cost_usd: 1.25, api_key: true });
  db.event('agent_result', { role: 'builder', cost_usd: 9, api_key: false }); // a subscription estimate, not billed
  db.setState('heartbeat', String(now));
  db.setState('activity', JSON.stringify({ what: 'writing', at: now - 3 * 3600_000 }));
  const j = db.createJob('001', 1, 'job/1');
  db.updateJob(j, { phase: 'building' });
  const items = [item('001', 'One')];
  const stopFile = path.join(dir, 'STOP');
  db.event('phase', { phase: 'building' }, j);
  let l = buildLine(db, items, { stopFile });
  assert.equal(l.spend?.spent, 1.25);
  assert.equal(l.current?.station, 'build');
  assert.equal(l.current?.activity, null, 'no session yet: nothing to be quiet');
  assert.ok(!l.needsYou.some((n) => /quiet/.test(n.text)), 'no "quiet" warning from stale activity');
  // A session that starts and never says anything is flagged after 5 minutes, counted from its start.
  db.event('agent_init', { model: 'm' }, j);
  l = buildLine(db, items, { stopFile });
  assert.equal(l.current?.activity?.what, 'no output yet');
  assert.ok(!l.needsYou.some((n) => /quiet/.test(n.text)));
  const later = Date.now() + 6 * 60_000;
  db.setState('heartbeat', String(later));
  l = buildLine(db, items, { stopFile, now: later });
  assert.ok(l.needsYou.some((n) => /builder has been quiet for 6 min/.test(n.text)), JSON.stringify(l.needsYou));
  db.setState('activity', JSON.stringify({ what: 'thinking', at: Date.now() }));
  l = buildLine(db, items, { stopFile });
  assert.equal(l.current?.activity?.what, 'thinking');
  db.close();
});

test('line: requests queued with npm run add show up next, and their events read plainly', async () => {
  const { describeEvent } = await import('../line.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-req-'));
  const db = new FactoryDb(path.join(dir, 'f.db'));
  const req = path.join(dir, 'requests');
  fs.mkdirSync(req);
  fs.writeFileSync(path.join(req, '2000-1.json'), JSON.stringify({ request: 'r', title: 'Second', goal: 'g', contract: 'c', rationale: 'w', queuedAt: 2000 }));
  fs.writeFileSync(path.join(req, '1000-1.json'), JSON.stringify({ request: 'r', title: 'First', goal: 'g', contract: 'c', rationale: 'w', queuedAt: 1000 }));
  fs.writeFileSync(path.join(req, '3000-1.json'), '{ broken');
  const l = buildLine(db, [], { requestsDir: req, stopFile: path.join(dir, 'STOP') });
  assert.deepEqual(l.queued, [{ title: 'First', at: 1000 }, { title: 'Second', at: 2000 }]);
  assert.ok(fs.existsSync(path.join(req, '3000-1.json')), 'reading the queue changes nothing');
  assert.match(describeEvent('request', { outcome: 'queued', title: 'First' })!.text, /you asked for "First"/);
  assert.equal(describeEvent('request', { outcome: 'rejected', title: 'First', reason: 'no checks' })!.tone, 'warn');
});

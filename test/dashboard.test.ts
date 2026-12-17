import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { FactoryDb } from '../kernel/db.ts';
import { readState, serializeState, shrink, MAX_BYTES } from '../src/dashboard/state.ts';
import { handle, parseArgs } from '../src/dashboard/server.ts';
import net from 'node:net';

const CLI = path.join(import.meta.dirname, '..', 'src', 'dashboard', 'server.ts');

function tempDb(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'factory.db');
}

/** A database the way the kernel leaves it mid-job. */
function seed(file: string, now = Date.now()): void {
  const db = new FactoryDb(file);
  db.setState('heartbeat', now - 3_000);
  db.setState('phase', 'building');
  db.setState('pid', 1234);
  db.setState('usage', JSON.stringify({
    status: 'allowed', overageStatus: 'rejected', isUsingOverage: false, seen_at: now,
    unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1_800_000_000, status: 'allowed' } },
  }));
  const old = db.createJob('001', 1, 'job/1-report');
  db.updateJob(old, { status: 'merged', phase: 'merging', ended_at: now - 60_000, commit_sha: 'abc123', cost_usd: 1.5 });
  db.event('merge', { sha: 'abc123', item: '001' }, old);
  const cur = db.createJob('002', 1, 'job/2-dashboard');
  db.updateJob(cur, { phase: 'building' });
  db.event('job_start', { item: '002', title: 'Live dashboard', attempt: 1 }, cur);
  db.event('phase', { phase: 'building' }, cur);
  db.event('tool', { name: 'Read', target: 'kernel/db.ts' }, cur);
  db.close();
}

/** Whether this environment lets us listen on a local port (some sandboxes refuse). */
const canListen: boolean = await new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(0, '127.0.0.1', () => s.close(() => resolve(true)));
});

async function startServer(t: TestContext, ...args: string[]): Promise<{ base: string; proc: ChildProcess; stdout: () => string }> {
  const proc = spawn(process.execPath, ['--no-warnings', CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => proc.kill());
  let out = '';
  let err = '';
  proc.stderr!.on('data', (d) => (err += d));
  const base = await new Promise<string>((resolve, reject) => {
    proc.stdout!.on('data', (d) => {
      out += d;
      const m = /^listening on (http:\/\/127\.0\.0\.1:(\d+))\n/.exec(out);
      if (m) resolve(m[1]);
    });
    proc.on('exit', (code) => reject(new Error(`server exited ${code}: ${err}`)));
  });
  return { base, proc, stdout: () => out };
}

test('readState reports factory, usage, jobs and events from the database', (t) => {
  const file = tempDb(t);
  const now = Date.now();
  seed(file, now);
  const db = new FactoryDb(file, { readOnly: true });
  t.after(() => db.close());
  const s = readState(db, now);
  assert.deepEqual(s.factory, { running: true, phase: 'building', heartbeat: now - 3_000, paused_until: null, paused_reason: null });
  assert.equal((s.usage as any).unifiedWindows.five_hour.utilization, 0.42);
  assert.deepEqual(s.jobs.map((j) => j.id), [2, 1]);
  assert.deepEqual(Object.keys(s.jobs[0]).sort(), [
    'attempt', 'branch', 'commit_sha', 'cost_usd', 'ended_at', 'failure', 'id', 'input_tokens', 'item_id',
    'output_tokens', 'phase', 'started_at', 'status', 'summary', 'turns',
  ]);
  assert.equal(s.jobs[1].commit_sha, 'abc123');
  assert.deepEqual(s.events.map((e) => e.kind), ['tool', 'phase', 'job_start', 'merge']);
  assert.deepEqual(s.events[0], { id: 4, ts: s.events[0].ts, job_id: 2, kind: 'tool', data: { name: 'Read', target: 'kernel/db.ts' } });
});

test('running follows the 20 s heartbeat window; paused and numeric state keys', (t) => {
  const file = tempDb(t);
  const w = new FactoryDb(file);
  const now = 1_765_980_000_000;
  w.setState('heartbeat', now - 20_000);
  w.setState('paused_until', now + 3_600_000);
  w.setState('paused_reason', 'usage limit reached');
  w.close();
  const db = new FactoryDb(file, { readOnly: true });
  t.after(() => db.close());
  assert.equal(readState(db, now).factory.running, true);
  assert.equal(readState(db, now + 1).factory.running, false);
  const f = readState(db, now).factory;
  assert.equal(f.heartbeat, now - 20_000);
  assert.equal(f.paused_until, now + 3_600_000);
  assert.equal(f.paused_reason, 'usage limit reached');
  assert.equal(f.phase, null);
});

test('empty database: nothing running, usage null, empty lists', (t) => {
  const file = tempDb(t);
  new FactoryDb(file).close();
  const db = new FactoryDb(file, { readOnly: true });
  t.after(() => db.close());
  assert.deepEqual(readState(db), {
    factory: { running: false, phase: null, heartbeat: null, paused_until: null, paused_reason: null },
    usage: null,
    jobs: [],
    events: [],
  });
});

test('limits to 50 jobs and 100 events, newest first', (t) => {
  const file = tempDb(t);
  const w = new FactoryDb(file);
  for (let i = 0; i < 70; i++) w.createJob(String(i), 1);
  for (let i = 0; i < 150; i++) w.event('tool', { name: 'Bash', target: `cmd ${i}` });
  w.close();
  const db = new FactoryDb(file, { readOnly: true });
  t.after(() => db.close());
  const s = readState(db);
  assert.equal(s.jobs.length, 50);
  assert.equal(s.jobs[0].id, 70);
  assert.equal(s.jobs[49].id, 21);
  assert.equal(s.events.length, 100);
  assert.equal(s.events[0].id, 150);
  assert.equal(s.events[99].id, 51);
});

test('response stays under 200 KB with huge rows', (t) => {
  const file = tempDb(t);
  const w = new FactoryDb(file);
  const big = 'x'.repeat(50_000);
  for (let i = 0; i < 60; i++) {
    const id = w.createJob('001', i, big);
    w.updateJob(id, { summary: big, failure: big });
  }
  for (let i = 0; i < 120; i++) w.event('gate', { gate: 'tests', ok: false, detail: big, list: Array(500).fill(big.slice(0, 100)), nested: { a: { b: big } } });
  w.setState('usage', JSON.stringify({ blob: big, unifiedWindows: { five_hour: { utilization: 0.5 } } }));
  w.close();
  const db = new FactoryDb(file, { readOnly: true });
  t.after(() => db.close());
  const body = serializeState(readState(db));
  assert.ok(Buffer.byteLength(body) < 200 * 1024, `${Buffer.byteLength(body)} bytes`);
  assert.ok(Buffer.byteLength(body) <= MAX_BYTES);
  const parsed = JSON.parse(body);
  assert.equal(parsed.jobs.length, 50);
  assert.equal(parsed.events.length, 100);
  assert.equal(parsed.events[0].data.gate, 'tests');
  assert.equal(parsed.usage.unifiedWindows.five_hour.utilization, 0.5);
  // A budget too small for any trimming falls back to dropping rows, still valid JSON.
  const tiny = serializeState(readState(db), 3_000);
  assert.ok(Buffer.byteLength(tiny) <= 3_000);
  assert.equal(JSON.parse(tiny).factory.running, false);
});

test('shrink cuts strings, arrays and objects but keeps short values', () => {
  assert.equal(shrink('abcdef', 3), 'abc…');
  assert.deepEqual(shrink({ a: 1, b: 'hi', c: [true, null] }, 100), { a: 1, b: 'hi', c: [true, null] });
  assert.equal((shrink(Array(100).fill(1), 50) as unknown[]).length, 5);
});

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['--db', 'x.db']), { db: 'x.db', port: 4400 });
  assert.deepEqual(parseArgs(['--port', '0', '--db', 'x.db']), { db: 'x.db', port: 0 });
  assert.throws(() => parseArgs([]), /--db is required/);
  assert.throws(() => parseArgs(['--db', 'x', '--port', 'abc']), /invalid --port/);
  assert.throws(() => parseArgs(['--db', 'x', '--port', '70000']), /invalid --port/);
  assert.throws(() => parseArgs(['--db', 'x', '--bogus']), /unknown argument/);
});

test('CLI exits 2 when --db is missing or the file does not exist', (t) => {
  const missing = spawnSync(process.execPath, ['--no-warnings', CLI], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--db/);
  assert.equal(missing.stdout, '');
  const nofile = spawnSync(process.execPath, ['--no-warnings', CLI, '--db', path.join(tempDb(t), 'nope.db'), '--port', '0'], { encoding: 'utf8' });
  assert.equal(nofile.status, 2);
  assert.match(nofile.stderr, /not found/);
  assert.equal(nofile.stdout, '');
});

test('handler: state, page, 404 and 405; sees new rows live; never writes', (t) => {
  const file = tempDb(t);
  seed(file);
  const hash = () => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const before = hash();
  const r = handle(file, 'GET', '/api/state');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^application\/json/);
  const s = JSON.parse(r.body);
  assert.equal(s.factory.running, true);
  assert.equal(s.jobs[0].item_id, '002');
  assert.equal(s.events[0].data.target, 'kernel/db.ts');
  assert.equal(handle(file, 'GET', '/api/state?x=1').status, 200);
  assert.equal(hash(), before, 'handler changed the database file');

  const w = new FactoryDb(file);
  t.after(() => w.close());
  w.event('merge', { sha: 'def456', item: '002' }, 2);
  w.setState('paused_until', 1_900_000_000_000);
  const s2 = JSON.parse(handle(file, 'GET', '/api/state').body);
  assert.equal(s2.events[0].kind, 'merge');
  assert.equal(s2.factory.paused_until, 1_900_000_000_000);

  const page = handle(file, 'GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.match(page.body, /fetch\("\/api\/state"/);
  for (const p of ['/nope', '/api', '/api/state/x', '/index.html', '//api/state', '']) assert.equal(handle(file, 'GET', p).status, 404, p);
  assert.equal(handle(file, 'POST', '/api/state').status, 405);
});

test('serves state, page and 404 over HTTP; sees new rows live; never writes', { skip: !canListen && 'local port binding is not permitted here' }, async (t) => {
  const file = tempDb(t);
  seed(file);
  const hash = () => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const before = hash();
  const srv = await startServer(t, '--db', file, '--port', '0');
  assert.match(srv.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(srv.base, 'http://127.0.0.1:0');

  const r = await fetch(`${srv.base}/api/state`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type')!, /^application\/json/);
  const s = await r.json();
  assert.equal(s.factory.running, true);
  assert.equal(s.factory.phase, 'building');
  assert.equal(typeof s.factory.heartbeat, 'number');
  assert.equal(s.jobs[0].item_id, '002');
  assert.equal(s.events[0].kind, 'tool');
  assert.equal(s.events[0].data.target, 'kernel/db.ts');
  assert.equal(hash(), before, 'server changed the database file');

  // The factory keeps writing; the next poll sees it without a restart.
  const w = new FactoryDb(file);
  w.event('gate', { gate: 'tests', ok: true, ms: 12, detail: '' }, 2);
  w.updateJob(2, { phase: 'verifying' });
  w.setState('phase', 'verifying');
  w.setState('heartbeat', Date.now() - 60_000);
  const s2 = await (await fetch(`${srv.base}/api/state`)).json();
  w.close();
  assert.equal(s2.events[0].kind, 'gate');
  assert.deepEqual(s2.events[0].data, { gate: 'tests', ok: true, ms: 12, detail: '' });
  assert.equal(s2.jobs[0].phase, 'verifying');
  assert.equal(s2.factory.phase, 'verifying');
  assert.equal(s2.factory.running, false);

  const page = await fetch(`${srv.base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type')!, /^text\/html/);
  const html = await page.text();
  assert.doesNotMatch(html, /<(script|link|img)[^>]+(src|href)=/i, 'page must be self-contained');

  for (const p of ['/nope', '/api', '/api/state/x', '/index.html']) {
    const nf = await fetch(`${srv.base}${p}`);
    assert.equal(nf.status, 404, p);
    await nf.text();
  }
  assert.equal(srv.stdout().split('\n').filter(Boolean).length, 1);
});

/** Runs the page's script against a stubbed DOM and returns the rendered elements. */
async function renderPage(html: string, state: unknown): Promise<Record<string, { innerHTML: string; textContent: string; className: string }>> {
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
  const els: Record<string, any> = {};
  const document = {
    title: '',
    getElementById: (id: string) => (els[id] ??= { innerHTML: '', textContent: '', className: '', setAttribute() {} }),
  };
  let polled = 0;
  const ctx = vm.createContext({
    document,
    console,
    Date,
    setInterval: () => 0,
    setTimeout: () => 0,
    fetch: async (url: string) => {
      polled++;
      assert.equal(url, '/api/state');
      return { ok: true, json: async () => state };
    },
  });
  vm.runInContext(script, ctx);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(polled, 1);
  return els;
}

test('page script renders running, paused and stopped states and escapes text', async (t) => {
  const file = tempDb(t);
  const now = Date.now();
  seed(file, now);
  const w = new FactoryDb(file);
  w.event('say', { text: '<img src=x onerror=alert(1)>' }, 2);
  w.close();
  const html = handle(file, 'GET', '/').body;
  const live = JSON.parse(handle(file, 'GET', '/api/state').body);

  const running = await renderPage(html, live);
  assert.equal(running.banner.className, 'good');
  assert.match(running['banner-title'].innerHTML, /running · building/);
  assert.match(running.current.innerHTML, /item 002/);
  assert.match(running.usage.innerHTML, /42%/);
  assert.match(running.jobs.innerHTML, /merged/);
  assert.match(running.events.innerHTML, /&lt;img src=x/);
  assert.doesNotMatch(running.events.innerHTML, /<img/);

  const paused = await renderPage(html, { ...live, factory: { ...live.factory, paused_until: now + 600_000, paused_reason: 'usage limit reached' } });
  assert.equal(paused.banner.className, 'warning');
  assert.match(paused['banner-title'].innerHTML, /PAUSED/);
  assert.match(paused['banner-detail'].innerHTML, /usage limit reached/);

  const stopped = await renderPage(html, { ...live, factory: { ...live.factory, running: false } });
  assert.equal(stopped.banner.className, 'critical');
  assert.match(stopped['banner-title'].innerHTML, /NOT running/);
  assert.match(stopped.current.innerHTML, /factory is not running/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { JobStatus } from '../kernel/db.ts';
import { parseArgs } from '../src/items.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'items.ts');

function run(...args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
}

type JobSpec = [item: string, status: JobStatus, failure?: string | null];

interface Fx {
  dir: string;
  db: string;
  backlog: string;
  holdout: string;
}

function fixture(opts: {
  items?: Record<string, string>; // filename -> contents
  jobs?: JobSpec[];
  state?: Record<string, string>;
  holdout?: string[];
}): Fx {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'items-'));
  const dbFile = path.join(dir, 'factory.db');
  const db = new FactoryDb(dbFile);
  for (const [item, status, failure] of opts.jobs ?? []) {
    const id = db.createJob(item, 1);
    db.updateJob(id, { status, failure: failure ?? null });
  }
  for (const [k, v] of Object.entries(opts.state ?? {})) db.setState(k, v);
  db.close();
  const backlog = path.join(dir, 'backlog');
  fs.mkdirSync(backlog);
  for (const [name, text] of Object.entries(opts.items ?? {})) fs.writeFileSync(path.join(backlog, name), text);
  const holdout = path.join(dir, 'holdout');
  fs.mkdirSync(holdout);
  for (const h of opts.holdout ?? []) fs.writeFileSync(path.join(holdout, h), '');
  return { dir, db: dbFile, backlog, holdout };
}

function md(id: string, title: string, extra = ''): string {
  return `---\nid: ${id}\ntitle: ${title}\n${extra}---\n## Goal\nx\n`;
}

function json(...args: string[]) {
  const r = run(...args, '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return JSON.parse(r.stdout);
}

test('every status rule and its precedence', () => {
  const ids = ['001', '002', '003', '004', '005', '006', '007', '008', '009'];
  const items: Record<string, string> = {};
  for (const id of ids) items[`${id}-x.md`] = md(id, `Item ${id}`);
  const fx = fixture({
    items,
    holdout: ids.filter((i) => i !== '006').map((i) => `${i}-x.test.ts`),
    jobs: [
      // 001 done: merged beats running, parked, stuck
      ['001', 'failed', 'f'], ['001', 'failed', 'f'], ['001', 'failed', 'f'], ['001', 'running'], ['001', 'merged'],
      // 002 running beats parked and stuck
      ['002', 'failed', 'gate "tests" failed\nmore'], ['002', 'failed'], ['002', 'failed'], ['002', 'running'],
      // 003 parked beats stuck
      ['003', 'failed'], ['003', 'failed'], ['003', 'failed'],
      // 004 stuck
      ['004', 'failed', 'gate "holdout" failed\ndetails'], ['004', 'errored', 'x'], ['004', 'failed', 'a'], ['004', 'failed', 'gate "holdout" failed\ndetails'],
      // 005 pending, under max attempts, limited/errored don't count
      ['005', 'failed', 'session exceeded 45 min'], ['005', 'limited'], ['005', 'errored'],
      // 008 stuck even without checks? no: 006 has no checks -> blocked
      ['007', 'aborted', 'parked: weak'],
      // 009: stuck beats blocked is tested below
    ],
    state: { 'parked:003': 'calibration killed 1/5 mutants', 'parked:007': '' },
  });
  const out = json('--db', fx.db, '--backlog', fx.backlog, '--holdout', fx.holdout);
  const by = Object.fromEntries(out.items.map((i: { id: string }) => [i.id, i]));
  assert.equal(by['001'].status, 'done');
  assert.equal(by['001'].attempts_left, 0);
  assert.equal(by['001'].reason, '');
  assert.equal(by['002'].status, 'running');
  assert.equal(by['002'].last.status, 'running');
  assert.equal(by['002'].reason, '');
  assert.equal(by['003'].status, 'parked');
  assert.equal(by['003'].reason, 'calibration killed 1/5 mutants');
  assert.equal(by['003'].parked_reason, 'calibration killed 1/5 mutants');
  assert.equal(by['004'].status, 'stuck');
  assert.equal(by['004'].failed, 3);
  assert.equal(by['004'].jobs, 4);
  assert.equal(by['004'].attempts_left, 0);
  assert.equal(by['004'].reason, 'gate "holdout" failed');
  assert.deepEqual(by['004'].last, { job: 16, status: 'failed', failure: 'gate "holdout" failed\ndetails' });
  assert.equal(by['005'].status, 'pending');
  assert.equal(by['005'].failed, 1);
  assert.equal(by['005'].attempts_left, 2);
  assert.equal(by['005'].reason, '');
  assert.equal(by['005'].last.status, 'errored');
  assert.equal(by['005'].last.failure, null);
  assert.equal(by['006'].status, 'blocked');
  assert.equal(by['006'].reason, 'no hidden checks');
  assert.equal(by['006'].last, null);
  assert.equal(by['006'].jobs, 0);
  // empty parked value does not park
  assert.equal(by['007'].status, 'pending');
  assert.equal(by['007'].parked_reason, '');
  assert.equal(by['007'].reason, 'parked: weak');
  assert.equal(by['009'].status, 'pending');
  assert.deepEqual(out.counts, { done: 1, running: 1, pending: 4, blocked: 1, stuck: 1, parked: 1 });
  assert.equal(out.max_attempts, 3);
  assert.deepEqual(out.invalid, []);
});

test('stuck beats blocked; parked beats blocked; running reason from last failure', () => {
  const fx = fixture({
    items: { 'a.md': md('a', 'A'), 'b.md': md('b', 'B'), 'c.md': md('c', 'C') },
    jobs: [['a', 'failed', 'x'], ['a', 'failed', 'y\nz'], ['c', 'running']],
    state: { 'parked:b': 'bad' },
  });
  const out = json('--db', fx.db, '--backlog', fx.backlog, '--holdout', fx.holdout, '--max-attempts', '2');
  const by = Object.fromEntries(out.items.map((i: { id: string }) => [i.id, i]));
  assert.equal(by.a.status, 'stuck');
  assert.equal(by.a.reason, 'y');
  assert.equal(by.b.status, 'parked');
  assert.equal(by.c.status, 'running');
  assert.equal(out.max_attempts, 2);
});

test('--holdout absent means every item has checks; missing dir counts as empty', () => {
  const fx = fixture({ items: { '001-a.md': md('001', 'A'), '002-b.md': md('002', 'B') }, holdout: ['001.test.ts', '002-b.js'] });
  assert.deepEqual(json('--db', fx.db, '--backlog', fx.backlog).items.map((i: { status: string }) => i.status), ['pending', 'pending']);
  assert.deepEqual(
    json('--db', fx.db, '--backlog', fx.backlog, '--holdout', fx.holdout).items.map((i: { status: string }) => i.status),
    ['pending', 'blocked'],
  );
  const missing = path.join(fx.dir, 'nope');
  assert.deepEqual(
    json('--db', fx.db, '--backlog', fx.backlog, '--holdout', missing).items.map((i: { status: string }) => i.status),
    ['blocked', 'blocked'],
  );
});

test('--max-attempts default 3 and custom value', () => {
  const fx = fixture({ items: { 'a.md': md('a', 'A') }, jobs: [['a', 'failed'], ['a', 'failed']] });
  const d = json('--db', fx.db, '--backlog', fx.backlog);
  assert.equal(d.items[0].status, 'pending');
  assert.equal(d.items[0].attempts_left, 1);
  const c = json('--max-attempts', '1', '--db', fx.db, '--backlog', fx.backlog);
  assert.equal(c.items[0].status, 'stuck');
  assert.equal(c.items[0].attempts_left, 0);
  const big = json('--db', fx.db, '--backlog', fx.backlog, '--max-attempts', '10');
  assert.equal(big.items[0].attempts_left, 8);
});

test('order, source, priority, skips _ files and non-md, invalid files', () => {
  const fx = fixture({
    items: {
      '_charter.md': 'not an item',
      'notes.txt': 'x',
      '010-z.md': md('010', 'Z', 'priority: 5\nsource: factory\n'),
      '002-b.md': md('002', 'B'),
      '001-a.md': md('001', 'A'),
      'zz-bad.md': 'no front matter',
      'aa-bad.md': '---\nid: 7\n---\nbody',
    },
  });
  const out = json('--db', fx.db, '--backlog', fx.backlog);
  assert.deepEqual(out.items.map((i: { id: string }) => i.id), ['010', '001', '002']);
  assert.equal(out.items[0].source, 'factory');
  assert.equal(out.items[0].priority, 5);
  assert.equal(out.items[1].source, 'human');
  assert.equal(out.items[1].priority, 100);
  assert.deepEqual(out.invalid.map((i: { file: string }) => i.file), ['aa-bad.md', 'zz-bad.md']);
  assert.match(out.invalid[0].error, /front matter needs id and title/);
  assert.match(out.invalid[1].error, /missing front matter/);
  const text = run('--db', fx.db, '--backlog', fx.backlog);
  assert.equal(text.status, 0);
  const lines = text.stdout.trimEnd().split('\n');
  assert.equal(lines[0], 'Items: 3 (done 0, running 0, pending 3, blocked 0, stuck 0, parked 0)');
  assert.equal(lines[lines.length - 3], '');
  assert.match(lines[lines.length - 2], /^Invalid: aa-bad\.md: .*front matter needs id and title$/);
  assert.match(lines[lines.length - 1], /^Invalid: zz-bad\.md: .*missing front matter$/);
});

test('--status filters items but not counts', () => {
  const fx = fixture({
    items: { 'a.md': md('a', 'A'), 'b.md': md('b', 'B'), 'c.md': md('c', 'C') },
    jobs: [['a', 'merged'], ['b', 'failed'], ['b', 'failed'], ['b', 'failed']],
  });
  const out = json('--db', fx.db, '--backlog', fx.backlog, '--status', 'stuck');
  assert.deepEqual(out.items.map((i: { id: string }) => i.id), ['b']);
  assert.deepEqual(out.counts, { done: 1, running: 0, pending: 1, blocked: 0, stuck: 1, parked: 0 });
  const t = run('--status', 'done', '--db', fx.db, '--backlog', fx.backlog);
  assert.equal(
    t.stdout,
    'Items: 3 (done 1, running 0, pending 1, blocked 0, stuck 1, parked 0)\n\n' +
      '| id | status | failed | jobs | title | reason |\n|---|---|---|---|---|---|\n| a | done | 0 | 1 | A |  |\n',
  );
  const none = json('--db', fx.db, '--backlog', fx.backlog, '--status', 'parked');
  assert.deepEqual(none.items, []);
});

test('text output escapes pipes and cuts long reasons', () => {
  const long = 'r|' + 'x'.repeat(150);
  const fx = fixture({
    items: { 'a.md': md('a', 'A | B'), 'b.md': md('b', 'short') },
    jobs: [['a', 'failed', long], ['b', 'failed', 'y'.repeat(100)]],
    holdout: ['a-1.test.ts', 'b.test.ts'],
  });
  const t = run('--db', fx.db, '--backlog', fx.backlog, '--holdout', fx.holdout, '--max-attempts', '1');
  assert.equal(t.status, 0);
  const lines = t.stdout.split('\n');
  assert.equal(lines[2], '| id | status | failed | jobs | title | reason |');
  assert.equal(lines[3], '|---|---|---|---|---|---|');
  assert.equal(lines[4], `| a | stuck | 1 | 1 | A / B | ${('r/' + 'x'.repeat(150)).slice(0, 99)}… |`);
  assert.equal(lines[5], `| b | stuck | 1 | 1 | short | ${'y'.repeat(100)} |`);
  // JSON keeps the full reason
  const j = json('--db', fx.db, '--backlog', fx.backlog, '--max-attempts', '1');
  assert.equal(j.items[0].reason, long);
});

test('empty backlog', () => {
  const fx = fixture({ jobs: [['orphan', 'failed']] });
  const t = run('--db', fx.db, '--backlog', fx.backlog);
  assert.equal(t.status, 0);
  assert.equal(
    t.stdout,
    'Items: 0 (done 0, running 0, pending 0, blocked 0, stuck 0, parked 0)\n\n| id | status | failed | jobs | title | reason |\n|---|---|---|---|---|---|\n',
  );
  assert.deepEqual(json('--db', fx.db, '--backlog', fx.backlog), {
    max_attempts: 3,
    counts: { done: 0, running: 0, pending: 0, blocked: 0, stuck: 0, parked: 0 },
    items: [],
    invalid: [],
  });
});

test('usage errors exit 2 with stderr and empty stdout', () => {
  const fx = fixture({ items: { 'a.md': md('a', 'A') } });
  const cases: string[][] = [
    ['--backlog', fx.backlog],
    ['--db', fx.db],
    ['--db', path.join(fx.dir, 'missing.db'), '--backlog', fx.backlog],
    ['--db', fx.db, '--backlog', path.join(fx.dir, 'missing')],
    ['--db', fx.db, '--backlog', fx.backlog, '--bogus'],
    ['--db', fx.db, '--backlog', fx.backlog, 'extra'],
    ['--db', fx.db, '--backlog'],
    ['--db', fx.db, '--backlog', fx.backlog, '--holdout'],
    ['--db', fx.db, '--backlog', fx.backlog, '--max-attempts'],
    ['--db', fx.db, '--backlog', fx.backlog, '--max-attempts', '0'],
    ['--db', fx.db, '--backlog', fx.backlog, '--max-attempts', '-1'],
    ['--db', fx.db, '--backlog', fx.backlog, '--max-attempts', '1.5'],
    ['--db', fx.db, '--backlog', fx.backlog, '--max-attempts', 'abc'],
    ['--db', fx.db, '--backlog', fx.backlog, '--status', 'failed'],
    ['--db', fx.db, '--backlog', fx.backlog, '--status'],
  ];
  for (const args of cases) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.notEqual(r.stderr.trim(), '', args.join(' '));
  }
});

test('parseArgs accepts any flag order', () => {
  assert.deepEqual(parseArgs(['--json', '--status', 'blocked', '--backlog', 'b', '--max-attempts', '4', '--db', 'd', '--holdout', 'h']), {
    db: 'd', backlog: 'b', holdout: 'h', maxAttempts: 4, status: 'blocked', json: true,
  });
});

test('db is unchanged afterwards', () => {
  const fx = fixture({
    items: { 'a.md': md('a', 'A') },
    jobs: [['a', 'failed', 'x']],
    state: { 'parked:a': 'why' },
  });
  const before = fs.readFileSync(fx.db);
  const dump = () => {
    const d = new FactoryDb(fx.db, { readOnly: true });
    const rows = {
      jobs: d.db.prepare('select * from jobs order by id').all(),
      state: d.db.prepare('select * from state order by key').all(),
      events: d.db.prepare('select * from events order by id').all(),
    };
    d.close();
    return JSON.stringify(rows);
  };
  const rowsBefore = dump();
  json('--db', fx.db, '--backlog', fx.backlog, '--holdout', fx.holdout);
  run('--db', fx.db, '--backlog', fx.backlog);
  assert.deepEqual(fs.readFileSync(fx.db), before);
  assert.equal(dump(), rowsBefore);
  const db = new FactoryDb(fx.db, { readOnly: true });
  assert.equal(db.jobsForItem('a').length, 1);
  assert.equal(db.getState('parked:a'), 'why');
  db.close();
});

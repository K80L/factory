import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { BacklogItem } from '../kernel/backlog.ts';
import { buildReport, describeItem, formatText, parseArgs } from '../src/items.ts';
import type { Source } from '../src/items.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'items.ts');
const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });
const md = (id: string, title: string) => `---\nid: ${id}\ntitle: ${title}\n---\n## Goal\nx\n`;
const job = (id: number, status: string) => ({ id, status, failure: null }) as never;

const fakeSource: Source = {
  jobsForItem(id) {
    if (id === 'cookbook:003') return [job(1, 'merged')];
    if (id === 'cookbook:005') return [job(2, 'failed'), job(3, 'failed'), job(4, 'failed')];
    return [];
  },
  getState: (k) => (k === 'parked:cookbook:004' ? 'why' : undefined),
};

test('parseArgs: --project', () => {
  const base = ['--db', 'a', '--backlog', 'b'];
  const ok = parseArgs([...base, '--project', 'cookbook']);
  assert.equal(typeof ok === 'string' ? ok : ok.project, 'cookbook');
  const none = parseArgs(base);
  assert.equal(typeof none === 'string' ? none : none.project, undefined);
  assert.equal(parseArgs([...base, '--project']), '--project needs a value');
  assert.equal(parseArgs([...base, '--project', '--json']), '--project needs a value');
  assert.equal(parseArgs([...base, '--project', '']), '--project needs a value');
});

test('buildReport with project uses prefixed lookups', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'items-p-'));
  for (const id of ['003', '004', '005']) fs.writeFileSync(path.join(dir, `${id}-x.md`), md(id, `t${id}`));
  const withP = buildReport(fakeSource, dir, { maxAttempts: 3, project: 'cookbook' });
  assert.equal(withP.project, 'cookbook');
  const by = Object.fromEntries(withP.items.map((i) => [i.id, i]));
  assert.equal(by['003'].status, 'done');
  assert.equal(by['004'].status, 'parked');
  assert.equal(by['004'].reason, 'why');
  assert.equal(by['004'].parked_reason, 'why');
  assert.equal(by['005'].status, 'stuck');
  assert.equal(by['005'].failed, 3);
  assert.equal(by['005'].jobs, 3);
  const without = buildReport(fakeSource, dir, { maxAttempts: 3 });
  assert.equal('project' in without, false);
  for (const i of without.items) {
    assert.equal(i.status, 'pending');
    assert.equal(i.jobs, 0);
  }
  assert.equal(formatText(withP).startsWith('Project: cookbook\nItems:'), true);
  assert.equal(formatText(without).startsWith('Items:'), true);
});

test('describeItem: factory and project jobs are independent', () => {
  const item = { id: '003', title: 't', source: 'human', priority: 1 } as unknown as BacklogItem;
  const src: Source = {
    jobsForItem: (id) => (id === '003' ? [job(1, 'merged')] : id === 'cookbook:003' ? [job(2, 'running')] : []),
    getState: () => undefined,
  };
  assert.equal(describeItem(src, item, true, 3).status, 'done');
  assert.equal(describeItem(src, item, true, 3, 'cookbook').status, 'running');
  assert.equal(describeItem(src, item, true, 3, 'other').status, 'pending');
  assert.equal(describeItem(src, item, true, 3, '').status, 'done');
});

test('CLI --project end to end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'items-e-'));
  const dbFile = path.join(dir, 'f.db');
  const db = new FactoryDb(dbFile);
  const id = db.createJob('cookbook:001', 1);
  db.updateJob(id, { status: 'merged' });
  db.close();
  const backlog = path.join(dir, 'b');
  fs.mkdirSync(backlog);
  fs.writeFileSync(path.join(backlog, '001-x.md'), md('001', 'X'));
  const a = run('--db', dbFile, '--backlog', backlog, '--project', 'cookbook', '--json');
  assert.equal(a.status, 0, a.stderr);
  const aj = JSON.parse(a.stdout);
  assert.equal(aj.project, 'cookbook');
  assert.equal(aj.items[0].id, '001');
  assert.equal(aj.items[0].status, 'done');
  assert.equal(aj.items[0].jobs, 1);
  const b = run('--db', dbFile, '--backlog', backlog, '--json');
  assert.equal(b.status, 0, b.stderr);
  const bj = JSON.parse(b.stdout);
  assert.equal(bj.items[0].status, 'pending');
  assert.equal(bj.items[0].jobs, 0);
  assert.equal('project' in bj, false);
  const t = run('--db', dbFile, '--backlog', backlog, '--project', 'cookbook');
  assert.equal(t.stdout.startsWith('Project: cookbook\nItems:'), true);
  assert.equal(run('--db', dbFile, '--backlog', backlog).stdout.startsWith('Items:'), true);
  const bad = run('--db', dbFile, '--backlog', backlog, '--project');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--project needs a value/);
  assert.match(bad.stderr, /\[--project <name>\]/);
});

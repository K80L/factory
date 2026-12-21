import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { EventRow } from '../kernel/db.ts';
import { main, parseArgs, renderText, summarizeProposals } from '../src/proposals.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'proposals.ts');

function ev(id: number, kind: string, data: string): EventRow {
  return { id, ts: 1000 + id, job_id: null, kind, data } as EventRow;
}
const j = (o: unknown): string => JSON.stringify(o);

const events: EventRow[] = [
  ev(1, 'proposal', j({ outcome: 'proposed', id: '1', title: 'F one' })),
  ev(2, 'exam', j({ round: 1, ok: true, id: '1' })),
  ev(3, 'item_added', j({ id: '1' })),
  ev(4, 'proposal', j({ outcome: 'proposed', id: '2', title: 'C one', project: 'cookbook' })),
  ev(5, 'exam', j({ round: 1, ok: false, id: '2', project: 'cookbook' })),
  ev(6, 'proposal', j({ outcome: 'rejected', id: '2', reason: 'bad', project: 'cookbook' })),
  ev(7, 'proposal', j({ outcome: 'skip', rationale: 'x', project: 5 })),
  ev(8, 'proposal', 'not json'),
  ev(9, 'exam', j({ round: 'strengthen', ok: true, project: 'cookbook' })),
  ev(10, 'proposal', j({ outcome: 'skip', rationale: 'y', project: 'Cookbook' })),
];

test('summarizeProposals: undefined project equals no argument', () => {
  assert.deepEqual(summarizeProposals(events, undefined, undefined), summarizeProposals(events));
  assert.equal(summarizeProposals(events).total, 4);
});

test('summarizeProposals: named project is exact and case-sensitive', () => {
  const s = summarizeProposals(events, undefined, 'cookbook');
  assert.equal(s.total, 1);
  assert.equal(s.outcomes.rejected, 1);
  assert.equal(s.examRounds.failed, 1);
  assert.equal(s.examRounds.ok, 0);
  assert.equal(s.strengthen.runs, 1);
  assert.equal(s.strengthen.ok, 1);
  assert.equal(summarizeProposals(events, undefined, 'Cookbook').total, 1);
  assert.equal(summarizeProposals(events, undefined, 'cook').total, 0);
});

test('summarizeProposals: factory selects missing, non-string or unparsable project', () => {
  const s = summarizeProposals(events, undefined, 'factory');
  assert.equal(s.examRounds.ok, 1);
  assert.equal(s.outcomes.accepted, 1);
  assert.equal(s.outcomes.skip, 1);
  assert.equal(s.strengthen.runs, 0);
  assert.equal(s.total, 2);
});

test('summarizeProposals: no matches gives empty funnel', () => {
  assert.deepEqual(summarizeProposals(events, undefined, 'nope'), summarizeProposals([]));
});

test('parseArgs: --project value and errors', () => {
  assert.equal(parseArgs(['--db', 'x', '--project', 'cookbook']).project, 'cookbook');
  assert.equal(parseArgs(['--db', 'x']).project, undefined);
  assert.throws(() => parseArgs(['--db', 'x', '--project']), /--project needs a value/);
  assert.throws(() => parseArgs(['--db', 'x', '--project', '']), /--project needs a value/);
});

test('renderText: Project: <name> directly under the title line', () => {
  const s = summarizeProposals([]);
  const lines = renderText(s, 'cookbook').split('\n');
  assert.match(lines[0], /^Proposals: /);
  assert.equal(lines[1], 'Project: cookbook');
  assert.equal(renderText(s), renderText(s, undefined));
  assert.ok(!renderText(s).includes('Project:'));
});

function makeDb(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proposals-project-')), 'factory.db');
  const db = new FactoryDb(file);
  db.event('proposal', { outcome: 'proposed', id: '1', title: 'F' }, null);
  db.event('proposal', { outcome: 'rejected', id: '1', reason: 'r' }, null);
  db.event('proposal', { outcome: 'skip', rationale: 'c', project: 'cookbook' }, null);
  db.close();
  return file;
}
const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });

test('CLI: --project text and --json output', () => {
  const file = makeDb();
  const t = run('--db', file, '--project', 'cookbook');
  assert.equal(t.status, 0);
  assert.equal(t.stdout.split('\n')[1], 'Project: cookbook');
  assert.match(t.stdout, /^Proposals: 1 /);
  const js = JSON.parse(run('--db', file, '--project', 'factory', '--json').stdout);
  assert.equal(js.project, 'factory');
  assert.equal(js.outcomes.rejected, 1);
  assert.equal(js.total, 1);
  const none = run('--db', file, '--project', 'ghost');
  assert.equal(none.status, 0);
  assert.match(none.stdout, /^Proposals: 0 /);
  const plain = JSON.parse(run('--db', file, '--json').stdout);
  assert.equal('project' in plain, false);
  assert.ok(!run('--db', file).stdout.includes('Project:'));
});

test('CLI: missing --project value exits non-zero with usage', () => {
  const file = makeDb();
  for (const args of [['--db', file, '--project'], ['--db', file, '--project', '']]) {
    const r = run(...args);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--project needs a value/);
    assert.match(r.stderr, /\[--project <name>\]/);
  }
  assert.equal(typeof main, 'function');
});

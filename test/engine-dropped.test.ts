import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { EventRow } from '../kernel/db.ts';
import { droppedProposals } from '../src/engine/dropped.ts';
import { answer } from '../src/engine/main.ts';
import { proposerPrompt } from '../src/engine/prompts.ts';

const REPO = path.join(import.meta.dirname, '..');
const MAIN = path.join(REPO, 'src', 'engine', 'main.ts');
const HEAD = '# Proposals that never reached the backlog';

let nextId = 1;
function ev(kind: string, data: unknown, id = nextId++): EventRow {
  return { id, ts: 1000 + id, job_id: null, kind, data: typeof data === 'string' ? data : JSON.stringify(data) };
}
const proposed = (id: unknown, title?: unknown) => ev('proposal', { outcome: 'proposed', id, title });

function entryLines(out: string): string[] {
  return out.split('\n').filter((l) => l.startsWith('- '));
}
function total(out: string): number {
  const t = out.split('\n').filter((l) => l.startsWith('Total:'));
  assert.equal(t.length, 1, 'exactly one Total line');
  return Number(t[0].slice('Total: '.length));
}

test('empty result: no events, and everything accepted', () => {
  assert.equal(droppedProposals([], []), '');
  const events = [proposed('013', 'A'), ev('item_added', { id: '013', title: 'A' }), proposed('014', 'B'), ev('item_added', { id: '014' })];
  assert.equal(droppedProposals(events, []), '');
  assert.equal(droppedProposals([ev('proposal', { outcome: 'skip' })], []), '');
});

test('each label, header first, Total, free text lines', () => {
  const events = [
    proposed('013', 'Cut off'),
    proposed('014', 'Rejected one'),
    ev('proposal', { outcome: 'rejected', id: '014', reason: 'overlaps 005' }),
    ev('proposal', { outcome: 'invalid', title: 'Bad', errors: ['no contract', 3] }),
    ev('proposal', { outcome: 'invalid' }),
  ];
  const out = droppedProposals(events, []);
  const lines = out.split('\n');
  assert.equal(lines[0], HEAD);
  assert.equal(total(out), 4);
  assert.deepEqual(entryLines(out), [
    '- invalid | - | - | -',
    '- invalid | - | Bad | no contract; 3',
    '- rejected | 014 | Rejected one | overlaps 005',
    '- unfinished | 013 | Cut off | -',
  ]);
  // Total precedes entries; anything between header and Total is free text.
  const ti = lines.findIndex((l) => l.startsWith('Total:'));
  assert.ok(lines.slice(ti + 1).every((l) => l.startsWith('- ')));
  assert.ok(lines.slice(1, ti).every((l) => !l.startsWith('- ')));
});

test('closing rules: skip, idless proposed, invalid close the open entry; unmatched rejection ignored', () => {
  const events = [
    proposed('020', 'X'),
    ev('proposal', { outcome: 'skip' }),
    ev('proposal', { outcome: 'rejected', id: '020', reason: 'late' }), // no open entry
    proposed('021', 'Y'),
    ev('proposal', { outcome: 'rejected', id: '099', reason: 'other' }), // not the open one
    ev('item_added', { id: '099' }),
    ev('proposal', { outcome: 'proposed' }), // closes 021
    ev('item_added', { id: '021' }),
    proposed('022', 'Z'),
    ev('proposal', { outcome: 'invalid', errors: 'not-an-array' }),
    ev('proposal', { outcome: 'rejected', id: '022', reason: 'r' }),
    proposed('023', 5),
    ev('proposal', { outcome: 'rejected', id: '023', reason: 7 }),
  ];
  assert.deepEqual(entryLines(droppedProposals(events, [])), [
    '- rejected | 023 | - | -',
    '- invalid | - | - | -',
    '- unfinished | 022 | Z | -',
    '- unfinished | 021 | Y | -',
    '- unfinished | 020 | X | -',
  ]);
});

test('a new proposal replaces the open entry, which stays unfinished', () => {
  const events = [proposed('030', 'A'), proposed('031', 'B'), ev('item_added', { id: '030' }), ev('item_added', { id: '031' })];
  assert.deepEqual(entryLines(droppedProposals(events, [])), ['- unfinished | 030 | A | -']);
});

test('ids in backlogIds are excluded', () => {
  const events = [proposed('012', 'In backlog'), proposed('013', 'Not')];
  const out = droppedProposals(events, ['012']);
  assert.equal(total(out), 1);
  assert.deepEqual(entryLines(out), ['- unfinished | 013 | Not | -']);
  assert.equal(droppedProposals(events, ['012', '013']), '');
});

test('events from another project are ignored', () => {
  const events = [
    proposed('040', 'Mine'),
    ev('proposal', { outcome: 'rejected', id: '040', reason: 'x', project: 'todo' }),
    ev('proposal', { outcome: 'proposed', id: '001', title: 'Theirs', project: 'todo' }),
    ev('item_added', { id: '040', project: 'todo' }),
    ev('job_start', { id: '040' }),
  ];
  assert.deepEqual(entryLines(droppedProposals(events, [])), ['- unfinished | 040 | Mine | -']);
});

test('unsorted input is processed by id; inputs are not modified', () => {
  const a = ev('proposal', { outcome: 'proposed', id: '050', title: 'A' }, 10);
  const r = ev('proposal', { outcome: 'rejected', id: '050', reason: 'dup' }, 11);
  const b = ev('proposal', { outcome: 'proposed', id: '051', title: 'B' }, 12);
  const add = ev('item_added', { id: '051' }, 13);
  const shuffled = [add, b, r, a];
  const copy = structuredClone(shuffled);
  const ids = ['x'];
  const out = droppedProposals(shuffled, ids);
  assert.deepEqual(entryLines(out), ['- rejected | 050 | A | dup']);
  assert.deepEqual(shuffled, copy);
  assert.deepEqual(ids, ['x']);
  assert.equal(droppedProposals(shuffled, ids), out);
});

test('newest first, limit, Total counts before limit', () => {
  const events: EventRow[] = [];
  for (let i = 0; i < 13; i++) events.push(proposed(`1${String(i).padStart(2, '0')}`, `T${i}`));
  const out = droppedProposals(events, []);
  assert.equal(total(out), 13);
  const lines = entryLines(out);
  assert.equal(lines.length, 10);
  assert.equal(lines[0], '- unfinished | 112 | T12 | -');
  assert.equal(lines[9], '- unfinished | 103 | T3 | -');
  const three = droppedProposals(events, [], 3);
  assert.equal(total(three), 13);
  assert.deepEqual(entryLines(three).map((l) => l.split(' | ')[1]), ['112', '111', '110']);
});

test('reason boundary: 200 kept, 201 cut with ellipsis', () => {
  const r200 = 'a'.repeat(200);
  const r201 = 'b'.repeat(201);
  const events = [
    proposed('060', 'x'),
    ev('proposal', { outcome: 'rejected', id: '060', reason: r200 }),
    proposed('061', 'y'),
    ev('proposal', { outcome: 'rejected', id: '061', reason: r201 }),
  ];
  const lines = entryLines(droppedProposals(events, []));
  assert.equal(lines[0], `- rejected | 061 | y | ${'b'.repeat(200)}…`);
  assert.equal(lines[1], `- rejected | 060 | x | ${r200}`);
});

test('whitespace collapses in title and reason; titles never cut', () => {
  const long = 'w '.repeat(150) + 'end';
  const events = [
    ev('proposal', { outcome: 'proposed', id: '070', title: `  Two\n\nlines\t here  ` }),
    ev('proposal', { outcome: 'rejected', id: '070', reason: ' too \n  big\r\n' }),
    proposed('071', long),
  ];
  const lines = entryLines(droppedProposals(events, []));
  assert.equal(lines[0], `- unfinished | 071 | ${long} | -`);
  assert.equal(lines[1], '- rejected | 070 | Two lines here | too big');
  // Whitespace runs before the 200 cut count as one character.
  const reason = ' '.repeat(50) + 'c'.repeat(100) + '\n\n\n' + 'd'.repeat(99);
  const out = droppedProposals([proposed('072', 't'), ev('proposal', { outcome: 'rejected', id: '072', reason })], []);
  assert.equal(entryLines(out)[0], `- rejected | 072 | t | ${'c'.repeat(100)} ${'d'.repeat(99)}`);
});

test('bad JSON and non-object data count as {}', () => {
  const events = [proposed('080', 'A'), ev('proposal', '{not json'), ev('item_added', '[1,2]'), ev('item_added', 'null'), ev('proposal', '"str"')];
  assert.deepEqual(entryLines(droppedProposals(events, [])), ['- unfinished | 080 | A | -']);
});

test('numeric ids are converted with String()', () => {
  const events = [
    proposed(90, 'Num'),
    ev('proposal', { outcome: 'rejected', id: 90, reason: 'n' }),
    proposed(91, 'Added'),
    ev('item_added', { id: '91' }),
    proposed('92', 'Mixed'),
    ev('item_added', { id: 92 }),
    proposed(93, 'Excluded'),
    proposed({ x: 1 }, 'Object id'), // invalid id: closes 93, creates nothing
    ev('item_added', { id: 93 }),
  ];
  const out = droppedProposals(events, ['93']);
  assert.deepEqual(entryLines(out), ['- rejected | 90 | Num | n']);
});

// --- prompt and CLI ---

const items = [{ id: '001', title: 'First', status: 'done', source: 'human' }];
const factoryReq = { op: 'proposer', charter: 'C', items, snapshotDb: '/x.db' };

test('answer(): block sits between backlog list and How to decide; otherwise unchanged', () => {
  const base = proposerPrompt('C', items as any, '/x.db');
  assert.equal(answer(factoryReq).prompt, base);
  assert.equal(answer(factoryReq, { events: [] }).prompt, base);
  const events = [proposed('012', 'Dropped idea'), proposed('001', 'Accepted later')];
  const block = droppedProposals(events, ['001']);
  const p = answer(factoryReq, { events }).prompt;
  assert.equal(p.split(HEAD).length, 2, 'block appears once');
  assert.ok(p.indexOf('# Backlog so far') < p.indexOf(HEAD));
  assert.ok(p.indexOf(HEAD) < p.indexOf('# How to decide'));
  assert.equal(p.replace(`\n\n${block}`, ''), base);
  assert.ok(!p.includes('| 001 |'));
  // Everything else ignores ctx.
  const project = { name: 'todo', about: 'a', stack: 's', setup: '', test: 'npm test', protected: [], writable: ['src'], network: false, registries: [] };
  const preq = { ...factoryReq, project };
  assert.equal(answer(preq, { events }).prompt, answer(preq).prompt);
  const breq = { op: 'builder', item: { id: '042', title: 'T', body: 'b' }, attempt: 1 };
  assert.equal(answer(breq, { events }).prompt, answer(breq).prompt);
});

function tempDb(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-dropped-'));
  const file = path.join(dir, 'factory.db');
  const db = new FactoryDb(file);
  db.event('proposal', { outcome: 'proposed', id: '012', title: 'Builder prompt: planted bugs' });
  db.event('proposal', { outcome: 'proposed', id: '013', title: 'Added one' });
  db.event('item_added', { id: '013', title: 'Added one' });
  db.event('proposal', { outcome: 'invalid', title: 'Broken', errors: ['missing contract'] });
  db.close();
  return { dir, file };
}

function runCli(main: string, req: object, env: Record<string, string>) {
  const r = spawnSync(process.execPath, ['--no-warnings', main], { input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, ...env } });
  return r;
}

test('CLI: factory proposer request gets the block from FACTORY_DB', () => {
  const { dir, file } = tempDb();
  try {
    const r = runCli(MAIN, factoryReq, { FACTORY_ROOT: REPO, FACTORY_DB: file });
    assert.equal(r.status, 0, r.stderr);
    const p = JSON.parse(r.stdout).prompt;
    assert.ok(p.includes(HEAD));
    assert.ok(p.includes('- unfinished | 012 | Builder prompt: planted bugs | -'));
    assert.ok(p.includes('- invalid | - | Broken | missing contract'));
    assert.ok(!p.includes('| 013 |'));
    // FACTORY_ROOT unset: falls back to ../../kernel/db.ts relative to main.ts.
    const r2 = runCli(MAIN, factoryReq, { FACTORY_ROOT: '', FACTORY_DB: file });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(JSON.parse(r2.stdout).prompt, p);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: no block for a project proposer request', () => {
  const { dir, file } = tempDb();
  try {
    const project = { name: 'todo', about: 'a', stack: 's', setup: '', test: 'npm test', protected: [], writable: ['src'], network: false, registries: [] };
    const req = { ...factoryReq, project };
    const r = runCli(MAIN, req, { FACTORY_ROOT: REPO, FACTORY_DB: file });
    assert.equal(r.status, 0, r.stderr);
    const old = process.env.FACTORY_ROOT;
    process.env.FACTORY_ROOT = REPO;
    try {
      assert.equal(JSON.parse(r.stdout).prompt, answer(req).prompt);
    } finally {
      if (old === undefined) delete process.env.FACTORY_ROOT;
      else process.env.FACTORY_ROOT = old;
    }
    assert.ok(!JSON.parse(r.stdout).prompt.includes(HEAD));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: missing DB, empty FACTORY_DB, or unreachable kernel give exit 0 and no block', () => {
  const base = answer(factoryReq).prompt;
  for (const env of [
    { FACTORY_ROOT: REPO, FACTORY_DB: path.join(os.tmpdir(), 'does-not-exist-engine-dropped', 'x.db') },
    { FACTORY_ROOT: REPO, FACTORY_DB: '' },
    { FACTORY_ROOT: path.join(os.tmpdir(), 'no-such-root-engine-dropped'), FACTORY_DB: '/nope.db' },
  ]) {
    const r = runCli(MAIN, factoryReq, env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).prompt, base);
  }
  const bad = runCli(MAIN, { op: 'nope' }, { FACTORY_ROOT: REPO, FACTORY_DB: '' });
  assert.equal(bad.status, 1);
  const badJson = spawnSync(process.execPath, [MAIN], { input: '{', encoding: 'utf8' });
  assert.equal(badJson.status, 1);
  assert.ok(badJson.stderr.length > 0);
});

test('CLI: a copy of src/ alone, run from a temp dir, still reads the DB via FACTORY_ROOT', () => {
  const { dir, file } = tempDb();
  try {
    const copy = path.join(dir, 'copy');
    fs.cpSync(path.join(REPO, 'src'), path.join(copy, 'src'), { recursive: true });
    const main = path.join(copy, 'src', 'engine', 'main.ts');
    const r = runCli(main, factoryReq, { FACTORY_ROOT: REPO, FACTORY_DB: file });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).prompt.includes('- unfinished | 012 |'));
    const b = runCli(main, { op: 'builder', item: { id: '042', title: 'T', body: 'b' } }, { FACTORY_ROOT: REPO, FACTORY_DB: file });
    assert.equal(b.status, 0, b.stderr);
    assert.match(JSON.parse(b.stdout).prompt, /042/);
    // No kernel next to the copy and no FACTORY_ROOT: still exit 0, no block.
    const n = runCli(main, factoryReq, { FACTORY_ROOT: '', FACTORY_DB: file });
    assert.equal(n.status, 0, n.stderr);
    assert.equal(JSON.parse(n.stdout).prompt, answer(factoryReq).prompt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

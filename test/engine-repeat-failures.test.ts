import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { answer } from '../src/engine/main.ts';
import { builderPrompt } from '../src/engine/prompts.ts';
import { repeatedFailures } from '../src/engine/repeat-failures.ts';

const H = '# Tests that keep failing';
const fail = (...names: string[]) => names.map((n) => `✖ ${n} (1.23ms)`).join('\n');

test('name in two of three texts counts 2, single dropped', () => {
  const out = repeatedFailures([fail('a', 'b'), fail('a'), fail('c')]);
  assert.equal(
    out,
    `${H}\nThese tests failed on 3 earlier attempts at this item. Changing details around the same approach did not fix them. Re-read the contract lines these tests check and change how you read them before you write code.\n- a (2 attempts)`,
  );
});

test('once-only, empty inputs give empty string', () => {
  assert.equal(repeatedFailures([fail('a'), fail('b')]), '');
  assert.equal(repeatedFailures([]), '');
  assert.equal(repeatedFailures(['']), '');
});

test('repeat inside one text counts once; tap format; em dash; ordering', () => {
  assert.equal(repeatedFailures([fail('a', 'a', 'a')]), '');
  const out = repeatedFailures(['not ok 1 - x — y\n' + fail('b'), fail('b', 'a'), 'not ok 1 - x — y\n' + fail('a', 'b'), fail('a')]);
  const bullets = out.split('\n').slice(2);
  assert.deepEqual(bullets, ['- b (3 attempts)', '- a (3 attempts)', '- 1 - x - y (2 attempts)']);
  assert.ok(!out.includes('—'));
});

test('tap names are counted with em dash replaced', () => {
  const out = repeatedFailures(['not ok 1 - x — y', 'not ok 1 - x — y']);
  assert.ok(out.endsWith('\n- 1 - x - y (2 attempts)'));
});

test('first appearance breaks ties; more than 8 are summarised', () => {
  const names = Array.from({ length: 9 }, (_, i) => `t${i}`);
  const out = repeatedFailures([fail(...names), fail(...names)]);
  const bullets = out.split('\n').slice(2);
  assert.equal(bullets.length, 9);
  assert.equal(bullets[0], '- t0 (2 attempts)');
  assert.equal(bullets[7], '- t7 (2 attempts)');
  assert.equal(bullets[8], '- ... and 1 more');
  assert.ok(!out.endsWith('\n'));
});

test('bullets are cut to 200 characters', () => {
  const long = 'x'.repeat(300);
  const bullets = repeatedFailures([fail(long), fail(long)]).split('\n').slice(2);
  assert.equal(bullets[0].length, 200);
});

function tempDb(): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'rf-')), 'f.db');
  const db = new FactoryDb(file);
  const mk = (status: string, failure: string | null, item = '30') => {
    const id = db.createJob(item, 1 as any);
    db.updateJob(id, { status, failure } as any);
  };
  mk('failed', fail('shared', 'one'));
  mk('errored', fail('shared'));
  mk('limited', fail('shared'));
  mk('failed', fail('shared'));
  mk('failed', fail('other'), '31');
  db.close();
  return file;
}

const req = (attempt: number) => ({
  op: 'builder',
  attempt,
  item: { id: '30', title: 't', body: 'b' },
  previousFailure: fail('shared'),
});

test('answer includes section from DB at attempt 3, ignoring errored/limited', () => {
  const old = { ...process.env };
  process.env.FACTORY_DB = tempDb();
  delete process.env.FACTORY_ROOT;
  try {
    const p = answer(req(3)).prompt;
    assert.ok(p.includes(`${H}\nThese tests failed on 2 earlier attempts`));
    assert.ok(p.includes('- shared (2 attempts)'));
    assert.ok(!p.includes('- one'));
    assert.ok(p.indexOf(H) > p.indexOf('# Your previous attempt was rejected'));
    assert.ok(!answer(req(2)).prompt.includes(H));
  } finally {
    process.env.FACTORY_DB = old.FACTORY_DB;
    if (old.FACTORY_DB === undefined) delete process.env.FACTORY_DB;
  }
});

test('answer works with FACTORY_ROOT set', () => {
  process.env.FACTORY_DB = tempDb();
  process.env.FACTORY_ROOT = path.join(import.meta.dirname, '..');
  try {
    assert.ok(answer(req(4)).prompt.includes(H));
  } finally {
    delete process.env.FACTORY_DB;
    delete process.env.FACTORY_ROOT;
  }
});

test('no DB or missing DB gives no section and no throw', () => {
  delete process.env.FACTORY_DB;
  assert.ok(!answer(req(3)).prompt.includes(H));
  process.env.FACTORY_DB = path.join(tmpdir(), 'nope-missing', 'x.db');
  try {
    assert.ok(!answer(req(3)).prompt.includes(H));
  } finally {
    delete process.env.FACTORY_DB;
  }
});

test('builderPrompt appends repeated only on a retry and only when non-empty', () => {
  const item = { id: '1', title: 't', body: 'b' } as any;
  const base = builderPrompt(item, 'boom');
  assert.equal(builderPrompt(item, 'boom', ''), base);
  assert.equal(builderPrompt(item, 'boom', 'REP'), `${base}\nREP`);
  assert.equal(builderPrompt(item, undefined, 'REP'), builderPrompt(item));
});

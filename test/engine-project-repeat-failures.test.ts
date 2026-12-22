import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import { answer } from '../src/engine/main.ts';
import { repeatedFailures, withRepeatedBlock } from '../src/engine/repeat-failures.ts';

const H = '# Tests that keep failing';
const bullets = (t: string) => t.split('\n').slice(2);

test('FAIL lines: spaces, timing removed, whole path kept', () => {
  const out = repeatedFailures(['FAIL  src/a.test.ts > login > rejects bad csrf', '  FAIL    src/a.test.ts > login > rejects bad csrf 12ms']);
  assert.ok(out.startsWith(H));
  assert.deepEqual(bullets(out), ['- src/a.test.ts > login > rejects bad csrf (2 attempts)']);
  assert.ok(repeatedFailures(['FAIL x', 'FAIL x 1.5ms']).includes('- x (2 attempts)'));
  assert.equal(repeatedFailures(['FAIL', 'FAIL ']), '');
  assert.equal(repeatedFailures(['FAILED a', 'FAILED a']), '');
});

test('x and cross markers with timings', () => {
  const out = repeatedFailures(['  × a 5ms\n✗ b (5ms)\n× c', '× a (5ms)\n✗ b 5ms\n✗ c']);
  assert.deepEqual(bullets(out), ['- a (2 attempts)', '- b (2 attempts)', '- c (2 attempts)']);
  assert.equal(repeatedFailures(['×a', '×a', '✗', '✗']), '');
});

test('existing markers still work and one attempt is not enough', () => {
  assert.deepEqual(bullets(repeatedFailures(['✖ q (1ms)\nnot ok 1 - z', '✖ q\nnot ok 1 - z'])), ['- q (2 attempts)', '- 1 - z (2 attempts)']);
  assert.equal(repeatedFailures(['FAIL a > b']), '');
});

test('withRepeatedBlock placement', () => {
  assert.equal(withRepeatedBlock('p', '', 'b'), 'p');
  assert.equal(withRepeatedBlock('x\nBODY\n\n# Rules\nr', 'BLK', 'BODY'), 'x\nBODY\n\nBLK\n\n# Rules\nr');
  assert.equal(withRepeatedBlock('no rules', 'BLK', 'b'), 'no rules\n\nBLK');
});

const proj = { name: 'cookbook', about: 'a', stack: 's', setup: null, test: 'npx vitest run', protected: ['x'], writable: null, network: false, registries: [] };
const vitest = (t: string) => `FAIL  src/a.test.ts > login > rejects bad csrf\n × other ${t}\nFAIL  src/a.test.ts > login > rejects bad csrf 3ms`;

function tempDb(item: string): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'prf-')), 'f.db');
  const db = new FactoryDb(file);
  for (const [st, f] of [['failed', vitest('1ms')], ['failed', vitest('2ms')], ['errored', vitest('3ms')]] as const) {
    const id = db.createJob(item, 1 as any);
    db.updateJob(id, { status: st, failure: f } as any);
  }
  db.close();
  return file;
}
const req = (attempt: number | undefined, id = 'cookbook:012') => ({
  op: 'builder', project: proj, attempt, item: { id, title: 't', body: 'do the thing' }, previousFailure: 'boom',
});
function withEnv(db: string | undefined, fn: () => void) {
  const old = { ...process.env };
  if (db) process.env.FACTORY_DB = db; else delete process.env.FACTORY_DB;
  delete process.env.FACTORY_ROOT;
  try { fn(); } finally {
    if (old.FACTORY_DB === undefined) delete process.env.FACTORY_DB; else process.env.FACTORY_DB = old.FACTORY_DB;
    if (old.FACTORY_ROOT !== undefined) process.env.FACTORY_ROOT = old.FACTORY_ROOT;
  }
}

test('project builder at attempt 3 gets the block before # Rules, with : in id', () => {
  withEnv(tempDb('cookbook:012'), () => {
    for (const a of [3, 5]) {
      const p = answer(req(a)).prompt;
      assert.ok(p.includes(`${H}\nThese tests failed on 2 earlier attempts`));
      assert.ok(p.includes('- src/a.test.ts > login > rejects bad csrf (2 attempts)'));
      assert.ok(p.includes('- other (2 attempts)'));
      assert.ok(p.indexOf(H) < p.indexOf('\n# Rules\n'));
      assert.ok(p.indexOf(H) > p.indexOf('do the thing'));
    }
    assert.ok(!answer(req(2)).prompt.includes(H));
    assert.ok(!answer(req(undefined)).prompt.includes(H));
    assert.ok(!answer(req(3, 'cookbook:013')).prompt.includes(H));
  });
});

test('no failures, missing DB or unset FACTORY_DB gives a prompt without the block', () => {
  withEnv(undefined, () => {
    const p = answer(req(3)).prompt;
    assert.ok(p.includes('cookbook') && !p.includes(H));
  });
  withEnv(path.join(tmpdir(), 'nope-missing', 'x.db'), () => {
    assert.ok(!answer(req(3)).prompt.includes(H));
  });
  withEnv(tempDb('cookbook:001'), () => {
    assert.ok(!answer(req(3)).prompt.includes(H));
  });
});

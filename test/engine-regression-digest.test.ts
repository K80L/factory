import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { regressionDigest } from '../src/engine/regression-digest.ts';
import { builderPrompt } from '../src/engine/prompts.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const H = '# Regression failure (digest)';
const NODE_LINE = 'The detail was cut short, so run `node --test test/` yourself to see which tests fail.';
const real = (ids: string) =>
  `gate "regression" failed: this change breaks finished items (${ids}):\n…ode:internal/test_runner\n✖ something (1ms)\n`;

test('realistic failure: heading, ids in order, node --test line, short', () => {
  const out = regressionDigest(real('013, 014, 017'));
  const lines = out.split('\n');
  assert.equal(lines[0], H);
  assert.equal(lines[1], 'Broken finished items: 013, 014, 017');
  assert.equal(lines[2], NODE_LINE);
  assert.equal(lines.length, 4);
  assert.match(lines[3], /compare earlier output exactly/);
  assert.match(lines[3], /do not change text that existing code already produces for existing inputs/);
  assert.match(lines[3], /new optional input that existing callers do not pass/);
  assert.ok(out.length <= 1500);
  assert.ok(!out.includes('—'));
});

test('returns empty string when not a regression failure', () => {
  assert.equal(regressionDigest(), '');
  assert.equal(regressionDigest(undefined), '');
  assert.equal(regressionDigest(''), '');
  assert.equal(regressionDigest('  \n\t'), '');
  assert.equal(regressionDigest('gate "holdout" failed: 2 checks fail'), '');
  assert.equal(regressionDigest('✖ a (1ms)\n✖ b\nnot ok 3 - c'), '');
});

test('more than 10 ids are truncated; exactly 10 are not; duplicates once', () => {
  const ids = Array.from({ length: 13 }, (_, i) => String(100 + i));
  const out = regressionDigest(real(ids.join(', ')));
  assert.equal(out.split('\n')[1], 'Broken finished items: ' + ids.slice(0, 10).join(', ') + ', and 3 more');
  const eleven = regressionDigest(real(ids.slice(0, 11).join(',')));
  assert.ok(eleven.includes('109, and 1 more'));
  const ten = regressionDigest(real(ids.slice(0, 10).join(', ')));
  assert.ok(!ten.includes('more'));
  assert.equal(regressionDigest(real('001, 002, 001, 002, 003')).split('\n')[1], 'Broken finished items: 001, 002, 003');
  assert.ok(!regressionDigest(real(Array(15).fill('007').join(', '))).includes('more'));
});

test('ids with colons and underscores; invalid pieces are dropped; first list only', () => {
  const out = regressionDigest('this change breaks finished items (cook:007, a_b-c, bad id, !x):\nfoo (1, 2)');
  assert.equal(out.split('\n')[1], 'Broken finished items: cook:007, a_b-c');
});

test('header without ids: no Broken line, last two lines kept', () => {
  for (const t of ['this change breaks finished items ():', 'this change breaks finished items (', 'this change breaks finished items (, !!):']) {
    const out = regressionDigest(t);
    const lines = out.split('\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[0], H);
    assert.equal(lines[1], NODE_LINE);
    assert.ok(!out.includes('Broken finished items'));
  }
});

test('unterminated list stops at the end of the line', () => {
  assert.equal(regressionDigest('this change breaks finished items (001, 002\nnext 003').split('\n')[1], 'Broken finished items: 001, 002');
});

test('result is at most 1500 characters with long ids', () => {
  const ids = Array.from({ length: 30 }, (_, i) => ('x'.repeat(98) + i).slice(0, 100));
  assert.ok(regressionDigest(real(ids.join(', '))).length <= 1500);
});

const item = { id: '7', title: 'T', body: 'BODY' };
const brief = {
  name: 'proj', about: 'a', stack: 's', setup: null, test: null,
  protected: [], writable: null, network: false, registries: [],
};

test('prompt functions add the section only for regression failures', () => {
  const fail = real('013, 014');
  for (const build of [(f?: string) => builderPrompt(item, f), (f?: string) => projectBuilderPrompt(brief, item, f)]) {
    const withDigest = build(fail);
    assert.equal(withDigest.split(H).length - 1, 1);
    assert.ok(withDigest.indexOf(H) > withDigest.indexOf('# Your previous attempt was rejected'));
    assert.equal(withDigest.replace('\n' + regressionDigest(fail) + '\n', ''), build(fail.replace('breaks', 'braeks')).replace('braeks', 'breaks'));
    assert.ok(!build().includes(H));
    assert.ok(!build('✖ x\nboom').includes(H));
  }
});

function run(req: object): string {
  const env = { ...process.env };
  delete env.FACTORY_ROOT;
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'engine', 'main.ts')], {
    input: JSON.stringify(req), encoding: 'utf8', env,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).prompt;
}

for (const [label, extra] of [['factory', {}], ['project', { project: brief }]] as const) {
  test('main.ts ' + label + ' builder request', () => {
    const fail = real('013, 014');
    const base = { op: 'builder', item, attempt: 2, ...extra };
    const withDigest = run({ ...base, previousFailure: fail });
    assert.equal(withDigest.split(H).length - 1, 1);
    assert.ok(withDigest.includes('Broken finished items: 013, 014'));
    const plain = run({ ...base });
    assert.ok(!plain.includes(H));
    assert.equal(plain, run({ ...base, previousFailure: undefined }));
    assert.ok(!run({ ...base, previousFailure: '✖ x\nboom' }).includes(H));
    assert.equal(
      withDigest.replace('\n' + regressionDigest(fail) + '\n', ''),
      run({ ...base, previousFailure: fail.replace('breaks', 'braeks') }).replace('braeks', 'breaks'),
    );
  });
}

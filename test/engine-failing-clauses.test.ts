import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failingClauses } from '../src/engine/failing-clauses.ts';
import { answer } from '../src/engine/main.ts';

const H = '# Contract clauses behind the failing tests';
const body = '## Contract\n- Skips done items and other-project items\n  * Prints a summary table with totals\n- Exits non-zero on bad input\n';

test('example mapping with line prefix and ms removed', () => {
  const out = failingClauses(body, '  ✖ skips done, other-project, empty items (1ms)\n✔ ok (2ms)');
  assert.equal(out, `${H}\n- skips done, other-project, empty items -> Skips done items and other-project items`);
});

test('blank, null, undefined, no names, no match give empty', () => {
  assert.equal(failingClauses(body), '');
  assert.equal(failingClauses(body, null), '');
  assert.equal(failingClauses(body, '  \n'), '');
  assert.equal(failingClauses(body, '✔ fine (1ms)'), '');
  assert.equal(failingClauses(body, '✖ skips unrelated (1ms)'), '');
  assert.equal(failingClauses(body, '✖ nothing here at all'), '');
});

test('not ok prefix, decimal ms, duplicates, star bullets, ties to earliest', () => {
  const f = 'not ok 1 - prints summary table totals\n✖ prints summary table totals (1.5ms)\nnot ok 1 - prints summary table totals';
  assert.equal(
    failingClauses(body, f),
    `${H}\n- 1 - prints summary table totals -> Prints a summary table with totals\n- prints summary table totals -> Prints a summary table with totals`,
  );
  const tie = failingClauses('- alpha beta gamma\n- alpha beta delta\n', '✖ alpha beta');
  assert.equal(tie, `${H}\n- alpha beta -> alpha beta gamma`);
});

test('score boundary: one shared token no, two yes; short tokens ignored', () => {
  assert.equal(failingClauses('- exits fast\n', '✖ exits slow'), '');
  assert.equal(failingClauses('- exits fast\n', '✖ exits fast'), `${H}\n- exits fast -> exits fast`);
  assert.equal(failingClauses('- it is on at xx\n', '✖ it is on at xx'), '');
  assert.equal(failingClauses('- abc abc def\n', '✖ ABC, def'), `${H}\n- ABC, def -> abc abc def`);
});

test('max 6 lines and 300 chars per line', () => {
  const b = Array.from({ length: 8 }, (_, i) => `- word${i} common${i}`).join('\n');
  const f = Array.from({ length: 8 }, (_, i) => `✖ word${i} common${i}`).join('\n');
  assert.equal(failingClauses(b, f).split('\n').length, 7);
  const long = 'x'.repeat(400);
  const out = failingClauses(`- foo bar ${long}\n`, '✖ foo bar');
  assert.equal(out.split('\n')[1].length, 300);
});

const item = { id: '051', title: 'T', body: '- Skips done items and other-project items' };
const fail = '✖ skips done, other-project, empty items (1ms)';

test('answer wires block after item body, once', () => {
  const p = answer({ op: 'builder', item, attempt: 2, previousFailure: fail }).prompt;
  assert.equal(p.split(H).length, 2);
  assert.ok(p.indexOf(`# Backlog item 051: T\n\n${item.body}`) < p.indexOf(H));
  assert.ok(p.includes(item.body));
  const d = p.indexOf('# Failing tests (digest)');
  if (d >= 0) assert.ok(p.indexOf(H) < d);
});

test('answer omits block without failure or without match', () => {
  assert.ok(!answer({ op: 'builder', item, attempt: 1 }).prompt.includes(H));
  assert.ok(!answer({ op: 'builder', item, attempt: 2, previousFailure: '✖ zzz' }).prompt.includes(H));
});

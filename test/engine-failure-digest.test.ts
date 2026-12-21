import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { failureDigest } from '../src/engine/failure-digest.ts';
import { builderPrompt } from '../src/engine/prompts.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const H = '# Failing tests (digest)';

test('spec output: failing names in order, timing removed', () => {
  const text = [
    '✔ ok one (0.5ms)',
    '  ✖ alpha fails (1.22ms)',
    '✔ ok two (1ms)',
    '✔ ok three (1ms)',
    '✖ beta fails (3ms)',
    '✔ ok four (1ms)',
    '    ✖ gamma fails (10.5ms)',
    '✔ ok five',
  ].join('\n');
  assert.equal(failureDigest(text), `${H}\n- alpha fails\n- beta fails\n- gamma fails`);
});

test('TAP not ok lines', () => {
  assert.equal(failureDigest('ok 1 - a\nnot ok 2 - b thing\n  not ok 3 - c'), `${H}\n- 2 - b thing\n- 3 - c`);
});

test('duplicates listed once; empty names skipped; CRLF; em dash replaced', () => {
  const out = failureDigest('✖ x (1ms)\r\n✖ x\r\n✖ \r\n✖ a — b\r\n');
  assert.equal(out, `${H}\n- x\n- a - b`);
  assert.ok(!out.includes('—'));
});

test('only trailing timing is removed', () => {
  assert.equal(failureDigest('✖ f (1ms) more (2ms)'), `${H}\n- f (1ms) more`);
  assert.equal(failureDigest('✖ f (abcms)'), `${H}\n- f (abcms)`);
});

test('12 distinct failures give 10 bullets and "and 2 more"', () => {
  const text = Array.from({ length: 12 }, (_, i) => `✖ t${i}`).join('\n');
  const lines = failureDigest(text).split('\n');
  assert.equal(lines.length, 12);
  assert.equal(lines[1], '- t0');
  assert.equal(lines[10], '- t9');
  assert.equal(lines[11], '- ... and 2 more');
  const ten = failureDigest(Array.from({ length: 10 }, (_, i) => `✖ t${i}`).join('\n'));
  assert.equal(ten.split('\n').length, 11);
  assert.ok(!ten.includes('more'));
});

test('long names are cut and the total is bounded', () => {
  const one = failureDigest(`✖ ${'x'.repeat(5000)}`).split('\n');
  assert.equal(one[1].length, 200);
  const many = failureDigest(Array.from({ length: 12 }, (_, i) => `✖ ${i}${'y'.repeat(5000)}`).join('\n'));
  assert.ok(many.length <= 1500);
  assert.ok(many.length > 1400);
});

test('empty, whitespace, undefined and no failures give empty string', () => {
  assert.equal(failureDigest(), '');
  assert.equal(failureDigest(undefined), '');
  assert.equal(failureDigest(''), '');
  assert.equal(failureDigest('  \n\t '), '');
  assert.equal(failureDigest('✔ fine\nok 1 - fine\nError: boom'), '');
  assert.equal(failureDigest('x ✖ not at start'), '');
});

const brief = {
  name: 'proj', about: 'a', stack: 's', setup: null, test: null,
  protected: [], writable: null, network: false, registries: [],
};
const item = { id: '7', title: 'T', body: 'BODY' };

for (const [label, build] of [
  ['builderPrompt', (f?: string) => builderPrompt(item, f)],
  ['projectBuilderPrompt', (f?: string) => projectBuilderPrompt(brief, item, f)],
] as const) {
  test(`${label}: no digest leaves the prompt as before`, () => {
    const raw = 'Error: boom\nno test names here';
    const out = build(raw);
    assert.ok(!out.includes(H));
    assert.ok(out.includes(`This is why it failed:\n\n\`\`\`\n${raw}\n\`\`\`\n`));
    assert.ok(!build().includes('previous attempt'));
    assert.ok(!build('').includes('previous attempt'));
  });
  test(`${label}: digest comes before the raw fence`, () => {
    const raw = '✖ foo (1ms)\nstack';
    const out = build(raw);
    assert.ok(out.includes(`why it failed:\n\n${H}\n- foo\n\n\`\`\`\n${raw}\n\`\`\`\n`));
    assert.ok(out.includes('Backlog item 7'));
    assert.ok(out.includes('# Rules'));
  });
  test(`${label}: raw text keeps its 4000 cap`, () => {
    const out = build(`✖ foo\n${'z'.repeat(6000)}`);
    assert.ok(!out.includes('z'.repeat(4000)));
    assert.ok(out.includes('z'.repeat(3990)));
  });
}

test('spec reporter message is attached, stack line ignored', () => {
  const t = '✖ parses flags (1.2ms)\n  AssertionError [ERR_ASSERTION]: expected exit code 2, got 0\n      at foo (file.ts:1:1)';
  assert.equal(failureDigest(t), `${H}\n- parses flags: expected exit code 2, got 0`);
  assert.equal(failureDigest('✖ a\n  Error: plain  \t  boom — x'), `${H}\n- a: plain boom - x`);
});

test('TAP error: message with quotes', () => {
  assert.equal(failureDigest("not ok 1 - a\n  error: 'bad thing'"), `${H}\n- 1 - a: bad thing`);
  assert.equal(failureDigest('not ok 1 - a\n  error: "bad"'), `${H}\n- 1 - a: bad`);
  assert.equal(failureDigest('not ok 1 - a\n  error: "mixed\''), `${H}\n- 1 - a: "mixed'`);
  assert.equal(failureDigest("not ok 1 - a\n  error: '\"x\"'"), `${H}\n- 1 - a: "x"`);
  assert.equal(failureDigest("not ok 1 - a\n  error: ''"), `${H}\n- 1 - a`);
  assert.equal(failureDigest("not ok 1 - a\n  error: '"), `${H}\n- 1 - a: '`);
});

test('duplicate name: first occurrence without message, later one with', () => {
  assert.equal(failureDigest('✖ d\n✖ e\n  Error: e msg\n✖ d\n  Error: d msg'), `${H}\n- d: d msg\n- e: e msg`);
  assert.equal(failureDigest('✖ d\n  Error: first\n✖ d\n  Error: second'), `${H}\n- d: first`);
});

test('names without a message, and messages go to the nearest name', () => {
  assert.equal(failureDigest('✖ a\n✖ b\n  AssertionError: for b'), `${H}\n- a\n- b: for b`);
  assert.equal(failureDigest('Error: early\n✖ a\n  something\n  Error'), `${H}\n- a`);
  assert.equal(failureDigest('✖ a\n  Error: \n  Error: second'), `${H}\n- a`);
  assert.equal(failureDigest('✖ \n  Error: orphan\n✖ a'), `${H}\n- a`);
  assert.equal(failureDigest('✖ a\n  TypeError: nope\n  note: x'), `${H}\n- a`);
});

test('bullet with message is capped at 200 characters', () => {
  const out = failureDigest(`✖ a\n  Error: ${'m'.repeat(500)}`).split('\n');
  assert.equal(out[1].length, 200);
  assert.ok(out[1].startsWith('- a: mmm'));
});

test('builderPrompt includes the assertion message', () => {
  const out = builderPrompt(item, '✖ foo (1ms)\n  AssertionError: expected 2 got 0');
  assert.ok(out.includes(`${H}\n- foo: expected 2 got 0`));
  assert.ok(projectBuilderPrompt(brief, item, '✖ foo\n  Error: zap').includes('- foo: zap'));
});

test('main.ts end to end with FACTORY_ROOT unset', () => {
  const env = { ...process.env };
  delete env.FACTORY_ROOT;
  const req = { op: 'builder', item, attempt: 2, previousFailure: '✖ foo (1ms)\nboom' };
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'engine', 'main.ts')], {
    input: JSON.stringify(req), encoding: 'utf8', env,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).prompt.includes('- foo'));
});

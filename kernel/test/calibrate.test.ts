import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseChangedLines } from '../git.ts';
import { calibrate } from '../calibrate.ts';

test('changed lines: added and changed lines in the new version, per file; deletions add nothing', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -3 +3 @@ x',
    '-old',
    '+new',
    '@@ -10,0 +11,3 @@',
    '+a', '+b', '+c',
    '@@ -20,2 +23,0 @@',
    '-gone', '-gone',
    'diff --git a/src/new.ts b/src/new.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/new.ts',
    '@@ -0,0 +1,2 @@',
    '+x', '+y',
    'diff --git a/src/del.ts b/src/del.ts',
    '--- a/src/del.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-x', '-y',
  ].join('\n');
  const m = parseChangedLines(diff);
  assert.deepEqual([...m.get('src/a.ts')!].sort((a, b) => a - b), [3, 11, 12, 13]);
  assert.deepEqual([...m.get('src/new.ts')!], [1, 2]);
  assert.ok(!m.has('src/del.ts'));
  assert.equal(parseChangedLines('').size, 0);
});

test('calibration plants bugs only on lines the job added or changed, not in older code in the same file', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cal-')));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'src'));
  // Older code with plenty to mutate, which the new item's checks don't test.
  const old = Array.from({ length: 12 }, (_, i) => `export function old${i}(a: number) { return a > ${i} && a < ${i + 10} ? 'yes${i}' : 'no'; }`).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'src/shared.ts'), old);
  g('add', '-A'); g('commit', '-q', '-m', 'old code');
  g('checkout', '-q', '-b', 'job');
  // The job adds one function to the same file.
  fs.appendFileSync(path.join(dir, 'src/shared.ts'), "export function greet(name: string) { return name === '' ? 'nobody' : 'hello ' + name; }\n");
  g('commit', '-qam', 'job: greet');
  const checks = path.join(dir, '..', path.basename(dir) + '-checks.test.ts');
  fs.writeFileSync(checks, `import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
const { greet } = await import(path.join(process.env.FACTORY_SUBJECT, 'src/shared.ts'));
test('greets', () => assert.equal(greet('bob'), 'hello bob'));
test('nobody', () => assert.equal(greet(''), 'nobody'));
test('one letter', () => assert.equal(greet('a'), 'hello a'));
`);
  const cal = await calibrate(dir, [checks], { max: 30, seed: 1, base: 'main' });
  assert.equal(cal.baselineOk, true);
  assert.ok(cal.total > 0 && cal.total < 12, `bugs only in the new line: ${cal.total}`);
  assert.equal(cal.score, 1, `checks of the new code catch every bug planted in it; survivors: ${cal.survivors.join(' | ')}`);
  assert.ok(cal.survivors.every((s) => /:13 /.test(s)));
  // Every line, as before, when given files without line numbers: the old code's bugs survive.
  const all = await calibrate(dir, [checks], { max: 60, seed: 1, files: ['src/shared.ts'] });
  assert.ok(all.total > cal.total && all.score < 0.5, `all lines: ${all.killed}/${all.total}`);
  // The tests that caught a planted bug are the ones testing the job's code.
  assert.ok(cal.catchers.length > 0 && cal.catchers.every((n) => ['greets', 'nobody', 'one letter'].includes(n)), `catchers: ${cal.catchers}`);
  // After strengthening: no bug the first run planted is planted again, shown or not.
  const first = await calibrate(dir, [checks], { max: 10, seed: 1, files: ['src/shared.ts'] });
  assert.ok(first.survivorKeys.length > 0 && first.plantedKeys.length === first.total);
  const again = await calibrate(dir, [checks], { max: 10, seed: 2, files: ['src/shared.ts'], exclude: first.plantedKeys });
  assert.equal(again.fresh, true);
  assert.ok(again.total > 0 && !again.plantedKeys.some((k) => first.plantedKeys.includes(k)), 'only bugs never planted before');
  // Unchanged checks re-measured after "strengthening" don't jump to 100% on the bugs they had already caught.
  const allOnce = await calibrate(dir, [checks], { max: 1000, seed: 1, files: ['src/shared.ts'] });
  const unchanged = await calibrate(dir, [checks], { max: 1000, seed: 2, files: ['src/shared.ts'], exclude: allOnce.plantedKeys });
  assert.equal(unchanged.fresh, false, 'every bug was planted already: all are reused');
  assert.equal(unchanged.score, allOnce.score, 'same checks, same bugs, same score');
  // Too few unseen bugs: the shown ones are used too, rather than scoring a near-empty sample.
  const { findMutants } = await import('../mutate.ts');
  const onNewLine = findMutants('src/shared.ts', fs.readFileSync(path.join(dir, 'src/shared.ts'), 'utf8')).filter((m) => m.line === 13);
  const keys = onNewLine.map((m) => `${m.file}:${m.offset}:${m.to}`);
  const small = await calibrate(dir, [checks], { max: 30, seed: 1, base: 'main', exclude: keys.slice(0, keys.length - 2) });
  assert.equal(small.fresh, false);
  assert.equal(small.total, onNewLine.length, 'all of them, seen ones included');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(checks, { force: true });
});

test('changed lines from a real repo: odd paths, a no-prefix git config, and added text that looks like a header', async () => {
  const { changedLines } = await import('../git.ts');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-')));
  try {
    const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
    g('config', 'diff.noprefix', 'true'); // would print "+++ src/x.ts" if the kernel didn't pin the format
    g('config', 'diff.interHunkContext', '5'); // would merge nearby hunks and their unchanged lines
    const ctrl = 'src/c\x01l.ts'; // git quotes this one even with core.quotePath=false, in octal
    const files = ['src/c.ts', 'src/a b.ts', 'src/café.ts', 'src/h.ts', 'src/g.ts', 'b/x.ts', ctrl];
    fs.mkdirSync(path.join(dir, 'src'));
    fs.mkdirSync(path.join(dir, 'b'));
    for (const f of files) fs.writeFileSync(path.join(dir, f), 'one\ntwo\n');
    const twenty = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
    fs.writeFileSync(path.join(dir, 'src/far.ts'), twenty.join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'src/.gitattributes'), 'g.ts -diff\n'); // marks g.ts as binary for diffs
    g('add', '-A'); g('commit', '-q', '-m', 'base');
    g('checkout', '-q', '-b', 'job');
    fs.writeFileSync(path.join(dir, 'src/c.ts'), 'one\nTWO\n'); // line 2
    fs.writeFileSync(path.join(dir, 'src/a b.ts'), 'one\ntwo\nthree\n'); // line 3
    fs.writeFileSync(path.join(dir, 'src/café.ts'), 'one\ntwo\nx\ny\nz\n'); // lines 3-5
    fs.writeFileSync(path.join(dir, 'src/h.ts'), 'one\ntwo\n++ b/evil.ts\nok\n'); // lines 3-4; the diff shows "+++ b/evil.ts"
    fs.writeFileSync(path.join(dir, 'src/g.ts'), 'ONE\ntwo\n'); // line 1
    fs.writeFileSync(path.join(dir, 'b/x.ts'), 'one\nTWO\n'); // line 2, in a directory named b/
    fs.writeFileSync(path.join(dir, ctrl), 'one\ntwo\nthree\n'); // line 3
    fs.writeFileSync(path.join(dir, 'src/far.ts'), twenty.map((l, i) => (i === 2 || i === 5 ? l.toUpperCase() : l)).join('\n') + '\n'); // lines 3 and 6
    g('commit', '-qam', 'job');
    const m = await changedLines(dir, 'main');
    const got = (f: string) => [...(m.get(f) ?? [])].sort((a, b) => a - b);
    assert.deepEqual(got('src/c.ts'), [2], 'not credited with another file\'s lines');
    assert.deepEqual(got('src/a b.ts'), [3], 'a path with a space (git adds a tab after it)');
    assert.deepEqual(got('src/café.ts'), [3, 4, 5], 'a non-ASCII path');
    assert.deepEqual(got('src/h.ts'), [3, 4], 'added text that reads like a header stays in its file');
    assert.ok(!m.has('evil.ts'));
    assert.deepEqual(got('src/far.ts'), [3, 6], 'only changed lines, not the unchanged ones between nearby hunks');
    assert.deepEqual(got('src/g.ts'), [1], 'a file marked binary in .gitattributes is still read as text');
    assert.deepEqual(got('b/x.ts'), [2], 'a directory named b/ keeps its name');
    assert.deepEqual(got(ctrl), [3], 'an octal-quoted path is decoded');
    const { mutableFiles } = await import('../calibrate.ts');
    assert.ok(mutableFiles([...m.keys()]).includes('src/café.ts'), 'calibration gets the non-ASCII file too');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hidden checks: passing tests are reported by name, and skipped tests do not run', async () => {
  const { runHoldout, passedTests, writePassedOnMain, readPassedOnMain, pinnedFile } = await import('../gates.ts');
  assert.deepEqual(passedTests('TAP version 13\nok 1 - a (x)\nnot ok 2 - b\n    ok 1 - inner\nok 3 - skipped one # SKIP\n1..3\n'), ['a (x)', 'inner']);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hc-')));
  try {
    const checks = path.join(dir, '042-x.test.ts');
    fs.writeFileSync(checks, `import { test } from 'node:test';
test('old behavior (stays)', () => {});
test('new feature', () => { throw new Error('missing'); });
test('other', () => {});
`);
    const all = await runHoldout(dir, [checks]);
    assert.equal(all.ok, false);
    assert.deepEqual(all.passed.sort(), ['old behavior (stays)', 'other']);
    const some = await runHoldout(dir, [checks], undefined, undefined, ['new feature']);
    assert.equal(some.ok, true, some.detail);
    assert.equal(some.tests, 2);
    writePassedOnMain(checks, ['old behavior (stays)']);
    assert.equal(pinnedFile(checks), path.join(dir, '042-x.passed-on-main.json'));
    assert.deepEqual(readPassedOnMain(checks), ['old behavior (stays)']);
    writePassedOnMain(checks, []);
    assert.ok(!fs.existsSync(pinnedFile(checks)), 'nothing to record: no file');
    assert.deepEqual(readPassedOnMain(checks), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("regression gate: a finished item's passed-on-main tests are skipped, its other tests still count", async () => {
  const { regressionGate, writePassedOnMain } = await import('../gates.ts');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rg-')));
  try {
    const checks = path.join(dir, '050-x.test.ts');
    fs.writeFileSync(checks, `import { test } from 'node:test';
test('frozen old text', () => { throw new Error('a later item changed this on purpose'); });
test('its own feature', () => {});
`);
    const item = { id: '050', title: 'X', priority: 100, slug: 'x', file: 'x.md', body: '', source: 'factory' as const, examinerChecks: true, holdout: [checks] };
    const before = await regressionGate(dir, [item]);
    assert.equal(before.ok, false);
    assert.match(before.detail, /^this change breaks finished items \(050\):/);
    writePassedOnMain(checks, ['frozen old text']);
    const after = await regressionGate(dir, [item]);
    assert.equal(after.ok, true, after.detail);
    assert.match(after.detail, /^1 checks from 1 finished items pass$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression gate: items its time budget never reaches are "not checked", not broken', async () => {
  const { regressionGate } = await import('../gates.ts');
  const { config } = await import('../config.ts');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-')));
  const budget = config.gateTimeoutMs;
  try {
    config.gateTimeoutMs = 4000; // items aren't started with under 1 s (a quarter) left
    const items = ['061', '062', '063', '064', '065', '066'].map((id) => {
      const f = path.join(dir, `${id}-slow.test.ts`);
      fs.writeFileSync(f, `import { test } from 'node:test';\ntest('slow', async () => { await new Promise((r) => setTimeout(r, 3300)); });\n`);
      return { id, title: id, priority: 100, slug: id, file: `${id}.md`, body: '', source: 'factory' as const, examinerChecks: true, holdout: [f] };
    });
    const r = await regressionGate(dir, items);
    assert.equal(r.ok, false);
    assert.ok(!/breaks finished items/.test(r.detail), r.detail);
    assert.match(r.detail, /^the regression gate ran out of time before checking 2 finished items \(065, 066\); they are not known to be broken$/);
  } finally {
    config.gateTimeoutMs = budget;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

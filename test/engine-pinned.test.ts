import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { engineChangeNotes, pinnedExports } from '../src/engine/pinned.ts';
import { answer, loadTestFiles } from '../src/engine/main.ts';
import { PLANTED_HEADING } from '../src/engine/planted.ts';

const HEAD = '# Existing tests pin engine prompt output';
const files = [
  { name: 'a.test.ts', text: "import { b as bb, a } from '../src/engine/prompts.ts';\nimport type { T } from '../src/engine/planted.ts';\n" },
  { name: 'b.test.ts', text: "import {\n  z,\n  a,\n  type Q,\n} from '../src/engine/prompts.ts';\nimport { x } from '../src/engine/planted.ts';\nimport d, { w } from '../src/engine/lessons.ts';\nimport '../src/engine/dropped.ts';\nimport { n } from '../src/other.ts';" },
  { name: 'engine-x.test.ts', text: "import { local } from './mine.ts';" },
  { name: 'other.test.ts', text: "import { local } from './mine.ts';" },
  { name: 'helper.ts', text: "import { nope } from '../src/engine/prompts.ts';" },
];

test('pinnedExports: multi-line, alias, type, filters, sort, dedupe', () => {
  assert.deepEqual(pinnedExports(files), [
    { module: 'lessons', names: ['w'] },
    { module: 'mine', names: ['local'] },
    { module: 'planted', names: ['x'] },
    { module: 'prompts', names: ['a', 'b', 'z'] },
  ]);
});

test('pinnedExports: none', () => {
  assert.deepEqual(pinnedExports([]), []);
  assert.deepEqual(pinnedExports([{ name: 'a.test.ts', text: 'const x = 1;' }]), []);
});

test('engineChangeNotes: empty unless item mentions src/engine', () => {
  assert.equal(engineChangeNotes('something else', files), '');
});

test('engineChangeNotes: block', () => {
  const s = engineChangeNotes('edit src/engine/x', files);
  assert.equal(s.split('\n')[0], HEAD);
  assert.ok(s.includes('- prompts.ts: a, b, z'));
  assert.ok(s.includes('- planted.ts: x'));
  assert.ok(s.includes('exact output'));
  assert.ok(s.includes('unchanged'));
  assert.ok(s.includes('answer()'));
  assert.ok(s.includes('non-empty'));
  assert.ok(s.includes('whole test suite'));
  assert.ok(!s.includes('\u2014'));
  assert.equal(s, s.trim());
  assert.ok(s.split('\n').length <= 40);
  assert.equal(engineChangeNotes('src/engine', files), engineChangeNotes('src/engine', files));
});

test('engineChangeNotes: no pinned names and many modules', () => {
  const s = engineChangeNotes('src/engine', []);
  assert.equal(s.split('\n')[0], HEAD);
  assert.ok(!s.includes('- '.concat('prompts')));
  assert.ok(s.includes('exact output'));
  assert.ok(s.includes('whole test suite'));
  const many = Array.from({ length: 60 }, (_, i) => ({ name: 't.test.ts', text: `import { f } from '../src/engine/m${i}.ts';` }));
  const big = engineChangeNotes('src/engine', many);
  assert.equal(big.split('\n').length, 40);
  assert.ok(big.includes('Run the whole test suite'));
});

const item = (title: string, body: string) => ({ id: '1', title, body });

test('answer: engine builder item gets block before planted heading', () => {
  const req = { op: 'builder', item: item('t', 'change src/engine/x.ts') };
  const p = answer(req, { testFiles: files }).prompt;
  const a = p.indexOf(HEAD);
  assert.ok(a > 0);
  assert.ok(a < p.indexOf(PLANTED_HEADING));
  assert.ok(p.includes(`\n\n${HEAD}`));
  assert.ok(p.includes(`\n\n${PLANTED_HEADING}`));
});

test('answer: unrelated item is unchanged; missing title/body ok', () => {
  const req = { op: 'builder', item: item('t', 'something') };
  assert.equal(answer(req, { testFiles: files }).prompt, answer(req).prompt);
  const r2 = { op: 'builder', item: { id: '2' } };
  assert.equal(answer(r2, { testFiles: files }).prompt, answer(r2).prompt);
  const r3 = { op: 'builder', item: { id: '3', title: 'src/engine' } };
  assert.ok(answer(r3, { testFiles: files }).prompt.includes(HEAD));
  const r4 = { op: 'builder', item: { id: '4', body: 'src/engine' } };
  assert.ok(answer(r4, { testFiles: files }).prompt.includes(HEAD));
});

test('answer: project request unchanged', () => {
  const proj = { name: 'p', about: '', stack: '', setup: '', test: 't', protected: [], writable: [], network: false, registries: [] };
  const req = { op: 'builder', item: item('t', 'src/engine'), project: proj };
  assert.equal(answer(req, { testFiles: files }).prompt, answer(req).prompt);
});

test('loadTestFiles: reads only test files; bad root gives []', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pinned-'));
  mkdirSync(path.join(root, 'test'));
  writeFileSync(path.join(root, 'test', 'b.test.ts'), 'B');
  writeFileSync(path.join(root, 'test', 'a.test.ts'), 'A');
  writeFileSync(path.join(root, 'test', 'c.ts'), 'C');
  assert.deepEqual(await loadTestFiles({ FACTORY_ROOT: root }), [
    { name: 'a.test.ts', text: 'A' },
    { name: 'b.test.ts', text: 'B' },
  ]);
  assert.deepEqual(await loadTestFiles({ FACTORY_ROOT: path.join(root, 'missing') }), []);
  assert.ok((await loadTestFiles({})).length > 0);
});

test('CLI: builder request reads FACTORY_ROOT/test', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pinned-'));
  mkdirSync(path.join(root, 'test'));
  writeFileSync(path.join(root, 'test', 'x.test.ts'), "import { zzzPinned } from '../src/engine/prompts.ts';\n");
  const main = path.resolve('src/engine/main.ts');
  const run = (req: unknown, env: Record<string, string>) =>
    spawnSync('node', [main], { input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, ...env } });
  const r = run({ op: 'builder', item: item('t', 'src/engine') }, { FACTORY_ROOT: root });
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(r.stdout).prompt as string;
  assert.ok(p.includes('- prompts.ts: zzzPinned'));
  assert.ok(p.indexOf(HEAD) < p.indexOf(PLANTED_HEADING));
  const r2 = run({ op: 'builder', item: item('t', 'src/engine') }, { FACTORY_ROOT: path.join(root, 'nope') });
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(JSON.parse(r2.stdout).prompt.includes(HEAD));
});

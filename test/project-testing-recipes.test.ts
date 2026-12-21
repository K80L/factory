import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testingRecipes, projectExaminerPrompt, projectStrengthenPrompt } from '../src/engine/project-prompts.ts';
import type { ProjectBrief } from '../src/engine/project-prompts.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEADING = '# Ways to test this stack';

function brief(stack: string, testCmd: string | null = null): ProjectBrief {
  return { name: 'demo', about: 'a demo', stack, setup: null, test: testCmd, protected: [], writable: null, network: false, registries: [] };
}
const one = (stack: string, t: string | null = null) => testingRecipes({ stack, test: t });

const CASES: [string, string, string, string[]][] = [
  ['vitest', '- JS test runner:', 'x', ['exit code', 'own node:test test()']],
  ['jest', '- JS test runner:', 'x', ['exit code', 'own node:test test()']],
  ['express', '- HTTP server:', 'x', ['free port', '10 s']],
  ['fastify', '- HTTP server:', 'x', ['free port', '10 s']],
  ['koa', '- HTTP server:', 'x', ['free port', '10 s']],
  ['react', '- UI components:', 'x', ['jsdom', 'not launch a browser']],
  ['jsdom', '- UI components:', 'x', ['jsdom']],
  ['testing library', '- UI components:', 'x', ['jsdom']],
  ['prisma', '- Database code:', 'x', ['mock the client', 'never connect']],
  ['postgres', '- Database code:', 'x', ['mock the client']],
  ['mysql', '- Database code:', 'x', ['mock the client']],
  ['mongodb', '- Database code:', 'x', ['mock the client']],
  ['pytest', '- Python:', 'x', ['python3 -c', 'cwd']],
  ['python', '- Python:', 'x', ['cwd']],
  ['django', '- Python:', 'x', ['cwd']],
  ['flask', '- Python:', 'x', ['cwd']],
  ['fastapi', '- Python:', 'x', ['cwd']],
  ['cargo', '- Rust:', 'x', ['cargo test']],
  ['rust', '- Rust:', 'x', ['cargo test']],
  ['golang', '- Go:', 'x', ['go test']],
  ['go test', '- Go:', 'x', ['go test']],
];

test('each keyword matches its rule alone, with lead and phrases', () => {
  for (const [kw, lead, , phrases] of CASES) {
    const r = one(kw);
    assert.equal(r.length, 1, kw);
    assert.ok(r[0].startsWith(lead), `${kw}: ${r[0]}`);
    assert.ok(!r[0].includes('\n'));
    for (const ph of phrases) assert.ok(r[0].includes(ph), `${kw} lacks ${ph}`);
  }
});

test('" go " keyword matches Go as a word, also bare or with punctuation', () => {
  assert.ok(one('Node and Go services')[0].startsWith('- Go:'));
  assert.ok(one('Go')[0].startsWith('- Go:'));
  assert.ok(one('Node, Go, Redis')[0].startsWith('- Go:'));
  assert.deepEqual(one('mongo django-ish'), one('django'));
  assert.deepEqual(one('Django'), one('django'));
  assert.deepEqual(one('cargo go'), [one('cargo')[0], one('go')[0]]);
  assert.deepEqual(one('ergonomic'), []);
});

test('cookbook stack gives lines 1, 2, 3, 4 in rule order; one line per rule', () => {
  const r = one('Express, Prisma, React, Vitest');
  assert.equal(r.length, 4);
  assert.deepEqual(r.map((l) => l.split(':')[0]), ['- JS test runner', '- HTTP server', '- UI components', '- Database code']);
  assert.equal(one('vitest jest').length, 1);
  const all = one('golang rust python prisma react express jest');
  assert.deepEqual(all.map((l) => l.split(':')[0]), ['- JS test runner', '- HTTP server', '- UI components', '- Database code', '- Python', '- Rust', '- Go']);
});

test('case-insensitive, test joined with stack, null test ok', () => {
  assert.equal(one('EXPRESS')[0].startsWith('- HTTP server:'), true);
  assert.equal(one('', 'npx VITEST run').length, 1);
  // "cargo test" also contains the substring "go test", so Rust and Go both match.
  assert.deepEqual(one('x', 'cargo test').map((l) => l.split(':')[0]), ['- Rust', '- Go']);
  assert.equal(one('go', 'go test ./...').length, 1);
  assert.equal(one('express', null).length, 1);
  assert.deepEqual(one('', null), []);
});

test('no keywords, empty and bad input give []', () => {
  assert.deepEqual(one('Ruby on Rails'), []);
  assert.deepEqual(one(''), []);
  assert.deepEqual(testingRecipes({ stack: undefined as any, test: undefined as any }), []);
  assert.deepEqual(testingRecipes({ stack: 5 as any, test: {} as any }), []);
  assert.deepEqual(testingRecipes(null as any), []);
  assert.deepEqual(testingRecipes(undefined as any), []);
});

test('both prompts carry the section after the rules, before the deliverable', () => {
  const p = brief('Express, Prisma, React, Vitest');
  const ex = projectExaminerPrompt(p, 'item', '/out/c.ts');
  const st = projectStrengthenPrompt(p, 'item', 'chk', ['bug'], '/subj', '/out/c.ts', 0.5);
  for (const prompt of [ex, st]) {
    const lines = one(p.stack);
    assert.ok(prompt.split('\n').includes(HEADING));
    assert.ok(prompt.includes(`${HEADING}\n${lines.join('\n')}`));
    assert.ok(prompt.indexOf('# Rules for the checks') < prompt.indexOf(HEADING));
    assert.ok(prompt.indexOf(HEADING) < prompt.indexOf('# Deliverable'));
    assert.ok(prompt.includes('demo') && prompt.includes('/out/c.ts'));
    assert.ok(prompt.length >= 200 && prompt.length <= 200000);
  }
});

test('test command alone adds the section; no match means no section', () => {
  const only = projectExaminerPrompt(brief('unknown', 'cargo build'), 'item', '/o.ts');
  assert.ok(only.includes(HEADING));
  assert.ok(only.includes('- Rust:'));
  const none = brief('Ruby');
  assert.ok(!projectExaminerPrompt(none, 'item', '/o.ts').includes(HEADING));
  assert.ok(!projectStrengthenPrompt(none, 'item', 'c', [], '/s', '/o.ts', 0.1).includes(HEADING));
});

function ask(req: object): string {
  const r = spawnSync('node', [path.join(root, 'src/engine/main.ts')], { input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, FACTORY_ROOT: root } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).prompt;
}

test('engine main.ts: project examiner request has the section, factory one does not', () => {
  const project = { name: 'demo', about: 'a', stack: 'Express, Vitest', setup: null, test: null, protected: [], writable: null, network: false, registries: [] };
  const withP = ask({ role: 'examiner', op: 'examiner', itemText: 'item', outPath: '/o/c.ts', project });
  assert.ok(withP.includes(HEADING), withP.slice(0, 200));
  const factory = ask({ role: 'examiner', op: 'examiner', itemText: 'item', outPath: '/o/c.ts' });
  assert.ok(!factory.includes(HEADING));
});

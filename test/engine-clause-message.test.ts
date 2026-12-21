import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { CLAUSE_MESSAGE_RULE, examinerPrompt, strengthenPrompt } from '../src/engine/prompts.ts';
import { projectExaminerPrompt, projectStrengthenPrompt } from '../src/engine/project-prompts.ts';

const MAIN = path.join(import.meta.dirname, '..', 'src', 'engine', 'main.ts');
const project = {
  name: 'todo-cli', about: 'A todo list.', stack: 'Python', setup: 'pip install -e .',
  test: 'pytest', protected: ['.git/'], writable: null, network: true, registries: ['pypi.org'],
};
const count = (s: string, sub: string) => s.split(sub).length - 1;

test('rule is a non-empty string naming clause, expected and actual, and removal', () => {
  assert.equal(typeof CLAUSE_MESSAGE_RULE, 'string');
  assert.match(CLAUSE_MESSAGE_RULE, /clause/);
  assert.match(CLAUSE_MESSAGE_RULE, /expected/);
  assert.match(CLAUSE_MESSAGE_RULE, /actual/);
  assert.match(CLAUSE_MESSAGE_RULE, /removed/);
});

test('factory examiner prompt has the rule once, the item text and outPath', () => {
  const p = examinerPrompt('ITEM BODY HERE', '.exam/x.test.ts');
  assert.equal(count(p, CLAUSE_MESSAGE_RULE), 1);
  assert.ok(p.includes('ITEM BODY HERE'));
  assert.ok(p.includes('.exam/x.test.ts'));
  assert.ok(p.length >= 200 && p.length <= 200000);
});

test('project examiner prompt has the rule once, the item text and outPath', () => {
  const p = projectExaminerPrompt(project, 'ITEM BODY HERE', '.exam/x.test.ts');
  assert.equal(count(p, CLAUSE_MESSAGE_RULE), 1);
  assert.ok(p.includes('ITEM BODY HERE'));
  assert.ok(p.includes('.exam/x.test.ts'));
  assert.ok(p.length >= 200 && p.length <= 200000);
});

test('strengthen prompts do not contain the rule', () => {
  assert.equal(count(strengthenPrompt('i', 'c', ['a'], '/s', 'o.ts', 0.5), CLAUSE_MESSAGE_RULE), 0);
  assert.equal(count(projectStrengthenPrompt(project, 'i', 'c', ['a'], '/s', 'o.ts', 0.5), CLAUSE_MESSAGE_RULE), 0);
});

for (const withProject of [false, true]) {
  test(`CLI examiner request ${withProject ? 'with' : 'without'} project prints the rule`, () => {
    const req: Record<string, unknown> = { op: 'examiner', itemText: 'ITEM', outPath: '.exam/y.test.ts' };
    if (withProject) req.project = project;
    const r = spawnSync(process.execPath, [MAIN], { input: JSON.stringify(req), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const { prompt } = JSON.parse(r.stdout);
    assert.equal(count(prompt, CLAUSE_MESSAGE_RULE), 1);
    assert.ok(prompt.length >= 200 && prompt.length <= 200000);
  });
}

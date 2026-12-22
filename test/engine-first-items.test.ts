import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstItemsSection } from '../src/engine/first-items.ts';
import { projectProposerPrompt } from '../src/engine/project-prompts.ts';
import type { ProjectBrief } from '../src/engine/project-prompts.ts';

const HEADING = '# First items for this project';

function brief(testCmd: string | null): ProjectBrief {
  return { name: 'cookbook', about: 'recipes', stack: 'node', setup: null, test: testCmd, protected: [], writable: null, network: false, registries: [] };
}
function item(id: string, status: string) {
  return { id, title: `t${id}`, status, source: 'factory' };
}
function count(s: string, needle: string): number {
  return s.split(needle).length - 1;
}
function bullets(s: string): string[] {
  return s.split('\n').filter((l) => l.startsWith('- '));
}

test('firstItemsSection: empty list gives heading and exactly 4 bullets', () => {
  const s = firstItemsSection([], 'npm test');
  assert.equal(s.split('\n')[0], HEADING);
  const b = bullets(s);
  assert.equal(b.length, 4);
  assert.match(b[0], /at most 150 lines of change and at most 2 source files/);
  assert.match(b[1], /no new database tables, no new services, no cross-package change/);
  assert.match(b[2], /command the builder runs/);
  assert.match(b[3], /one function, one endpoint or one command/);
});

test('firstItemsSection: test non-null names the command in backticks', () => {
  const b = bullets(firstItemsSection([], 'npm test'));
  assert.ok(b[2].includes('`npm test`'));
  assert.ok(!b[2].includes("the project's own test command"));
});

test('firstItemsSection: test null uses the project\'s own test command', () => {
  const b = bullets(firstItemsSection([], null));
  assert.ok(b[2].includes("the project's own test command"));
  assert.ok(!b[2].includes('`'));
});

test('firstItemsSection: only stuck or parked still returns the block', () => {
  assert.ok(firstItemsSection([{ status: 'stuck' }, { status: 'parked' }], 'x').startsWith(HEADING));
});

test('firstItemsSection: one done item gives empty string, even with stuck', () => {
  assert.equal(firstItemsSection([{ status: 'done' }], 'x'), '');
  assert.equal(firstItemsSection([{ status: 'stuck' }, { status: 'done' }], null), '');
});

test('projectProposerPrompt: empty items has heading once between the blocks', () => {
  const p = projectProposerPrompt(brief('npm test'), 'charter', [], '/db');
  assert.equal(count(p, HEADING), 1);
  const section = firstItemsSection([], 'npm test');
  assert.ok(p.includes(`# Backlog so far\n(none yet)\n\n${section}\n\n# How to decide`));
});

test('projectProposerPrompt: only stuck and parked has heading once', () => {
  const items = [item('1', 'stuck'), item('2', 'parked')];
  const p = projectProposerPrompt(brief(null), 'charter', items, '/db');
  assert.equal(count(p, HEADING), 1);
  assert.ok(p.indexOf('# Backlog so far') < p.indexOf(HEADING));
  assert.ok(p.indexOf(HEADING) < p.indexOf('# How to decide'));
  assert.ok(p.includes("the project's own test command.\n- It must add one visible"));
});

test('projectProposerPrompt: done plus stuck has no heading and keeps the old layout', () => {
  const p = projectProposerPrompt(brief('npm test'), 'charter', [item('1', 'done'), item('2', 'stuck')], '/db');
  assert.equal(count(p, HEADING), 0);
  assert.ok(p.includes('[stuck] (factory) t2\n\n# How to decide'));
});

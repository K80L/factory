import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { answer } from '../src/engine/main.ts';
import { PLANTED_HEADING, plantedBugsBlock, withPlantedBugs } from '../src/engine/planted.ts';
import { builderPrompt } from '../src/engine/prompts.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const MAIN = path.join(import.meta.dirname, '..', 'src', 'engine', 'main.ts');
const item = { id: '042', title: 'Thing', body: '## Contract\n`node src/thing.ts` prints ok.' };
const project = {
  name: 'todo-cli', about: 'A todo list.', stack: 'Python 3.12, pytest', setup: 'true',
  test: 'pytest', protected: ['.git/'], writable: null, network: true, registries: ['pypi.org'],
};
const RETRY = '# Your previous attempt was rejected\n';

test('plantedBugsBlock: heading, percentage, length, shape', () => {
  const b = plantedBugsBlock();
  assert.equal(b.split('\n')[0], PLANTED_HEADING);
  assert.equal(PLANTED_HEADING, '# Planted bugs: every file you change is tested in full');
  assert.ok(b.includes('70%'));
  assert.ok(plantedBugsBlock(0.85).includes('85%'));
  assert.ok(plantedBugsBlock(0.5).includes('50%'));
  assert.ok(b.length >= 300 && b.length <= 2000);
  assert.ok(!b.endsWith('\n'));
  assert.ok(!/^\s/.test(b));
  assert.equal(plantedBugsBlock(0.85), plantedBugsBlock(0.85));
});

test('withPlantedBugs: empty block, retry heading, trailing whitespace, first occurrence', () => {
  assert.equal(withPlantedBugs('abc\n', ''), 'abc\n');
  assert.equal(withPlantedBugs(`body\n\n${RETRY}why`, 'BLOCK'), `body\n\nBLOCK\n\n${RETRY}why`);
  assert.equal(withPlantedBugs('body \n\n  ', 'BLOCK'), 'body\n\nBLOCK\n');
  assert.equal(withPlantedBugs(`a${RETRY}b${RETRY}c`, 'X'), `aX\n\n${RETRY}b${RETRY}c`);
  assert.equal(withPlantedBugs('', 'B'), '\n\nB\n');
});

test('answer: builder prompts get the block once', () => {
  const block = plantedBugsBlock();
  assert.equal(answer({ op: 'builder', item, attempt: 1 }).prompt, withPlantedBugs(builderPrompt(item as any, undefined), block));
  const retry = answer({ op: 'builder', item, attempt: 2, previousFailure: 'gate failed' }).prompt;
  assert.equal(retry, withPlantedBugs(builderPrompt(item as any, 'gate failed'), block));
  assert.ok(retry.indexOf(PLANTED_HEADING) < retry.indexOf(RETRY));
  assert.equal(retry.split(PLANTED_HEADING).length, 2);
  const p = answer({ op: 'builder', item, attempt: 1, project }).prompt;
  assert.equal(p, withPlantedBugs(projectBuilderPrompt(project as any, item as any, undefined), block));
  assert.ok(p.includes('todo-cli') && p.includes('042'));
});

test('answer: other ops are untouched', () => {
  for (const proj of [undefined, project]) {
    const prompts = [
      answer({ op: 'proposer', charter: 'C', items: [], snapshotDb: '/x.db', project: proj }).prompt,
      answer({ op: 'examiner', itemText: 'x', outPath: '.exam/o.test.ts', project: proj }).prompt,
      answer({ op: 'strengthen', itemText: 'x', currentChecks: 'c', survivors: ['a'], subject: '/s', outPath: '.exam/o.test.ts', score: 0.4, project: proj }).prompt,
    ];
    for (const pr of prompts) assert.ok(!pr.includes(PLANTED_HEADING));
  }
});

test('CLI: builder request includes the block', () => {
  const r = spawnSync(process.execPath, [MAIN], { input: JSON.stringify({ op: 'builder', item }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const prompt = JSON.parse(r.stdout).prompt;
  assert.ok(prompt.includes(PLANTED_HEADING));
  assert.ok(prompt.includes('042'));
});

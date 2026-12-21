import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { contractLiterals } from '../src/engine/literals.ts';
import { builderPrompt } from '../src/engine/prompts.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';
import { plantedBugsBlock, withPlantedBugs } from '../src/engine/planted.ts';

const contract = (body: string) => `## Goal\n\nUse \`goalOnly\` here.\n\n## Contract\n\n${body}\n\n## Why\n\n\`whyOnly\`\n`;

function run(req: unknown): string {
  const r = spawnSync('node', ['src/engine/main.ts'], { input: JSON.stringify(req), encoding: 'utf8', env: { ...process.env, FACTORY_ROOT: '', FACTORY_DB: '' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).prompt;
}

test('only the Contract section is scanned', () => {
  assert.deepEqual(contractLiterals(contract('Run `alpha` and `Beta`.')), ['alpha', 'Beta']);
});

test('a repeated Contract heading does not end the section', () => {
  assert.deepEqual(contractLiterals('## Contract\n\n## Contract\n\n`Xyz`\n'), ['Xyz']);
});

test('whole text is scanned without a Contract heading', () => {
  assert.deepEqual(contractLiterals('see `one1` and\n`Two`'), ['one1', 'Two']);
});

test('fenced blocks are skipped', () => {
  assert.deepEqual(contractLiterals(contract('`before`\n```\n`inside`\n```\n`after`')), ['before', 'after']);
});

test('rules 1 to 5', () => {
  const body = ['`  padded  `', '` `', '``', '`' + 'x'.repeat(80) + '`', '`' + 'x'.repeat(81) + '`', '`=>`', '`a`', '`of`', '`abc`', '`abcd`', '`Ab`', '`0`', '`2`', '`a1`', '`dupe`', '`dupe`', '`Dupe`', '`a — b`'].join(' ');
  assert.deepEqual(contractLiterals(contract(body)), ['padded', 'x'.repeat(80), 'abcd', 'Ab', '0', '2', 'a1', 'dupe', 'Dupe', 'a - b']);
});

test('three-letter lowercase word is dropped, four kept', () => {
  assert.deepEqual(contractLiterals(contract('`abc` `abcd` `ab1`')), ['abcd', 'ab1']);
});

test('cap of 25 in order', () => {
  const body = Array.from({ length: 30 }, (_, i) => `\`item${i}\``).join(' ');
  const got = contractLiterals(contract(body));
  assert.equal(got.length, 25);
  assert.equal(got[0], 'item0');
  assert.equal(got[24], 'item24');
});

test('bad input gives []', () => {
  for (const v of [undefined, null, 5, {}, [], '']) assert.deepEqual(contractLiterals(v as any), []);
});

const item = { id: '900', title: 'T', body: contract('Emit `first_name` then `Second`.') };

test('builder prompt via main.ts lists literals in order, before failures', () => {
  const p = run({ op: 'builder', item, attempt: 2, previousFailure: 'boom' });
  const h = p.indexOf('# Contract literals\n- `first_name`\n- `Second`\n');
  assert.ok(h > p.indexOf(item.body));
  assert.ok(h < p.indexOf('# Your previous attempt was rejected'));
  assert.match(p, /exactly as written/);
  assert.ok(p.includes('900'));
  assert.ok(!p.includes('goalOnly`\n'));
});

test('no literals: prompt equals the old one', () => {
  const plain = { id: '901', title: 'T', body: '## Goal\n\nnothing quoted\n\n## Contract\n\nplain words only\n' };
  const expected = withPlantedBugs(builderPrompt(plain as any, undefined, ''), plantedBugsBlock());
  assert.equal(run({ op: 'builder', item: plain, attempt: 1 }), expected);
  assert.ok(!expected.includes('# Contract literals'));
});

test('project builder prompt gets the section and keeps the name', () => {
  const project = { name: 'demo', about: 'a', stack: 's', setup: null, test: null, protected: ['x'], writable: null, network: false, registries: [] };
  const p = run({ op: 'builder', item, attempt: 1, project });
  assert.ok(p.includes('# Contract literals\n- `first_name`\n- `Second`\n'));
  assert.ok(p.includes('demo'));
  const plain = { id: '902', title: 'T', body: 'no literals' };
  assert.equal(run({ op: 'builder', item: plain, attempt: 1, project }), withPlantedBugs(projectBuilderPrompt(project, plain), plantedBugsBlock()));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer } from '../src/engine/main.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const H = '# Finished items must keep working';
const RETRY = '# Your previous attempt was rejected';
const PLANTED = '# Planted bugs: every file you change is tested in full';
const item = { id: '007', title: 'T', body: 'BODY text' };
const mk = (test: string | null): any => ({ name: 'cookbook', about: 'recipes', stack: 'node', setup: null, test, protected: ['x/'], writable: null, network: false, registries: [] });
const count = (s: string, sub: string) => s.split(sub).length - 1;
const section = (p: string) => p.slice(p.indexOf(H), p.indexOf(RETRY) >= 0 ? p.indexOf(RETRY) : undefined);

test('section names the test command in backticks', () => {
  const p = projectBuilderPrompt(mk('npm test'), item);
  assert.equal(count(p, H), 1);
  assert.ok(section(p).includes('`npm test`'));
  assert.ok(p.indexOf('# Rules') < p.indexOf(H));
  assert.ok(section(p).includes('hidden checks'));
});

test('null test command: no null or undefined', () => {
  const p = projectBuilderPrompt(mk(null), item);
  assert.equal(count(p, H), 1);
  const s = section(p);
  assert.ok(s.includes("project's own test command"));
  assert.ok(!s.includes('null') && !s.includes('undefined'));
});

test('empty test string treated as none', () => {
  assert.ok(section(projectBuilderPrompt(mk(''), item)).includes("project's own test command"));
});

test('heading before retry, retry last; removing section gives old output', () => {
  for (const t of ['npm test', null]) {
    const without = projectBuilderPrompt(mk(t), item);
    const withFail = projectBuilderPrompt(mk(t), item, 'boom');
    assert.ok(withFail.indexOf(H) < withFail.indexOf(RETRY));
    assert.equal(count(withFail, RETRY), 1);
    for (const p of [without, withFail]) {
      const hasRetry = p.indexOf(RETRY) >= 0;
      const start = p.indexOf('\n' + H);
      const end = hasRetry ? p.indexOf('\n' + RETRY) : p.length;
      const old = p.slice(0, start) + p.slice(end);
      assert.ok(!old.includes(H));
      assert.ok(old.includes('ran it.\n'));
      assert.ok(old.endsWith(hasRetry ? '```\n' : 'ran it.\n'));
      assert.ok(old.includes('BODY text') && old.includes('cookbook'));
    }
  }
});

test('answer with project: order Rules, Finished, Planted, Retry', () => {
  for (const pf of [undefined, 'fail']) {
    const p = answer({ op: 'builder', project: mk('npm test'), item, previousFailure: pf }, {}).prompt;
    assert.equal(count(p, H), 1);
    assert.equal(count(p, PLANTED), 1);
    const order = [p.indexOf('# Rules'), p.indexOf(H), p.indexOf(PLANTED)];
    if (pf) order.push(p.indexOf(RETRY));
    assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])));
  }
});

test('answer without project has no project-only section', () => {
  const p = answer({ op: 'builder', item, attempt: 1 }, {}).prompt;
  assert.ok(!p.includes('the hidden checks of the project'));
  assert.ok(p.includes('007'));
});

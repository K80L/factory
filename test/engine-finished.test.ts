import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builderPrompt } from '../src/engine/prompts.ts';
import { answer } from '../src/engine/main.ts';

const item = { id: '099', title: 't', body: 'BODYTEXT' };
const H = '# Finished items must keep working';

function sectionOf(p: string): string {
  const start = p.indexOf(H);
  const next = p.indexOf('\n# ', start + 1);
  return p.slice(start, next < 0 ? p.length : next);
}

test('section present without previousFailure', () => {
  const p = builderPrompt(item);
  assert.ok(p.includes(H));
  assert.ok(p.includes('\nnode --test test/*.test.ts\n'));
  assert.ok(p.indexOf('# Rules') < p.indexOf(H));
  assert.ok(!p.includes('# Your previous attempt was rejected'));
  for (const s of ['099', 'BODYTEXT', 'src/', 'test/', 'docs/', '"regression" gate', 'byte for byte']) {
    assert.ok(p.includes(s), s);
  }
});

test('section sits between Rules and the retry section', () => {
  const p = builderPrompt(item, 'boom');
  const r = p.indexOf('# Your previous attempt was rejected');
  assert.ok(p.indexOf('# Rules') < p.indexOf(H));
  assert.ok(p.indexOf(H) < r);
  assert.ok(p.includes('node --test test/*.test.ts'));
  assert.ok(p.includes('boom'));
});

test('section adds at most 1200 characters', () => {
  const p = builderPrompt(item);
  const s = sectionOf(p);
  assert.ok(s.length > 400 && s.length + 1 <= 1200, String(s.length));
  const without = p.replace(`\n${s}`, '');
  assert.ok(!without.includes(H));
  assert.ok(p.length - without.length <= 1200);
  const q = builderPrompt(item, 'boom');
  assert.equal(sectionOf(q), s);
});

test('code block holds the command on its own line', () => {
  const s = sectionOf(builderPrompt(item));
  assert.match(s, /```\nnode --test test\/\*\.test\.ts\n```/);
});

test('engine answer includes the section within kernel limits', () => {
  for (const req of [
    { op: 'builder', item, attempt: 1 },
    { op: 'builder', item, attempt: 2, previousFailure: 'x' },
  ]) {
    const { prompt } = answer(req);
    assert.ok(prompt.includes(H));
    assert.ok(prompt.length >= 200 && prompt.length <= 200000);
  }
});

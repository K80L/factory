import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintBacklog } from '../src/lint-backlog.ts';

const PAD = 'The tool reads input and prints a result, exiting with exit code 0 on success and a non-zero exit code on error. '.repeat(2);
function item(contract: string, goal = 'Do a thing.'): string {
  return `---\nid: 001\ntitle: T\n---\n\n## Goal\n\n${goal}\n\n## Contract\n\n${PAD}\n${contract}\n`;
}
const many = (text: string) =>
  lintBacklog([{ path: 'backlog/001-t.md', text }]).filter((f) => f.rule === 'contract-many-files');
const P = (n: number) => Array.from({ length: n }, (_, i) => `\`src/f${i}.ts\``).join(' ');

test('three distinct paths: no finding; four or more: exactly one warning', () => {
  assert.equal(many(item(P(3))).length, 0);
  const r = many(item(P(4)));
  assert.equal(r.length, 1);
  assert.equal(r[0].severity, 'warning');
  assert.equal(many(item(P(9))).length, 1);
});

test('line is the Contract heading line', () => {
  const text = item(P(4));
  const idx = text.split('\n').findIndex((l) => l === '## Contract') + 1;
  assert.equal(many(text)[0].line, idx);
});

test('same path repeated six times counts once', () => {
  assert.equal(many(item(Array(6).fill('`src/a.ts`').join(' '))).length, 0);
  assert.equal(many(item(Array(6).fill('`src/a.ts`').join(' ') + ' `src/b.ts` `src/c.ts`')).length, 0);
});

test('test/ paths do not count', () => {
  assert.equal(many(item('`src/a.ts` `src/b.ts` `src/c.ts` `test/d.ts` `test/src/e.ts`')).length, 0);
});

test('non-.ts paths do not count', () => {
  assert.equal(many(item('`src/a.ts` `src/b.ts` `src/c.ts` `src/d.md`')).length, 0);
});

test('fenced block paths do not count', () => {
  assert.equal(many(item('`src/a.ts` `src/b.ts` `src/c.ts`\n```\nsrc/d.ts\nsrc/e.ts\n```')).length, 0);
});

test('Goal section paths do not count', () => {
  assert.equal(many(item('`src/a.ts`', 'Touch src/a.ts src/b.ts src/c.ts src/d.ts src/e.ts.')).length, 0);
});

test('other findings unchanged', () => {
  const clauses = Array.from({ length: 8 }, (_, i) => `- clause ${i} in src/c${i}.ts`).join('\n');
  const rules = lintBacklog([{ path: 'backlog/001-t.md', text: item(clauses) }]).map((f) => f.rule);
  assert.ok(rules.includes('contract-long'));
  assert.ok(rules.includes('contract-many-files'));
  assert.ok(!rules.includes('no-src-path'));
  const none = lintBacklog([{ path: 'backlog/001-t.md', text: item('nothing here, etc') }]).map((f) => f.rule);
  assert.ok(none.includes('no-src-path'));
  assert.ok(none.includes('vague:etc'));
  assert.ok(!none.includes('contract-many-files'));
});

test('CLI: --json reports the warning, exit 0; text prints rule name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-'));
  const f = path.join(dir, '001-t.md');
  fs.writeFileSync(f, item(P(3)));
  const run = (...a: string[]) => spawnSync('node', ['src/lint-backlog.ts', ...a], { encoding: 'utf8' });
  const before = JSON.parse(run('--json', f).stdout);
  fs.writeFileSync(f, item(P(4)));
  const r = run('--json', f);
  const after = JSON.parse(r.stdout);
  assert.equal(r.status, 0);
  assert.equal(after.errors, 0);
  assert.equal(after.warnings, before.warnings + 1);
  assert.ok(after.findings.some((x: { rule: string }) => x.rule === 'contract-many-files'));
  const t = run(f);
  assert.equal(t.status, 0);
  assert.match(t.stdout, /warning contract-many-files: /);
});

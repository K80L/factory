import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintBacklog } from '../src/lint-backlog.ts';
import type { Finding } from '../src/lint-backlog.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'lint-backlog.ts');
const REPO = path.join(import.meta.dirname, '..');

const LONG =
  'Implement in `src/thing.ts`. The command `node src/thing.ts <arg>` prints one line per input to stdout and exits with code 0; bad input exits 2 with a message on stderr.';

function item(opts: { id?: string; title?: string; goal?: boolean; contract?: string | null } = {}): string {
  const { id = '010', title = 'A thing', goal = true, contract = LONG } = opts;
  let s = `---\nid: ${id}\ntitle: ${title}\npriority: 1\n---\n`;
  if (goal) s += '## Goal\n\nDo a thing.\n\n';
  if (contract !== null) s += `## Contract\n\n${contract}\n`;
  s += '\n## Why\n\nBecause.\n';
  return s;
}

const rules = (fs: Finding[]) => fs.map((f) => `${f.file}:${f.line}:${f.severity}:${f.rule}`);

test('a clean item has no findings', () => {
  assert.deepEqual(lintBacklog([{ path: 'backlog/010-thing.md', text: item() }]), []);
});

test('front-matter failure suppresses all other findings', () => {
  const r = lintBacklog([{ path: 'x.md', text: '# no front matter\n## Goal\n' }]);
  assert.deepEqual(r, [{ file: 'x.md', line: 1, severity: 'error', rule: 'front-matter' }]);
});

test('missing id, title, goal, contract', () => {
  const text = '---\nid:\npriority: 1\n---\n## Other\n';
  assert.deepEqual(rules(lintBacklog([{ path: 'b/010-x.md', text }])), [
    'b/010-x.md:1:error:missing-contract',
    'b/010-x.md:1:error:missing-goal',
    'b/010-x.md:1:error:missing-id',
    'b/010-x.md:1:error:missing-title',
  ]);
});

test('id-filename uses the basename', () => {
  assert.deepEqual(rules(lintBacklog([{ path: 'dir/011-x.md', text: item({ id: '010' }) }])), [
    'dir/011-x.md:1:error:id-filename',
  ]);
  assert.deepEqual(lintBacklog([{ path: '010-dir/010x.md', text: item({ id: '010' }) }]).map((f) => f.rule), [
    'id-filename',
  ]);
});

test('contract rules report the heading line', () => {
  const text = item({ contract: 'Run `node src/a.ts`.' });
  // heading line: 5 front matter lines, "## Goal", "", "Do a thing.", "", "## Contract" -> line 10
  assert.deepEqual(rules(lintBacklog([{ path: '010-a.md', text }])), [
    '010-a.md:10:error:contract-short',
    '010-a.md:10:warning:no-exit-code',
  ]);
  const noSrc = item({ contract: 'x'.repeat(200) });
  assert.deepEqual(rules(lintBacklog([{ path: '010-a.md', text: noSrc }])), ['010-a.md:10:error:no-src-path']);
});

test('contract body ends at the next heading; trailing whitespace on heading ok', () => {
  const text = `---\nid: 010\ntitle: T\n---\n## Goal\ng\n## Contract   \nsrc/ short\n## Notes\n${LONG}\n`;
  assert.deepEqual(rules(lintBacklog([{ path: '010-a.md', text }])), ['010-a.md:7:error:contract-short']);
});

test('CRLF line endings are handled', () => {
  const text = item().replace(/\n/g, '\r\n');
  assert.deepEqual(lintBacklog([{ path: '010-a.md', text }]), []);
});

test('vague phrases: word boundaries, one per line+phrase, fenced lines skipped', () => {
  const contract = [
    LONG,
    'Handle errors appropriately, etc. etc.',
    '```',
    'robust inside a fence',
    '```',
    'Use it as appropriate.',
    'Robustness and etcetera are fine. User-Friendly is not.',
  ].join('\n');
  const r = lintBacklog([{ path: '010-a.md', text: item({ contract }) }]);
  assert.deepEqual(rules(r), [
    '010-a.md:13:warning:vague:appropriately',
    '010-a.md:13:warning:vague:etc',
    '010-a.md:17:warning:vague:appropriate',
    '010-a.md:17:warning:vague:as appropriate',
    '010-a.md:18:warning:vague:user-friendly',
  ]);
});

test('duplicates are reported on all but the first path', () => {
  const r = lintBacklog([
    { path: 'b/010-c.md', text: item({ id: '010', title: 'Same Title!' }) },
    { path: 'b/010-a.md', text: item({ id: '010', title: 'same title' }) },
    { path: 'b/010-b.md', text: item({ id: '010', title: 'Other' }) },
  ]);
  assert.deepEqual(rules(r), [
    'b/010-b.md:1:error:duplicate-id',
    'b/010-c.md:1:error:duplicate-id',
    'b/010-c.md:1:error:duplicate-title',
  ]);
});

test('findings are sorted by file, line, rule', () => {
  const r = lintBacklog([
    { path: 'z.md', text: 'nope' },
    { path: 'a.md', text: '---\nid: 1\n---\n' },
  ]);
  assert.deepEqual(rules(r), [
    'a.md:1:error:id-filename',
    'a.md:1:error:missing-contract',
    'a.md:1:error:missing-goal',
    'a.md:1:error:missing-title',
    'z.md:1:error:front-matter',
  ]);
});

function run(...args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8', cwd: REPO });
}

function tmpdir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-backlog-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

test('CLI: text output, skips _ files and non-md, exit 1 on errors', () => {
  const dir = tmpdir({
    '_charter.md': 'not an item',
    'notes.txt': 'ignored',
    '010-a.md': item(),
    '011-b.md': item({ id: '011', title: 'B', contract: 'Run `node src/b.ts` as needed, with plenty of words so that it passes the length check comfortably, more words, more words, more words here, and even more words to be safe.' }),
    '012-c.md': 'broken',
  });
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '');
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0], new RegExp(`^${escape(path.join(dir, '011-b.md'))}:10: warning no-exit-code(: .*)?$`));
  assert.match(lines[1], new RegExp(`^${escape(path.join(dir, '011-b.md'))}:12: warning vague:as needed(: .*)?$`));
  assert.match(lines[2], new RegExp(`^${escape(path.join(dir, '012-c.md'))}:1: error front-matter(: .*)?$`));
  assert.equal(lines[3], '1 errors, 2 warnings');
  assert.equal(lines.length, 4);
});

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('CLI: --json, file args kept as given, duplicates across args, warnings exit 0', () => {
  const d1 = tmpdir({ '010-a.md': item({ title: 'Alpha' }) });
  const d2 = tmpdir({ 'whatever.txt': item({ title: 'alpha', contract: `${LONG}\nBe robust.` }) });
  const fileArg = path.join(d2, 'whatever.txt');
  const r = run('--json', d1, fileArg);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  const findings = out.findings as Finding[];
  for (const f of findings) assert.deepEqual(Object.keys(f), ['file', 'line', 'severity', 'rule']);
  const expectedFiles = [path.join(d1, '010-a.md'), fileArg].sort();
  assert.ok(findings.some((f) => f.rule === 'duplicate-title' && f.file === expectedFiles[1]));
  assert.ok(findings.some((f) => f.rule === 'duplicate-id' && f.file === expectedFiles[1]));
  assert.ok(findings.some((f) => f.rule === 'id-filename' && f.file === fileArg));
  assert.ok(findings.some((f) => f.rule === 'vague:robust' && f.file === fileArg));
  assert.equal(out.errors, findings.filter((f) => f.severity === 'error').length);
  assert.equal(out.warnings, findings.filter((f) => f.severity === 'warning').length);

  const w = run('--json', tmpdir({ '010-a.md': item({ contract: `${LONG}\netc` }) }));
  assert.equal(w.status, 0);
  assert.equal(JSON.parse(w.stdout).warnings, 1);
});

test('CLI: empty directory is fine', () => {
  const r = run(tmpdir({}));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '0 errors, 0 warnings\n');
  const j = run('--json', tmpdir({}));
  assert.deepEqual(JSON.parse(j.stdout), { findings: [], errors: 0, warnings: 0 });
});

test('CLI: usage errors exit 2 with nothing on stdout', () => {
  for (const args of [[], ['--json'], ['--bogus', 'backlog'], [path.join(os.tmpdir(), 'no-such-lint-path')]]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '');
    assert.notEqual(r.stderr, '');
  }
});

test('CLI: the repository backlog items 001-003 are clean', () => {
  const files = fs
    .readdirSync(path.join(REPO, 'backlog'))
    .filter((n) => /^00[123]-.*\.md$/.test(n))
    .map((n) => path.join('backlog', n));
  assert.equal(files.length, 3);
  const r = run(...files);
  assert.equal(r.status, 0, r.stdout);
  // contract-long warnings are expected for these larger items; nothing else may be reported.
  const other = r.stdout.split('\n').filter((l) => l.includes(': ') && !l.includes(' contract-long: '));
  assert.deepEqual(other, []);
  assert.match(r.stdout, /\n0 errors, \d+ warnings\n$/);
});

const clauseItem = (clauses: string[], id = '010') => item({ id, contract: `${LONG}\n\n${clauses.join('\n')}` });
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. clause ${i + 1}`);
const longOf = (fs: Finding[]) => fs.filter((f) => f.rule === 'contract-long');

test('contract-long: 7 numbered clauses give none, 8 give one at the heading line', () => {
  assert.deepEqual(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(numbered(7)) }])), []);
  const got = longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(numbered(8)) }]));
  assert.deepEqual(got, [{ file: '010-a.md', line: 10, severity: 'warning', rule: 'contract-long' }]);
  const short = lintBacklog([{ path: '010-a.md', text: item({ contract: 'x' }) }]).find((f) => f.rule === 'contract-short');
  assert.equal(got[0].line, short?.line);
  assert.equal(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem([...numbered(11), '12. last']) }])).length, 1);
});

test('contract-long: 8 dash bullets and 8 star bullets', () => {
  const dash = Array.from({ length: 8 }, (_, i) => `- b${i}`);
  const star = Array.from({ length: 8 }, (_, i) => `* b${i}`);
  assert.equal(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(dash) }])).length, 1);
  assert.equal(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(star) }])).length, 1);
});

test('contract-long: indented sub-bullets, paragraphs and blank lines are not counted', () => {
  const c = [...numbered(5), '  - sub', '\t- sub', '   * sub', 'plain paragraph', '', '-nospace', '1.nospace'];
  assert.deepEqual(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(c) }])), []);
});

test('contract-long: clauses inside a fenced block are not counted', () => {
  const c = [...numbered(5), '```', '- a', '- b', '- c', '- d', '```', '  ```', '- e', '  ```', '6. six', '7. seven'];
  assert.deepEqual(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(c) }])), []);
  const after = [...numbered(5), '```', '- a', '```', '- x', '- y', '- z'];
  assert.equal(longOf(lintBacklog([{ path: '010-a.md', text: clauseItem(after) }])).length, 1);
});

test('contract-long: one finding per file', () => {
  const got = longOf(
    lintBacklog([
      { path: '010-a.md', text: clauseItem(numbered(8), '010') },
      { path: '011-b.md', text: clauseItem(numbered(9), '011').replace('A thing', 'Other') },
    ]),
  );
  assert.deepEqual(got.map((f) => f.file), ['010-a.md', '011-b.md']);
});

test('contract-long: no Contract section gives missing-contract only', () => {
  const got = lintBacklog([{ path: '010-a.md', text: item({ contract: null }) }]);
  assert.ok(got.some((f) => f.rule === 'missing-contract'));
  assert.deepEqual(longOf(got), []);
});

test('contract-long: CLI text and --json output', () => {
  const d = tmpdir({ '010-a.md': clauseItem(numbered(8)) });
  const t = run(d);
  assert.match(t.stdout, /warning contract-long: contract has more than 7 clauses\n/);
  assert.equal(t.status, 0);
  const j = JSON.parse(run('--json', d).stdout);
  assert.equal(j.findings[0].rule, 'contract-long');
  assert.equal(j.warnings, 1);
});

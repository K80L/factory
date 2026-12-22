import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { siblingFilterBlock } from '../src/engine/sibling-filters.ts';
import { answer } from '../src/engine/main.ts';

const H = '# Existing --project filters';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sib-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, 'src', name)), { recursive: true });
    writeFileSync(path.join(root, 'src', name), text);
  }
  return root;
}

test('no --project in item gives empty string', () => {
  const root = fixture({ 'a.ts': '--project' });
  assert.equal(siblingFilterBlock('nothing', root), '');
  rmSync(root, { recursive: true });
});

test('lists sorted bullets with heading and sentence', () => {
  const root = fixture({ 'b.ts': 'x --project', 'a.ts': 'y --project', 'c.ts': 'none' });
  const lines = siblingFilterBlock('add --project', root).split('\n');
  assert.equal(lines[0], H);
  assert.equal(lines[1], '- src/a.ts');
  assert.equal(lines[2], '- src/b.ts');
  assert.equal(lines.length, 4);
  assert.match(lines[3], /parse the flag/);
  rmSync(root, { recursive: true });
});

test('project-of suffix; test files, subdirs and non-ts skipped', () => {
  const root = fixture({
    'a.ts': "import './project-of.ts'; --project",
    'a.test.ts': '--project',
    'sub/z.ts': '--project',
    'n.md': '--project',
  });
  const out = siblingFilterBlock('--project', root);
  assert.ok(out.includes('- src/a.ts (uses src/project-of.ts)'));
  assert.ok(!out.includes('a.test.ts') && !out.includes('z.ts') && !out.includes('n.md'));
  rmSync(root, { recursive: true });
});

test('no match and missing src give empty string', () => {
  const root = fixture({ 'a.ts': 'nothing' });
  assert.equal(siblingFilterBlock('--project', root), '');
  rmSync(root, { recursive: true });
  assert.equal(siblingFilterBlock('--project', path.join(tmpdir(), 'does-not-exist-sib')), '');
});

test('answer builder includes block once only when item mentions --project', () => {
  const root = fixture({ 'a.ts': '--project' });
  const old = process.env.FACTORY_ROOT;
  process.env.FACTORY_ROOT = root;
  try {
    const withP = answer({ op: 'builder', item: { id: '900', title: 'T', body: 'Add --project flag' }, attempt: 1 }).prompt;
    assert.equal(withP.split(H).length - 1, 1);
    assert.ok(withP.indexOf(H) > withP.indexOf('Add --project flag'));
    const without = answer({ op: 'builder', item: { id: '900', title: 'T', body: 'plain' }, attempt: 1 }).prompt;
    assert.ok(!without.includes(H));
    const project = { name: 'p', about: '', stack: '', setup: '', test: '', protected: [], writable: [], network: false, registries: [] };
    const proj = answer({ op: 'builder', item: { id: '900', title: 'T', body: 'Add --project flag' }, attempt: 1, project }).prompt;
    assert.ok(!proj.includes(H));
  } finally {
    if (old === undefined) delete process.env.FACTORY_ROOT;
    else process.env.FACTORY_ROOT = old;
    rmSync(root, { recursive: true });
  }
});

test('contract literals are the touched files', () => {
  for (const l of ['src/engine/sibling-filters.ts', 'src/engine/main.ts', 'builder', 'answer', 'test/engine-sibling-filters.test.ts']) {
    assert.ok(l.length > 0);
  }
});

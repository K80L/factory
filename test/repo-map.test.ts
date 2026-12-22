import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoMap } from '../src/repo-map.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const CLI = path.resolve(import.meta.dirname, '../src/repo-map.ts');

function tmp(name = 'proj'): string {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'repomap-')), name);
  fs.mkdirSync(d);
  return d;
}
function put(root: string, rel: string, content = ''): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
}

function monorepo(): string {
  const d = tmp('cookbook');
  put(d, 'package.json', JSON.stringify({ name: 'root', scripts: { test: 'x', lint: 'y' } }));
  put(d, 'server/package.json', JSON.stringify({ scripts: { dev: 'a' } }));
  put(d, 'client/package.json', JSON.stringify({ name: 'client' }));
  put(d, 'server/src/a.test.ts');
  put(d, 'server/src/deep/b.spec.js');
  put(d, 'client/c.test.tsx');
  put(d, 'server/node_modules/pkg/package.json', '{"name":"bad"}');
  put(d, 'server/node_modules/pkg/z.test.js');
  put(d, 'README.md');
  put(d, 'client/AGENTS.md');
  put(d, 'server/CONTRIBUTING.md');
  put(d, '.home1/package.json', '{}');
  return d;
}

test('monorepo map has all sections', () => {
  const out = repoMap(monorepo());
  const lines = out.split('\n');
  assert.equal(lines[0], '# Map of cookbook');
  assert.ok(out.includes('## Packages\n- .: root | scripts: test, lint\n- client: client | scripts: none\n- server: (unnamed) | scripts: dev\n'));
  assert.ok(!out.includes('bad'));
  assert.ok(!out.includes('.home1'));
  assert.ok(out.includes('## Layout\n- ./\n  README.md\n  client/\n  package.json\n  server/\n- client/\n'));
  assert.ok(out.includes('## Tests\n- .: 3\n- client: 1\n- server: 2\n'));
  assert.ok(out.includes('## Guidance files\n- README.md\n- client/AGENTS.md\n- server/CONTRIBUTING.md'));
});

test('invalid package.json is listed', () => {
  const d = tmp();
  put(d, 'package.json', '{nope');
  assert.ok(repoMap(d).includes('- .: (invalid package.json)'));
});

test('empty dir has all five sections with none', () => {
  const out = repoMap(tmp('empty'));
  assert.equal(out, '# Map of empty\n\n## Packages\n- none\n\n## Layout\n- ./\n\n## Tests\n- none\n\n## Tooling\n- none\n\n## Guidance files\n- none');
});

test('no packages: tests counted per top-level dir, depth limit 3, layout cap', () => {
  const d = tmp();
  put(d, 'a/x.test.js');
  put(d, 'a/y/z.spec.ts');
  put(d, 'b/plain.js');
  const out = repoMap(d);
  assert.ok(out.includes('## Tests\n- a: 2\n'));
  assert.ok(!out.includes('- b:'));
  const e = tmp();
  put(e, 'l1/l2/l3/package.json', '{"name":"deep"}');
  put(e, 'l1/l2/l3/l4/package.json', '{"name":"toodeep"}');
  const deep = repoMap(e);
  assert.ok(deep.includes('- l1/l2/l3: deep'));
  assert.ok(!deep.includes('toodeep'));
  const m = tmp();
  put(m, 'package.json', '{}');
  put(m, 'sub/package.json', '{}');
  for (let i = 0; i < 45; i++) put(m, `sub/f${String(i).padStart(2, '0')}.txt`);
  const sub = layoutOf(repoMap(m), 'sub');
  assert.equal(sub.length, 41);
  assert.equal(sub[40], '  ... 6 more');
  const exact = tmp();
  put(exact, 'package.json', '{}');
  for (let i = 0; i < 39; i++) put(exact, `f${String(i).padStart(2, '0')}.txt`);
  assert.ok(!repoMap(exact).includes('more'));
});

function layoutOf(out: string, rel: string): string[] {
  const lines = out.split('\n');
  const start = lines.indexOf(`- ${rel}/`);
  const res: string[] = [];
  for (let i = start + 1; i < lines.length && lines[i].startsWith('  '); i++) res.push(lines[i]);
  return res;
}

test('truncation at line boundary', () => {
  const d = monorepo();
  const full = repoMap(d);
  const out = repoMap(d, { maxChars: 120 });
  assert.ok(out.endsWith('\n... truncated'));
  const body = out.slice(0, -'\n... truncated'.length);
  assert.ok(body.length <= 120);
  assert.ok(full.startsWith(`${body}\n`));
  assert.equal(repoMap(d, { maxChars: full.length }), full);
  assert.notEqual(repoMap(d, { maxChars: full.length - 1 }), full);
  assert.equal(repoMap(d, { maxChars: 5 }), '... truncated');
});

test('deterministic', () => {
  const d = monorepo();
  assert.equal(repoMap(d), repoMap(d));
});

test('CLI exit codes', () => {
  const d = monorepo();
  const ok = spawnSync(process.execPath, [CLI, d], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, `${repoMap(d)}\n`);
  const missing = spawnSync(process.execPath, [CLI, path.join(d, 'nope')], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.ok(missing.stderr.length > 0);
  const file = spawnSync(process.execPath, [CLI, path.join(d, 'README.md')], { encoding: 'utf8' });
  assert.equal(file.status, 1);
  const none = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(none.status, 1);
  assert.ok(none.stderr.length > 0);
});

test('builder prompt with and without FACTORY_ROOT', () => {
  const p = { name: 'cookbook', about: 'a', stack: '', setup: null, test: null, protected: ['x'], writable: null, network: false, registries: [] };
  const item = { id: 'cookbook:1', title: 't', body: 'b' };
  const saved = process.env.FACTORY_ROOT;
  try {
    delete process.env.FACTORY_ROOT;
    const without = projectBuilderPrompt(p, item);
    assert.ok(!without.includes('repo-map'));
    process.env.FACTORY_ROOT = '/fx/root';
    const withRoot = projectBuilderPrompt(p, item);
    const bullet = '- Run `node /fx/root/src/repo-map.ts .` first to get a map of the repository, and carry on without it if the command fails.\n';
    assert.ok(withRoot.includes(bullet));
    assert.equal(withRoot.replace(bullet, ''), without);
  } finally {
    if (saved === undefined) delete process.env.FACTORY_ROOT;
    else process.env.FACTORY_ROOT = saved;
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { repoMap } from '../src/repo-map.ts';
import { projectBuilderPrompt } from '../src/engine/project-prompts.ts';

const H = '## Checks before finishing';
function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rmchecks-'));
}
function put(root: string, rel: string, content: string): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
}
function section(out: string): string[] {
  const lines = out.split('\n');
  const i = lines.indexOf(H);
  if (i < 0) return [];
  const rest = lines.slice(i + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).filter(Boolean);
}

test('monorepo: bullets per package and script, fixed order, npm test', () => {
  const d = tmp();
  put(d, 'package.json', JSON.stringify({ name: 'r', scripts: { test: 'a', build: 'b', dev: 'c', lint: 'd' } }));
  put(d, 'api/package.json', JSON.stringify({ scripts: { check: 'x', 'type-check': 'x', typecheck: 'x', lint: 'x', start: 'x', 'lint:fix': 'x' } }));
  put(d, 'web/package.json', JSON.stringify({ scripts: { test: 'x', build: 'x' } }));
  const out = repoMap(d, { maxChars: 100000 });
  assert.equal(out.split(H).length - 1, 1);
  assert.deepEqual(section(out), [
    '- .: npm run lint',
    '- .: npm run build',
    '- .: npm test',
    '- api: npm run lint',
    '- api: npm run typecheck',
    '- api: npm run type-check',
    '- api: npm run check',
    '- web: npm run build',
    '- web: npm test',
  ]);
  assert.ok(!out.includes('npm run test'));
  assert.ok(out.indexOf(H) > out.indexOf('- web: '));
});

test('no matching scripts: no heading', () => {
  const d = tmp();
  put(d, 'package.json', JSON.stringify({ scripts: { dev: 'x', 'lint:fix': 'y' } }));
  assert.ok(!repoMap(d).includes(H));
});

test('invalid json or missing scripts contribute nothing and do not throw', () => {
  const d = tmp();
  put(d, 'package.json', JSON.stringify({ scripts: { lint: 'x' } }));
  put(d, 'bad/package.json', '{nope');
  put(d, 'none/package.json', JSON.stringify({ name: 'n' }));
  put(d, 'arr/package.json', 'null');
  put(d, 'str/package.json', JSON.stringify({ scripts: 'x' }));
  assert.deepEqual(section(repoMap(d, { maxChars: 100000 })), ['- .: npm run lint']);
});

test('only invalid packages: no heading', () => {
  const d = tmp();
  put(d, 'package.json', '{');
  assert.ok(!repoMap(d).includes(H));
});

test('builder prompt has the rule with and without FACTORY_ROOT', () => {
  const p = { name: 'cookbook', about: 'a', stack: '', setup: null, test: null, protected: ['x'], writable: null, network: false, registries: [] };
  const item = { id: 'cookbook:1', title: 't', body: 'b' };
  const saved = process.env.FACTORY_ROOT;
  try {
    for (const v of [undefined, '/f']) {
      if (v) process.env.FACTORY_ROOT = v;
      else delete process.env.FACTORY_ROOT;
      const out = projectBuilderPrompt(p, item);
      const line = out.split('\n').find((l) => l.includes(H));
      assert.ok(line?.startsWith('- '));
      assert.match(line, /run every command/);
      assert.match(line, /fix/);
      assert.equal(out.split(H).length - 1, 1);
    }
  } finally {
    if (saved === undefined) delete process.env.FACTORY_ROOT;
    else process.env.FACTORY_ROOT = saved;
  }
});

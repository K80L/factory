import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { repoMap } from '../src/repo-map.ts';

function tmp(name = 'proj'): string {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'repomap-t-')), name);
  fs.mkdirSync(d);
  return d;
}
function put(root: string, rel: string, content = ''): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
}
function tooling(out: string): string[] {
  return out.split('## Tooling\n')[1].split('\n\n')[0].split('\n');
}

test('tooling: server and client fixture', () => {
  const d = tmp('cookbook');
  put(d, 'server/package.json', JSON.stringify({ name: 's', dependencies: { express: '1', '@prisma/client': '1' }, devDependencies: { vitest: '1' } }));
  put(d, 'server/src/server.ts');
  put(d, 'server/prisma/schema.prisma');
  put(d, 'client/package.json', JSON.stringify({ dependencies: { react: '1' }, devDependencies: { vitest: '1', vite: '1' } }));
  put(d, 'client/src/main.tsx');
  put(d, 'client/vite.config.ts');
  assert.deepEqual(tooling(repoMap(d)), [
    '- client: test: vitest | frameworks: react, vite | entry: src/main.tsx | config: vite.config.ts',
    '- server: test: vitest | frameworks: express, prisma | entry: src/server.ts | config: prisma/schema.prisma',
  ]);
});

test('tooling: no package.json gives - none', () => {
  const d = tmp();
  put(d, 'a.txt');
  assert.deepEqual(tooling(repoMap(d)), ['- none']);
});

test('tooling: invalid manifest, including non-object JSON', () => {
  const d = tmp();
  put(d, 'package.json', '{nope');
  put(d, 'x/package.json', 'null');
  assert.deepEqual(tooling(repoMap(d)), ['- .: (invalid package.json)', '- x: (invalid package.json)']);
});

test('tooling: node:test fallback, none, and runner priority', () => {
  const d = tmp();
  put(d, 'a/package.json', JSON.stringify({ scripts: { test: 'node --test test/*.ts' } }));
  put(d, 'b/package.json', JSON.stringify({ scripts: { test: 'echo hi' } }));
  put(d, 'c/package.json', JSON.stringify({ devDependencies: { jest: '1', vitest: '1', mocha: '1' } }));
  put(d, 'd/package.json', JSON.stringify({ dependencies: { jest: '1', mocha: '1' } }));
  put(d, 'e/package.json', JSON.stringify({ devDependencies: { '@playwright/test': '1', ava: '1' } }));
  put(d, 'f/package.json', JSON.stringify({ devDependencies: { '@playwright/test': '1' }, scripts: { test: 'node --test' } }));
  put(d, 'g/package.json', JSON.stringify({ devDependencies: { mocha: '1' } }));
  const t = tooling(repoMap(d));
  assert.match(t[0], /^- a: test: node:test \|/);
  assert.equal(t[1], '- b: test: none | frameworks: none | entry: none | config: none');
  assert.match(t[2], /^- c: test: vitest \|/);
  assert.match(t[3], /^- d: test: jest \|/);
  assert.match(t[4], /^- e: test: ava \|/);
  assert.match(t[5], /^- f: test: playwright \|/);
  assert.match(t[6], /^- g: test: mocha \|/);
});

test('tooling: frameworks, bin string and object, dedupe, sorting, configs', () => {
  const d = tmp();
  put(d, 'a/package.json', JSON.stringify({
    main: 'index.js', module: 'lib/m.js', bin: 'cli.js',
    dependencies: { zod: '1', vue: '1', svelte: '1', fastify: '1', koa: '1', next: '1', prisma: '1' },
    devDependencies: { typescript: '1' },
  }));
  put(d, 'a/index.js');
  put(d, 'a/tsconfig.json');
  put(d, 'a/Dockerfile');
  put(d, 'a/.env.example');
  put(d, 'b/package.json', JSON.stringify({ main: 5, bin: { x: 'bin/x.js', y: 'bin/y.js', z: 3 } }));
  put(d, 'b/src/index.ts');
  put(d, 'b/index.ts');
  put(d, 'b/eslint.config.mjs');
  put(d, 'b/.oxlintrc.json');
  const t = tooling(repoMap(d));
  assert.equal(t[0], '- a: test: none | frameworks: fastify, koa, next, prisma, svelte, typescript, vue, zod | entry: cli.js, index.js, lib/m.js | config: .env.example, Dockerfile, tsconfig.json');
  assert.equal(t[1], '- b: test: none | frameworks: none | entry: bin/x.js, bin/y.js, index.ts, src/index.ts | config: .oxlintrc.json, eslint.config.mjs');
});

test('tooling: heading between Tests and Guidance files; deterministic; truncation', () => {
  const d = tmp();
  put(d, 'package.json', JSON.stringify({ name: 'r' }));
  put(d, 'README.md');
  const a = repoMap(d);
  assert.equal(repoMap(d), a);
  assert.ok(a.indexOf('## Tests') < a.indexOf('## Tooling'));
  assert.ok(a.indexOf('## Tooling') < a.indexOf('## Guidance files'));
  assert.ok(repoMap(d, { maxChars: 120 }).endsWith('... truncated'));
});

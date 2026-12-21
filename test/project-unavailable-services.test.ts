import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectBuilderPrompt, unavailableServices } from '../src/engine/project-prompts.ts';
import type { ProjectBrief } from '../src/engine/project-prompts.ts';

const END = "Fake it the way the project's existing tests do, and never start or call it.";
const brief = (stack: string, network = true): ProjectBrief => ({
  name: 'x', about: 'a', stack, setup: null, test: null, protected: ['p'], writable: null, network, registries: ['npm'],
});
const item = { id: 'x:1', title: 't', body: 'b' };
const H = '# Services you do not have';

test('cookbook stack gives database then API lines', () => {
  const r = unavailableServices({ stack: 'Node 20, Express 4, Prisma 5 on PostgreSQL, zod, @google/genai, cheerio', network: true });
  assert.equal(r.length, 2);
  assert.ok(r[0].startsWith('- No database is running'));
  assert.ok(r[0].includes('prisma') && r[0].includes('postgres'));
  assert.ok(r[1].startsWith('- External APIs are not reachable'));
  assert.ok(r[1].includes('@google/genai'));
  for (const l of r) assert.ok(l.endsWith(END));
});

test('empty and non-matching stacks give nothing', () => {
  assert.deepEqual(unavailableServices({ stack: '', network: false }), []);
  assert.deepEqual(unavailableServices({ stack: 'React, Vite', network: true }), []);
});

test('mixed case browser, with network off', () => {
  const r = unavailableServices({ stack: 'Playwright', network: false });
  assert.equal(r.length, 1);
  assert.ok(r[0].startsWith('- No browser is available'));
  assert.ok(r[0].endsWith(END));
});

test('all three rules in order', () => {
  const r = unavailableServices({ stack: 'redis stripe selenium', network: false });
  assert.equal(r.length, 3);
  assert.ok(r[0].startsWith('- No database') && r[1].startsWith('- External') && r[2].startsWith('- No browser'));
});

test('prompt places section between Environment and Rules', () => {
  const lines = unavailableServices(brief('Prisma, @google/genai'));
  const pr = projectBuilderPrompt(brief('Prisma, @google/genai'), item);
  const e = pr.indexOf('# Environment'), s = pr.indexOf(H), r = pr.indexOf('# Rules');
  assert.ok(e >= 0 && e < s && s < r);
  assert.ok(pr.includes(`${H}\n${lines.join('\n')}\n`));
});

test('prompt for browser stack and no-match prompt', () => {
  assert.ok(projectBuilderPrompt(brief('Playwright'), item).includes(H));
  for (const st of ['', 'React, Vite']) {
    const pr = projectBuilderPrompt(brief(st), item);
    assert.ok(!pr.includes(H));
    assert.ok(pr.includes('\n\n# Rules\n'));
  }
});

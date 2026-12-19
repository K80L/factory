import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer } from '../src/engine/main.ts';
import { droppedProposals } from '../src/engine/dropped.ts';
import { projectProposerPrompt } from '../src/engine/project-prompts.ts';

let n = 0;
function ev(kind: string, data: unknown, raw?: string): any {
  return { id: ++n, ts: 't', job_id: null, kind, data: raw ?? JSON.stringify(data) };
}
function rej(id: string, title: string, project?: string): any[] {
  const extra = project ? { project } : {};
  return [
    ev('proposal', { outcome: 'proposed', id, title, ...extra }),
    ev('proposal', { outcome: 'rejected', id, reason: 'dup', ...extra }),
  ];
}
const project = { name: 'cookbook', about: 'recipes', stack: 'node', setup: '', test: 'npm test', protected: [], writable: ['src/'], network: false, registries: [] };
const base = { op: 'proposer', project, charter: 'c', items: [{ id: '001', title: 'x', status: 'done' }], snapshotDb: '/tmp/s.db' };

test('project proposer lists only that project dropped proposals, before How to decide', () => {
  const events = [...rej('002', 'CookTitle', 'cookbook'), ...rej('003', 'OtherTitle', 'other'), ...rej('004', 'FactoryTitle')];
  const p = answer(base, { events }).prompt;
  assert.ok(p.includes('CookTitle'));
  assert.ok(!p.includes('OtherTitle') && !p.includes('FactoryTitle'));
  assert.ok(p.indexOf('# Proposals that never reached') < p.indexOf('# How to decide'));
  const d = droppedProposals(events, []);
  assert.ok(d.includes('FactoryTitle') && !d.includes('CookTitle') && !d.includes('OtherTitle'));
  assert.ok(droppedProposals(events, [], 'cookbook').includes('CookTitle'));
  assert.equal(droppedProposals(events, [], 'nope'), '');
});

test('no matching events: prompt equals projectProposerPrompt', () => {
  const events = rej('003', 'OtherTitle', 'other');
  const want = projectProposerPrompt(project as any, 'c', base.items as any, '/tmp/s.db');
  assert.equal(answer(base, { events }).prompt, want);
  assert.equal(answer(base).prompt, want);
});

test('malformed data does not throw; accepted proposals are not dropped', () => {
  assert.equal(droppedProposals([ev('proposal', null, '{bad'), ev('proposal', null, 'null')], [], 'cookbook'), '');
  const acc = [
    ev('proposal', { outcome: 'proposed', id: '007', title: 'Done1', project: 'cookbook' }),
    ev('item_added', { id: '007', project: 'cookbook' }),
  ];
  assert.equal(droppedProposals(acc, [], 'cookbook'), '');
});

test('builder with project tolerates null previousFailure', () => {
  const item = { id: '1', title: 't', body: 'b' };
  assert.equal(
    answer({ op: 'builder', item, project, previousFailure: null }).prompt,
    answer({ op: 'builder', item, project }).prompt,
  );
});

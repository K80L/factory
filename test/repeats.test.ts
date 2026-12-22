import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatedTitles } from '../src/engine/repeats.ts';
import { answer } from '../src/engine/main.ts';

const H = '# Items that repeated a stuck item';
const LAST = 'Do not propose another variant of these. Propose something on a different subject, or say what made the stuck one fail and how yours avoids it.';
const A = 'Calibration report: filter by project with --project';
const B = 'Calibration report: --project filter only, using project-of.ts';

test('repeatedTitles formats a repeat', () => {
  const out = repeatedTitles([
    { id: '043', title: A, status: 'stuck' },
    { id: '049', title: B, status: 'done' },
  ]);
  assert.equal(out, [H, '- 049 repeats 043 (stuck)', LAST].join('\n'));
});

test('parked counts, sorted, earlier id never repeats later', () => {
  const t = 'Alpha beta gamma delta';
  const out = repeatedTitles([
    { id: '012', title: t, status: 'done' },
    { id: '011', title: t, status: 'parked' },
    { id: '010', title: t, status: 'stuck' },
  ]);
  assert.equal(
    out.split('\n').slice(1, -1).join('|'),
    '- 011 repeats 010 (stuck)|- 012 repeats 010 (stuck)|- 012 repeats 011 (parked)',
  );
});

test('non-matches return empty string', () => {
  assert.equal(repeatedTitles('x' as any), '');
  assert.equal(repeatedTitles(null as any), '');
  assert.equal(repeatedTitles([]), '');
  assert.equal(repeatedTitles([{ id: '1', title: A, status: 'done' }, { id: '2', title: A, status: 'done' }]), '');
  assert.equal(repeatedTitles([{ id: '2', title: A, status: 'stuck' }, { id: '1', title: A, status: 'done' }]), '');
  assert.equal(repeatedTitles([{ id: '1', title: A, status: 'stuck' }, { id: '1', title: A, status: 'done' }]), '');
  assert.equal(repeatedTitles([{ id: '1', title: A, status: 'stuck' }, { id: '2', title: 'Quota tool reads usage', status: 'done' }]), '');
});

test('invalid entries are skipped', () => {
  const items: any[] = [
    null, 5, 'x',
    { id: '1', status: 'stuck' },
    { id: '2', title: A },
    { id: '3', title: 7, status: 'stuck' },
    { id: '043', title: A, status: 'stuck' },
    { id: '049', title: B, status: 'done' },
  ];
  assert.equal(repeatedTitles(items), [H, '- 049 repeats 043 (stuck)', LAST].join('\n'));
});

test('empty token sets never similar; short tokens dropped', () => {
  assert.equal(repeatedTitles([{ id: '1', title: '--', status: 'stuck' }, { id: '2', title: '!!', status: 'done' }]), '');
  assert.equal(repeatedTitles([{ id: '1', title: 'a b', status: 'stuck' }, { id: '2', title: 'a b', status: 'done' }]), '');
});

test('jaccard threshold 0.5 is inclusive, digits and case count', () => {
  assert.equal(repeatedTitles([{ id: '1', title: 'aaa bbb', status: 'stuck' }, { id: '2', title: 'aaa ccc', status: 'done' }]), '');
  assert.match(repeatedTitles([{ id: '1', title: 'AAA bbb', status: 'stuck' }, { id: '2', title: 'aaa-bbb-ccc-ddd', status: 'done' }]), /- 2 repeats 1 \(stuck\)/);
  assert.match(repeatedTitles([{ id: '1', title: 'v2 a1b', status: 'stuck' }, { id: '2', title: 'v2 a1b', status: 'done' }]), /repeats/);
  assert.match(repeatedTitles([{ id: '1', title: 'foo_bar', status: 'stuck' }, { id: '2', title: 'foo\u00e9bar', status: 'done' }]), /repeats/);
});

const req = (items: any[]) => ({ op: 'proposer', charter: 'c', items, snapshotDb: '/nonexistent' });

test('answer proposer includes heading once for similar items', () => {
  const p = answer(req([
    { id: '043', title: A, status: 'stuck' },
    { id: '049', title: B, status: 'stuck' },
    { id: '050', title: 'Unrelated quota thing', status: 'done' },
  ])).prompt;
  assert.equal(p.split(H).length, 2);
  assert.ok(p.includes('- 049 repeats 043 (stuck)'));
});

test('answer proposer omits heading for unrelated items and items without title', () => {
  const p = answer(req([
    { id: '043', title: A, status: 'stuck' },
    { id: '050', title: 'Quota usage tool', status: 'done' },
    { id: '051', status: 'done' },
  ])).prompt;
  assert.ok(!p.includes(H));
});

test('project proposer prompt has the block too', () => {
  const project = { name: 'x', about: '', stack: '', setup: '', test: '', protected: [], writable: [], network: false, registries: [] };
  const p = answer({ ...req([{ id: '043', title: A, status: 'stuck' }, { id: '049', title: B, status: 'done' }]), project }).prompt;
  assert.equal(p.split(H).length, 2);
});

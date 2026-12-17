// End-to-end tests of the factory loop against a fake `claude`.
// Each test builds a throwaway repo with a copy of this kernel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FactoryDb } from '../db.ts';

const KERNEL = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(KERNEL, '..');
const FAKE = path.join(import.meta.dirname, 'fake-claude.ts');

const ITEM = `---
id: 900
title: Hello
---
## Contract
\`node src/hello.ts\` prints \`hello world\`.
`;

const HIDDEN = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
test('SECRET-CHECK-NAME prints hello world', () => {
  const out = execFileSync(process.execPath, [path.join(process.env.FACTORY_SUBJECT, 'src/hello.ts')], { encoding: 'utf8' });
  assert.equal(out, 'hello world\\n');
});
`;

interface Sandbox {
  root: string;
  state: string;
  probe: string;
  run: (args: string[], extraEnv?: Record<string, string>) => { code: number | null; out: string };
  db: () => FactoryDb;
}

function sandbox(scenarios: string): Sandbox {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-kt-')));
  const root = path.join(base, 'repo');
  const state = path.join(base, 'state');
  const probe = path.join(base, 'probe');
  const work = path.join(base, 'work');
  for (const d of [root, state, probe]) fs.mkdirSync(d, { recursive: true });
  fs.cpSync(KERNEL, path.join(root, 'kernel'), { recursive: true });
  for (const f of ['package.json', 'CLAUDE.md', '.gitignore']) fs.copyFileSync(path.join(REPO, f), path.join(root, f));
  fs.mkdirSync(path.join(root, 'backlog'));
  fs.mkdirSync(path.join(root, 'holdout'));
  fs.writeFileSync(path.join(root, 'backlog/900-hello.md'), ITEM);
  fs.writeFileSync(path.join(root, 'holdout/900-hello.test.ts'), HIDDEN);
  const wrapper = path.join(base, 'claude');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${FAKE}" "$@"\n`, { mode: 0o755 });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

  return {
    root,
    state,
    probe,
    run(args, extraEnv = {}) {
      const r = spawnSync(process.execPath, ['--no-warnings', path.join(root, 'kernel/run.ts'), ...args], {
        encoding: 'utf8',
        timeout: 120_000,
        env: {
          ...process.env,
          FACTORY_AGENT_CMD: wrapper,
          FACTORY_WORK_DIR: work,
          FAKE_STATE: state,
          FAKE_SCENARIOS: scenarios,
          FAKE_PROBE_DIR: probe,
          ...extraEnv,
        },
      });
      return { code: r.status, out: r.stdout + r.stderr };
    },
    db: () => new FactoryDb(path.join(root, '.factory/factory.db'), { readOnly: true }),
  };
}

const onMain = (root: string, file: string) =>
  spawnSync('git', ['cat-file', '-e', `main:${file}`], { cwd: root }).status === 0;
const branches = (root: string) => execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: root, encoding: 'utf8' }).trim().split('\n');

test('good work merges into main', () => {
  const s = sandbox('good');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  const db = s.db();
  const jobs = db.jobs();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'merged', jobs[0].failure ?? '');
  assert.equal(jobs[0].cost_usd, 0.42);
  assert.ok(onMain(s.root, 'src/hello.ts'));
  assert.ok(onMain(s.root, 'test/hello.test.ts'));
  assert.deepEqual(branches(s.root), ['main'], 'job branch removed');
  const kinds = db.recentEvents(500).map((e) => e.kind);
  for (const k of ['factory_start', 'job_start', 'agent_init', 'rate_limit', 'tool', 'gate', 'merge', 'job_end', 'factory_stop']) {
    assert.ok(kinds.includes(k), `event ${k} logged`);
  }
  // The builder ran with the sandbox and permission flags.
  const args: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-1.json'), 'utf8'));
  assert.ok(args.includes('--permission-prompts') && args.includes('--settings') && args.includes('--setting-sources'));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.equal(settings.sandbox.enabled, true);
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  db.close();
});

test('hidden checks reject wrong work; retry gets the failure but not the hidden source', () => {
  const s = sandbox('badwork,good');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => [j.status, j.attempt]), [['failed', 1], ['merged', 2]]);
  assert.match(jobs[0].failure ?? '', /gate "holdout" failed/);
  const retryPrompt = fs.readFileSync(path.join(s.state, 'prompt-2.txt'), 'utf8');
  assert.match(retryPrompt, /previous attempt was rejected/);
  assert.ok(!retryPrompt.includes('FACTORY_SUBJECT'), 'hidden test source not leaked');
  assert.ok(branches(s.root).includes('failed/job-1'), 'failed work kept for inspection');
});

test('changing the kernel is rejected', () => {
  const s = sandbox('tamper');
  s.run(['--once']);
  const [job] = s.db().jobs();
  assert.equal(job.status, 'failed');
  assert.match(job.failure ?? '', /scope.*kernel\/gates\.ts/s);
  assert.ok(!onMain(s.root, 'src/hello.ts'), 'nothing merged');
});

test('a builder that changes nothing fails', () => {
  const s = sandbox('nothing');
  s.run(['--once']);
  assert.equal(s.db().jobs()[0].status, 'failed');
});

test('three failures leave the item stuck', () => {
  const s = sandbox('badwork');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => j.status), ['failed', 'failed', 'failed']);
});

test('gates run builder code in a jail: no writes outside the worktree', () => {
  const s = sandbox('escape');
  s.run(['--once']);
  const [job] = s.db().jobs();
  assert.equal(job.status, 'failed');
  assert.match(job.failure ?? '', /gate "tests" failed/);
  assert.ok(!fs.existsSync(path.join(s.probe, 'escaped.txt')), 'write outside the worktree was blocked');
});

test('usage limit pauses the factory without using up an attempt', () => {
  const s = sandbox('limit');
  s.run(['--until-idle']);
  const db = s.db();
  const jobs = db.jobs();
  assert.deepEqual(jobs.map((j) => j.status), ['limited']);
  assert.ok(Number(db.getState('paused_until')) > Date.now() + 30 * 60_000, 'paused until the reset');
  assert.ok(!fs.existsSync(path.join(s.root, '.factory/STOP')), 'not a hard stop');
});

for (const scenario of ['overage', 'apikey']) {
  test(`billing guard: ${scenario} kills the session and stops the factory`, () => {
    const s = sandbox(scenario);
    s.run(['--until-idle']);
    const jobs = s.db().jobs();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'aborted');
    assert.match(jobs[0].failure ?? '', /billing guard/);
    assert.ok(!onMain(s.root, 'src/hello.ts'), 'nothing merged');
    assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
    const again = s.run(['--until-idle']);
    assert.equal(again.code, 1, 'refuses to start while stopped');
    assert.match(again.out, /factory is stopped/);
  });
}

test('billing guard: a non-subscription login stops the factory before any session', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { FAKE_AUTH: 'console' });
  assert.equal(s.db().jobs().length, 0);
  assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

test('headroom: high utilization pauses after the session', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { FACTORY_MAX_UTILIZATION: '0.05' });
  const db = s.db();
  assert.equal(db.jobs()[0].status, 'merged');
  assert.ok(Number(db.getState('paused_until')) > Date.now());
  assert.match(db.getState('paused_reason') ?? '', /headroom/);
});

test('status renders', () => {
  const s = sandbox('good');
  s.run(['--until-idle']);
  const out = execFileSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/status.ts')], { encoding: 'utf8' });
  assert.match(out, /factory/);
  assert.match(out, /900 {2}Hello/);
  assert.match(out, /1 merged/);
});

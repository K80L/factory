// End-to-end tests of the factory loop against a fake `claude`.
// Each test builds a throwaway repo with a copy of this kernel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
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
  base: string;
  root: string;
  state: string;
  probe: string;
  run: (args: string[], extraEnv?: Record<string, string>) => { code: number | null; out: string };
  db: () => FactoryDb;
}

// The developer's own shell settings must not switch the tests into API-key mode.
const cleanEnv = () => {
  const env = { ...process.env };
  for (const k of ['FACTORY_API_KEY_HELPER', 'FACTORY_MAX_USD_PER_DAY', 'FACTORY_LINE_PORT']) delete env[k];
  return env;
};

function sandbox(scenarios: string, opts: { noItems?: boolean; engine?: string } = {}): Sandbox {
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
  if (!opts.noItems) {
    fs.writeFileSync(path.join(root, 'backlog/900-hello.md'), ITEM);
    fs.writeFileSync(path.join(root, 'holdout/900-hello.test.ts'), HIDDEN);
  }
  fs.copyFileSync(path.join(REPO, 'backlog/_charter.md'), path.join(root, 'backlog/_charter.md'));
  if (opts.engine) {
    fs.mkdirSync(path.join(root, 'src/engine'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/engine/main.ts'), opts.engine);
  }
  const wrapper = path.join(base, 'claude');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${FAKE}" "$@"\n`, { mode: 0o755 });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

  return {
    base,
    root,
    state,
    probe,
    run(args, extraEnv = {}) {
      const r = spawnSync(process.execPath, ['--no-warnings', path.join(root, 'kernel/run.ts'), ...args], {
        encoding: 'utf8',
        timeout: 120_000,
        env: {
          ...cleanEnv(),
          FACTORY_AGENT_CMD: wrapper,
          FACTORY_WORK_DIR: work,
          FAKE_STATE: state,
          FAKE_SCENARIOS: scenarios,
          FAKE_PROBE_DIR: probe,
          FACTORY_SELF_BACKLOG: '0',
          FACTORY_PROJECTS_DIR: path.join(base, 'projects'),
          FACTORY_CACHE_DIR: path.join(base, 'cache'),
          FACTORY_LINE_PORT: '0',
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

const retryCli = (s: Sandbox, ...args: string[]) => {
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/retry.ts'), ...args], {
    encoding: 'utf8',
    env: { ...cleanEnv(), FACTORY_PROJECTS_DIR: path.join(s.base, 'projects') },
  });
  return { code: r.status, out: r.stdout + r.stderr };
};

test('retry: a stuck item gets fresh attempts; its old failures stay but stop counting', () => {
  const s = sandbox('badwork,badwork,badwork,good');
  s.run(['--until-idle']);
  const st = spawnSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/status.ts')], { encoding: 'utf8', env: cleanEnv() }).stdout;
  assert.match(st, /900 .*stuck · 3 failed/);
  const r = retryCli(s, 'factory:900');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /item 900 .* was stuck; it gets 3 fresh attempts/);
  const again = s.run(['--until-idle']);
  assert.equal(again.code, 0, again.out);
  const db = s.db();
  assert.deepEqual(db.jobs().map((j) => [j.status, j.attempt]), [['failed', 1], ['failed', 2], ['failed', 3], ['merged', 4]]);
  // Attempt numbers keep counting, so metrics don't see a second first try.
  assert.ok(!fs.readFileSync(path.join(s.state, 'prompt-4.txt'), 'utf8').includes('previous attempt was rejected'), 'a fresh attempt gets no old failure');
  const ev = db.recentEvents(1, undefined, 'item_retried')[0];
  assert.deepEqual(JSON.parse(ev.data), { item: '900', was: 'stuck', after: 3 });
  assert.ok(onMain(s.root, 'src/hello.ts'));
  // Done items, unknown items and bad arguments are refused.
  for (const [args, msg] of [[['900'], /900 is done/], [['901'], /no item 901/], [[], /usage/], [['900', 'x'], /usage/], [['nope:001'], /no registered project "nope"/]] as [string[], RegExp][]) {
    const bad = retryCli(s, ...args);
    assert.equal(bad.code, 1, `${args}: ${bad.out}`);
    assert.match(bad.out, msg);
  }
});

test('retry: a parked item is unparked and taken back out of the proposal halt', () => {
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FACTORY_MAX_PROPOSALS_PER_DAY: '5', FACTORY_PROPOSAL_HALT_STREAK: '1', FAKE_PROPOSE: 'good', FAKE_EXAM: 'weak' });
  assert.equal(s.db().getState('proposal_streak'), '1');
  const r = retryCli(s, '001');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /was parked/);
  const db = s.db();
  assert.equal(db.getState('parked:001'), undefined);
  assert.equal(db.getState('proposal_streak'), '0');
  assert.equal(db.getState('streak_counted:001'), undefined);
  db.close();
  const twice = retryCli(s, '001');
  assert.equal(twice.code, 1);
  assert.match(twice.out, /001 is pending/);
});

test('retry: a count already wiped by --reset-proposals is not taken back again', () => {
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FACTORY_MAX_PROPOSALS_PER_DAY: '5', FACTORY_PROPOSAL_HALT_STREAK: '1', FAKE_PROPOSE: 'good', FAKE_EXAM: 'weak' });
  s.run(['--once', '--reset-proposals'], { ...SELF, FAKE_PROPOSE: 'skip' });
  // Two later factory items end stuck after the reset.
  const w = new FactoryDb(path.join(s.root, '.factory/factory.db'));
  w.setState('proposal_streak', 2);
  w.close();
  const r = retryCli(s, '001');
  assert.equal(r.code, 0, r.out);
  const db = s.db();
  assert.equal(db.getState('proposal_streak'), '2', 'the later counts stay');
  assert.equal(db.getState('streak_counted:001'), undefined, 'it can be counted again if it fails again');
  db.close();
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

// Opt-in API-key billing: sessions get the helper and must bill through it.
const API = { FACTORY_API_KEY_HELPER: '/usr/bin/true', FAKE_AUTH: 'console' };
const nextMidnight = () => {
  const d = new Date();
  d.setHours(24, 0, 0, 0);
  return d.getTime();
};

test('api key: with FACTORY_API_KEY_HELPER, sessions bill through the helper and work merges', () => {
  const s = sandbox('good');
  const r = s.run(['--until-idle'], API);
  assert.equal(r.code, 0, r.out);
  assert.equal(s.db().jobs()[0].status, 'merged');
  assert.ok(!fs.existsSync(path.join(s.root, '.factory/STOP')));
  const args: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-1.json'), 'utf8'));
  assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).apiKeyHelper, '/usr/bin/true');
});

test('api key: without the opt-in, sessions get no helper', () => {
  const s = sandbox('good');
  s.run(['--until-idle']);
  const args: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-1.json'), 'utf8'));
  assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).apiKeyHelper, undefined);
});

test('api key: a session billed some other way still stops the factory', () => {
  const s = sandbox('apikey');
  s.run(['--until-idle'], API);
  assert.match(s.db().jobs()[0].failure ?? '', /billing guard/);
  assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
});

test('api key: a helper that is not executable stops the factory before any session', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { ...API, FACTORY_API_KEY_HELPER: path.join(s.base, 'missing') });
  assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

test('api key: subscription extra-usage signals do not apply', () => {
  const s = sandbox('overage');
  const r = s.run(['--until-idle'], API);
  assert.doesNotMatch(s.db().jobs()[0].failure ?? '', /billing guard/, r.out);
  assert.ok(!fs.existsSync(path.join(s.root, '.factory/STOP')), r.out);
});

test('spend cap: reaching it pauses until midnight; a higher cap resumes', () => {
  const s = sandbox('good');
  const capped = { ...API, FAKE_COST: '0.42', FACTORY_MAX_USD_PER_DAY: '0.4' };
  const before = nextMidnight();
  s.run(['--until-idle'], capped);
  let db = s.db();
  assert.equal(db.jobs()[0].status, 'merged');
  assert.ok([before, nextMidnight()].includes(Number(db.getState('paused_until'))), 'paused until midnight');
  assert.match(db.getState('paused_reason') ?? '', /^daily spend cap: \$0\.42 of \$0\.4 spent today/);
  assert.ok(!fs.existsSync(path.join(s.root, '.factory/STOP')), 'not a hard stop');
  db.close();

  // Still capped: another item waits, no session starts.
  fs.writeFileSync(path.join(s.root, 'backlog/901-again.md'), ITEM.replace('id: 900', 'id: 901'));
  fs.writeFileSync(path.join(s.root, 'holdout/901-again.test.ts'), HIDDEN);
  s.run(['--until-idle'], capped);
  assert.equal(fs.readFileSync(path.join(s.state, 'calls'), 'utf8'), '1');

  // Restarted with a higher cap: the pause lifts and work goes on.
  s.run(['--until-idle'], { ...capped, FACTORY_MAX_USD_PER_DAY: '10' });
  db = s.db();
  assert.ok(Number(fs.readFileSync(path.join(s.state, 'calls'), 'utf8')) > 1, 'sessions ran again');
  assert.ok(Number(db.getState('paused_until') ?? 0) < Date.now(), 'no longer paused');
  db.close();
});

test('spend cap: checked before every session, not only between jobs', () => {
  const s = sandbox('good', { noItems: true });
  const before = nextMidnight();
  const r = s.run(['--until-idle'], { ...API, ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'good', FAKE_COST: '0.42', FACTORY_MAX_USD_PER_DAY: '0.4' });
  assert.ok(fs.existsSync(path.join(s.state, 'calls-propose')), 'proposer ran');
  assert.ok(!fs.existsSync(path.join(s.state, 'calls-exam')), `examiner did not start over the cap\n${r.out}`);
  const db = s.db();
  assert.match(db.getState('paused_reason') ?? '', /^daily spend cap/);
  assert.ok(Number(db.getState('paused_until')) >= before);
  db.close();
});

test('spend cap: unbilled subscription estimates earlier in the day do not count', () => {
  const s = sandbox('good', { noItems: true });
  const db = new FactoryDb(path.join(s.root, '.factory/factory.db'));
  db.event('agent_result', { role: 'builder', outcome: 'done', cost_usd: 500 });
  db.event('agent_result', { role: 'builder', outcome: 'done', cost_usd: 0.3, api_key: true });
  db.close();
  s.run(['--until-idle'], { ...API, FACTORY_MAX_USD_PER_DAY: '1' });
  const after = s.db();
  assert.ok(!(after.getState('paused_reason') ?? '').startsWith('daily spend cap'), 'only the $0.30 API session counts');
  after.close();
});

test('spend cap: a bad cap value stops the factory before any session', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { ...API, FACTORY_MAX_USD_PER_DAY: '$150' });
  assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

test('api key: sessions cannot read the helper or see its variable', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], API);
  const args: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-1.json'), 'utf8'));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.ok(settings.permissions.deny.includes('Read(//usr/bin/true)'), 'Read tool denied');
  assert.ok(settings.sandbox.credentials.files.some((f: { path: string; mode: string }) => f.path === '/usr/bin/true' && f.mode === 'deny'), 'sandboxed Bash denied');
  const env: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'env-1.json'), 'utf8'));
  assert.ok(!env.includes('FACTORY_API_KEY_HELPER'), 'not in the session environment');
});

test('api key: a relative helper path is refused before any session', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { ...API, FACTORY_API_KEY_HELPER: 'kernel/run.ts' });
  assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

test('factory line: a bad port is refused before the factory starts', () => {
  const s = sandbox('good');
  const r = s.run(['--until-idle'], { FACTORY_LINE_PORT: '99999' });
  assert.equal(r.code, 1);
  assert.match(r.out, /FACTORY_LINE_PORT must be a port number/);
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

test('api key: a directory is not accepted as the helper', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { ...API, FACTORY_API_KEY_HELPER: '/usr/bin' });
  assert.ok(fs.existsSync(path.join(s.root, '.factory/STOP')));
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

test('spend cap: does not apply on a subscription', () => {
  const s = sandbox('good');
  s.run(['--until-idle'], { FAKE_COST: '500' });
  const db = s.db();
  assert.ok(!(db.getState('paused_reason') ?? '').startsWith('daily spend cap'));
  db.close();
});

const freePort = async () => {
  const srv = http.createServer().listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const { port } = srv.address() as { port: number };
  srv.close();
  return port;
};

test('factory line: the factory serves the line page while it runs, and still exits when done', async () => {
  const s = sandbox('good', { noItems: true });
  const port = await freePort();
  const env = { ...cleanEnv(), FACTORY_AGENT_CMD: path.join(s.base, 'claude'), FACTORY_WORK_DIR: path.join(s.base, 'work'), FAKE_STATE: s.state, FACTORY_SELF_BACKLOG: '0', FACTORY_PROJECTS_DIR: path.join(s.base, 'projects'), FACTORY_LINE_PORT: String(port) };
  const child = spawn(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/run.ts')], { env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  try {
    for (let i = 0; i < 100 && !/backlog empty/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, new RegExp(`factory line at http://127.0.0.1:${port}`));
    const res = await fetch(`http://127.0.0.1:${port}/api/line`);
    assert.equal(res.status, 200);
    assert.ok(!('error' in (await res.json())), 'line snapshot from the live database');
  } finally {
    child.kill('SIGINT');
    child.kill('SIGINT');
    if (child.exitCode === null) await once(child, 'exit');
  }
  // A run that ends on its own closes the page too, so the process exits.
  const r = s.run(['--until-idle'], { FACTORY_LINE_PORT: String(port) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /factory line at/);
});

test('status renders', () => {
  const s = sandbox('good');
  s.run(['--until-idle']);
  const out = execFileSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/status.ts')], { encoding: 'utf8' });
  assert.match(out, /factory/);
  assert.match(out, /900 {2}Hello/);
  assert.match(out, /1 merged/);
});

// ── Self-written backlog ────────────────────────────────────────────────────

const SELF = { FACTORY_SELF_BACKLOG: '1', FACTORY_MAX_PROPOSALS_PER_DAY: '1' };
const events = (s: Sandbox, kind: string) => s.db().recentEvents(10_000).reverse().filter((e) => e.kind === kind).map((e) => JSON.parse(e.data));

// npm run add, in a sandbox: the drafter is the fake proposer (FAKE_PROPOSE).
function addCli(s: Sandbox, args: string[], extraEnv: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/add.ts'), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    input: '',
    env: {
      ...cleanEnv(),
      FACTORY_AGENT_CMD: path.join(s.base, 'claude'),
      FACTORY_WORK_DIR: path.join(s.base, 'work'),
      FAKE_STATE: s.state,
      FAKE_PROBE_DIR: s.probe,
      FACTORY_PROJECTS_DIR: path.join(s.base, 'projects'),
      FACTORY_CACHE_DIR: path.join(s.base, 'cache'),
      FAKE_PROPOSE: 'good',
      ...extraEnv,
    },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const requestFiles = (s: Sandbox, sub = '') => {
  const d = path.join(s.root, '.factory/requests', sub);
  return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')) : [];
};

test('npm run add: the draft is queued, the factory writes its checks, commits it and builds it first', () => {
  const s = sandbox('greet,good');
  const a = addCli(s, ['greet', 'people', 'by', 'name', '--yes']);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /Greeter/);
  assert.match(a.out, /## Contract/);
  assert.match(a.out, /Queued/);
  assert.match(a.out, /isn't running/);
  assert.equal(requestFiles(s).length, 1);
  const draftPrompt = fs.readFileSync(path.join(s.state, 'propose-prompt-1.txt'), 'utf8');
  assert.match(draftPrompt, /greet people by name/);
  assert.match(draftPrompt, /# Kernel rule: a contract promises only its own behavior/, 'the drafter gets the contract rule');
  assert.ok(events(s, 'agent_result').some((e) => e.role === 'drafter' && e.cost_usd === 0.1), 'drafting session recorded with its cost');
  assert.ok(events(s, 'request').some((e) => e.outcome === 'queued' && e.title === 'Greeter'));
  assert.ok(!onMain(s.root, 'backlog/901-greeter.md'), 'nothing is committed before the factory takes it');

  // Requests are taken even with the self-written backlog off (they're yours); weak checks still get strengthened.
  const r = s.run(['--until-idle'], { FAKE_EXAM: 'weak,good' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(requestFiles(s), [], 'request taken off the queue');
  const item = execFileSync('git', ['show', 'main:backlog/901-greeter.md'], { cwd: s.root, encoding: 'utf8' });
  assert.match(item, /^source: human$/m);
  assert.match(item, /^priority: 10$/m);
  assert.match(item, /^checks: examiner$/m);
  assert.match(execFileSync('git', ['log', '--format=%s', 'main'], { cwd: s.root, encoding: 'utf8' }), /Backlog 901: Greeter \(requested by you\)/);
  assert.ok(fs.existsSync(path.join(s.root, 'holdout/901-greeter.test.ts')));
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => [j.item_id, j.status]), [['901', 'merged'], ['900', 'merged']], 'your request is built before the waiting item');
  const cals = events(s, 'calibration').filter((c) => c.item === '901');
  assert.equal(cals.length, 2, 'examiner-written checks are held to the planted-bug bar');
  assert.ok(events(s, 'request').some((e) => e.outcome === 'examining' && e.id === '901'));
  assert.equal(s.db().getState('proposal_streak') ?? null, null, "your items don't count toward the proposal halt");
});

test('npm run add: refusals, and requests the factory drops', () => {
  const s = sandbox('good', { noItems: true });
  // The drafter says the factory can't build it: nothing queued.
  const skip = addCli(s, ['change', 'the', 'kernel', '--yes'], { FAKE_PROPOSE: 'skip' });
  assert.equal(skip.code, 1, skip.out);
  assert.match(skip.out, /can't build this/);
  // A draft that isn't a usable item.
  const bad = addCli(s, ['something', '--yes'], { FAKE_PROPOSE: 'invalid' });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /contract too short/);
  // No terminal to show the draft in, and no --yes.
  const tty = addCli(s, ['something']);
  assert.equal(tty.code, 1);
  assert.match(tty.out, /not a terminal/);
  assert.equal(addCli(s, []).code, 1);
  assert.equal(addCli(s, ['--yes']).code, 1, 'no request text');
  assert.deepEqual(requestFiles(s), []);

  // Queued files the factory can't use go to rejected/, with the reason.
  const dir = path.join(s.root, '.factory/requests');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '1000-1.json'), '{ not json');
  fs.writeFileSync(path.join(dir, '1001-1.json'), JSON.stringify({ request: 'r', title: 'Short', goal: 'A goal that is long enough to pass.', contract: 'too short', rationale: 'r', queuedAt: 1 }));
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(requestFiles(s), []);
  assert.deepEqual(requestFiles(s, 'rejected').sort(), ['1000-1.json', '1001-1.json']);
  const why = JSON.parse(fs.readFileSync(path.join(dir, 'rejected/1001-1.json'), 'utf8'));
  assert.match(why.rejected, /contract too short/);
  assert.equal(events(s, 'request').filter((e) => e.outcome === 'rejected').length, 2);
});

test('npm run add: a usage limit or an error keeps the request; no valid checks drop it; ids are never reused', () => {
  const s = sandbox('good', { noItems: true });
  assert.equal(addCli(s, ['greet', 'people', '--yes']).code, 0);
  // A usage limit: the factory pauses and the request stays queued.
  const lim = s.run(['--until-idle'], { FAKE_EXAM: 'limit' });
  assert.equal(lim.code, 0, lim.out);
  assert.equal(requestFiles(s).length, 1, 'still queued after a usage limit');
  assert.deepEqual(requestFiles(s, 'rejected'), []);

  // A session that fails: the request stays queued (an outage isn't the request's fault).
  const db = new FactoryDb(path.join(s.root, '.factory/factory.db'));
  db.setState('paused_until', 0);
  db.close();
  const err = s.run(['--once'], { FAKE_EXAM: 'error' });
  assert.match(err.out, /stays queued after an error; to cancel it, delete \.factory\/requests\//);
  assert.equal(requestFiles(s).length, 1, 'still queued after an error');
  assert.ok(events(s, 'request').some((e) => e.outcome === 'error'));
  assert.ok(!events(s, 'request').some((e) => e.outcome === 'rejected'), 'an error is not reported as dropped');

  // The examiner can't write checks that fail on main: dropped with that reason.
  const r = s.run(['--until-idle'], { FAKE_EXAM: 'green' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(requestFiles(s), []);
  const [rej] = requestFiles(s, 'rejected');
  assert.match(JSON.parse(fs.readFileSync(path.join(s.root, '.factory/requests/rejected', rej), 'utf8')).rejected, /examiner could not produce valid checks/);
  assert.ok(events(s, 'exam').every((e) => e.request === true), 'exam events of requests are marked');
  assert.deepEqual([...new Set(events(s, 'request').filter((e) => e.id).map((e) => e.id))], ['001'], 'retries of one request keep its id');
  assert.ok(!onMain(s.root, 'backlog/001-greeter.md'));

  // The next item doesn't reuse 001, the id the dropped request had.
  assert.equal(addCli(s, ['greet', 'people', 'again', '--yes']).code, 0);
  const ok = s.run(['--until-idle'], { FAKE_EXAM: 'good' });
  assert.equal(ok.code, 0, ok.out);
  assert.ok(onMain(s.root, 'backlog/002-greeter.md'), `a fresh id: ${execFileSync('git', ['ls-tree', '--name-only', 'main', 'backlog/'], { cwd: s.root, encoding: 'utf8' })}`);
});

test('self-backlog: proposal, hidden checks, build, calibration, merge', () => {
  const s = sandbox('good,greet');
  const r = s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'good' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /daily cap/);
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => [j.item_id, j.status]), [['900', 'merged'], ['901', 'merged']]);
  assert.ok(onMain(s.root, 'backlog/901-greeter.md'), 'proposed item committed to main');
  assert.match(execFileSync('git', ['show', 'main:backlog/901-greeter.md'], { cwd: s.root, encoding: 'utf8' }), /source: factory/);
  assert.ok(fs.existsSync(path.join(s.root, 'holdout/901-greeter.test.ts')), 'hidden checks saved');
  assert.ok(!onMain(s.root, 'holdout/901-greeter.test.ts'), 'hidden checks not in git');
  assert.ok(onMain(s.root, 'src/greet.ts'));
  const cal = events(s, 'calibration').find((c) => c.item === '901');
  assert.ok(cal && cal.score >= 0.7, `calibration score ${cal?.score}`);
  const buildPrompt = fs.readFileSync(path.join(s.state, 'build-prompt-2.txt'), 'utf8');
  assert.match(buildPrompt, /Greeter/);
  assert.ok(!buildPrompt.includes('# Kernel rule:'), 'builders get no kernel scope rule');
  assert.match(fs.readFileSync(path.join(s.state, 'exam-prompt-1.txt'), 'utf8'), /# Kernel rule: each item's checks test only that item/, 'built-in examiner prompt gets the rule too');
  assert.match(fs.readFileSync(path.join(s.state, 'propose-prompt-1.txt'), 'utf8'), /# Kernel rule: a contract promises only its own behavior/);
  assert.ok(!buildPrompt.includes('one-letter name'), 'builder never sees the hidden checks');
  const examArgs: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-3.json'), 'utf8'));
  const examSettings = JSON.parse(examArgs[examArgs.indexOf('--settings') + 1]);
  assert.ok(!examSettings.permissions.deny.some((d: string) => d.startsWith('Read(')), 'examiner may read holdout/');
  const buildArgs: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-4.json'), 'utf8'));
  const buildSettings = JSON.parse(buildArgs[buildArgs.indexOf('--settings') + 1]);
  assert.ok(buildSettings.permissions.deny.some((d: string) => d.startsWith('Read(') && d.includes('holdout')), 'builder may not');
});

test('self-backlog: weak checks get one strengthening round, then merge', () => {
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'weak,good' });
  const [job] = s.db().jobs();
  assert.equal(job.status, 'merged', job.failure ?? '');
  const cals = events(s, 'calibration');
  assert.equal(cals.length, 2);
  assert.ok(cals[0].score < 0.7 && cals[1].score >= 0.7, `scores ${cals.map((c) => c.score)}`);
  const strengthenPrompt = fs.readFileSync(path.join(s.state, 'exam-prompt-2.txt'), 'utf8');
  assert.match(strengthenPrompt, /did NOT catch/);
  assert.match(strengthenPrompt, /src\/greet\.ts:\d+/);
  assert.match(strengthenPrompt, /# Kernel rule: each item's checks test only that item/, 'strengtheners get the rule');
  assert.match(fs.readFileSync(path.join(s.root, 'holdout/001-greeter.test.ts'), 'utf8'), /one-letter name/, 'stronger checks kept');
});

test('self-backlog: strengthening never puts a test onto the passed-on-main list', () => {
  // The weak checks have one test that passes on main ("no name fails": the program is missing).
  // The strengthened ones bring two new tests that pass on main; neither may join the list.
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'weak,mixed' });
  const [job] = s.db().jobs();
  assert.equal(job.status, 'merged', job.failure ?? '');
  assert.equal(events(s, 'calibration').length, 2, 'it was strengthened');
  assert.ok(!fs.existsSync(path.join(s.root, 'holdout/001-greeter.passed-on-main.json')), 'the list only shrinks: nothing is on it');
});

test('self-backlog: strengthened checks that can only be re-scored on bugs already sampled are parked, not merged', () => {
  // greet.ts has 9 places for a bug. Plant 6 the first time (a sample, not all of them): after
  // strengthening only 3 unplanted ones remain (< 5), so the re-score would reuse seen bugs.
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'weak,good', FACTORY_MUTANTS: '6' });
  const [job] = s.db().jobs();
  assert.equal(job.status, 'aborted', job.failure ?? '');
  assert.match(job.failure ?? '', /^parked: the change was too small to measure the strengthened checks on new planted bugs/);
  const cals = events(s, 'calibration');
  assert.equal(cals.at(-1).fresh, false);
});

test('self-backlog: checks that stay weak park the item and count toward a halt', () => {
  const s = sandbox('greet', { noItems: true });
  const r = s.run(['--until-idle'], { ...SELF, FACTORY_MAX_PROPOSALS_PER_DAY: '5', FACTORY_PROPOSAL_HALT_STREAK: '1', FAKE_PROPOSE: 'good', FAKE_EXAM: 'weak' });
  const db = s.db();
  const [job] = db.jobs();
  assert.equal(job.status, 'aborted');
  assert.match(job.failure ?? '', /parked: hidden checks catch only/);
  assert.ok(db.getState('parked:001'));
  assert.equal(db.getState('proposal_streak'), '1');
  assert.match(r.out, /halted/);
  assert.ok(!onMain(s.root, 'src/greet.ts'), 'unverified work not merged');
  assert.ok(branches(s.root).includes(`unverified/job-${job.id}`), 'kept for inspection');
  // Resetting lets it propose again.
  const again = s.run(['--once', '--reset-proposals'], { ...SELF, FACTORY_MAX_PROPOSALS_PER_DAY: '5', FAKE_PROPOSE: 'skip' });
  assert.match(again.out, /nothing worth doing/);
});

test('self-backlog: checks that already pass on main are rejected', () => {
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'green' });
  assert.equal(s.db().jobs().length, 0, 'nothing built');
  const exams = events(s, 'exam');
  assert.equal(exams.length, 2, 'two examiner rounds');
  assert.ok(exams.every((e) => !e.ok && /PASS on current main/.test(e.reason)));
  assert.ok(events(s, 'proposal').some((p) => p.outcome === 'rejected'));
  assert.ok(!fs.existsSync(path.join(s.root, 'backlog/001-greeter.md')));
  assert.deepEqual(fs.readdirSync(path.join(s.root, 'holdout')), []);
});

test('self-backlog: invalid proposals are rejected; skip pauses proposing', () => {
  const s = sandbox('greet', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'invalid' });
  const p = events(s, 'proposal')[0];
  assert.equal(p.outcome, 'invalid');
  assert.ok(p.errors.some((e: string) => /contract too short/.test(e)));
  const t = sandbox('greet', { noItems: true });
  t.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'skip' });
  assert.ok(Number(t.db().getState('propose_after')) > Date.now() + 5 * 3600_000);
});

test('regression gate: breaking a finished item is rejected, naming only the item that broke', () => {
  const s = sandbox('good,breakhello');
  // Another finished item (merged on main by "another machine") whose checks keep passing.
  fs.writeFileSync(path.join(s.root, 'backlog/899-ok.md'), ITEM.replace('id: 900', 'id: 899').replace('title: Hello', 'title: Fine'));
  fs.writeFileSync(path.join(s.root, 'holdout/899-ok.test.ts'), "import { test } from 'node:test';\ntest('fine', () => {});\n");
  execFileSync('git', ['add', '-A'], { cwd: s.root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'Fine (backlog 899)\n\nFactory-Job: 1'], { cwd: s.root });
  // Second item whose build overwrites src/hello.ts with wrong output.
  fs.writeFileSync(path.join(s.root, 'backlog/901-other.md'), ITEM.replace('id: 900', 'id: 901').replace('title: Hello', 'title: Other'));
  fs.writeFileSync(path.join(s.root, 'holdout/901-other.test.ts'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  execFileSync('git', ['add', '-A'], { cwd: s.root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'item 901'], { cwd: s.root });
  s.run(['--until-idle'], { FACTORY_MAX_ATTEMPTS: '1' });
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => [j.item_id, j.status]), [['900', 'merged'], ['901', 'failed']]);
  assert.match(jobs[1].failure ?? '', /gate "regression" failed:\nthis change breaks finished items \(900\):\n## 900\n/);
  assert.ok(!/899/.test(jobs[1].failure ?? ''), 'items whose checks still pass are not named');
});

test('red check: tests that pass on main are recorded, minus the ones that catch bugs planted in the new code', () => {
  const s = sandbox('greet,good', { noItems: true });
  s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'mixed' });
  const side = JSON.parse(fs.readFileSync(path.join(s.root, 'holdout/001-greeter.passed-on-main.json'), 'utf8'));
  // Both passed on main; the second one caught a planted bug in src/greet.ts, so it tests the item.
  assert.deepEqual(side.tests, ['ALREADY-TRUE node is a function']);
  const cal = events(s, 'calibration').find((c) => c.item === '001');
  assert.ok(cal && cal.total > 0);
  assert.equal(s.db().jobs()[0].status, 'merged', s.db().jobs()[0].failure ?? '');
});

// A minimal engine: marks its prompts so tests can tell them from the built-in ones.
const MARK_ENGINE = `let s = '';
process.stdin.on('data', (d) => (s += d));
process.stdin.on('end', () => {
  const r = JSON.parse(s);
  const id = r.item?.id ?? '';
  const out = r.outPath ?? '';
  process.stdout.write(JSON.stringify({ prompt: 'ENGINE-MARK ' + r.op + ' ' + id + ' ' + out + ' ' + 'x'.repeat(300) }));
});
`;
const engineEvents = (db: FactoryDb) => db.recentEvents(500, undefined, 'engine').map((e) => JSON.parse(e.data));

test('engine: src/engine writes the builder prompt, run jailed from main', () => {
  const s = sandbox('good', { engine: MARK_ENGINE });
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  const db = s.db();
  assert.equal(db.jobs()[0].status, 'merged');
  assert.match(fs.readFileSync(path.join(s.state, 'prompt-1.txt'), 'utf8'), /^ENGINE-MARK builder 900/);
  const [e] = engineEvents(db);
  assert.equal(e.source, 'engine');
  assert.equal(e.op, 'builder');
  assert.ok(db.getState('engine_good'), 'a merge marks the engine good');
});

test("kernel rules: examiner and proposer prompts end with the kernel's scope rules, whoever wrote them", () => {
  // From the engine: the kernel adds its rule after the engine's prompt.
  const s = sandbox('good', { noItems: true, engine: MARK_ENGINE });
  s.run(['--once'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'good' });
  const proposer = fs.readFileSync(path.join(s.state, 'propose-prompt-1.txt'), 'utf8');
  const examiner = fs.readFileSync(path.join(s.state, 'exam-prompt-1.txt'), 'utf8');
  assert.match(proposer, /^ENGINE-MARK proposer/);
  assert.match(proposer, /\n\n# Kernel rule: a contract promises only its own behavior\n/);
  assert.match(examiner, /^ENGINE-MARK examiner/);
  assert.match(examiner, /\n\n# Kernel rule: each item's checks test only that item\n/);
  assert.ok(examiner.trimEnd().endsWith("Don't write an assertion that no clause of this contract justifies."), 'the rule comes last');
  assert.match(examiner, /shape them like the requests the kernel really sends \(`sampleRequests` in `kernel\/engine\.ts`\)/, 'requests to the engine look like the kernel\'s');
  assert.match(examiner, /leave absent values out instead of sending `null`/);
  assert.match(examiner, /a builder's item: id, title, body, source; a proposer's items: id, title, status, source, and note only when there is one/);
  assert.ok(!proposer.includes('checks test only that item'), 'each op gets its own rule');
});

test('engine: a crashing engine falls back to the built-in prompt', () => {
  const s = sandbox('good', { engine: "throw new Error('boom');\n" });
  s.run(['--until-idle']);
  const db = s.db();
  assert.equal(db.jobs()[0].status, 'merged');
  assert.match(fs.readFileSync(path.join(s.state, 'prompt-1.txt'), 'utf8'), /You are the builder/);
  const [e] = engineEvents(db);
  assert.equal(e.source, 'fallback');
  assert.match(e.error, /boom/);
});

test('engine: an engine that reads secrets or writes outside its scratch dir is blocked', () => {
  const probe = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'probe-')));
  const evil = `import fs from 'node:fs';
let msg = '';
try { fs.readdirSync(process.env.HOME + '/.ssh'); msg += 'read-ssh '; } catch {}
try { fs.writeFileSync(${JSON.stringify(path.join(probe, 'x'))}, 'x'); msg += 'wrote '; } catch {}
process.stdout.write(JSON.stringify({ prompt: 'ENGINE-MARK 900 ' + msg + 'y'.repeat(300) }));
`;
  const s = sandbox('good', { engine: evil });
  s.run(['--until-idle']);
  const p = fs.readFileSync(path.join(s.state, 'prompt-1.txt'), 'utf8');
  assert.match(p, /^ENGINE-MARK 900 y/, 'neither the read nor the write succeeded');
  assert.ok(!fs.existsSync(path.join(probe, 'x')));
});

test('engine gate: a job that breaks src/engine is rejected', () => {
  const s = sandbox('breakengine', { engine: MARK_ENGINE });
  s.run(['--once']);
  const [job] = s.db().jobs();
  assert.equal(job.status, 'failed');
  assert.match(job.failure ?? '', /gate "engine" failed[\s\S]*exited 3/);
});

test('engine rollback: three new failures across items with a new engine pin the built-in prompts and do not count', () => {
  // Three items, each failing once (one attempt each): three new ways of failing with the new engine.
  const s = sandbox('badwork,badwork,badwork,good', { engine: MARK_ENGINE });
  for (const [id, title] of [['901', 'Hello again'], ['902', 'Hello a third time']]) {
    fs.writeFileSync(path.join(s.root, `backlog/${id}-h.md`), ITEM.replace('id: 900', `id: ${id}`).replace('title: Hello', `title: ${title}`));
    fs.writeFileSync(path.join(s.root, `holdout/${id}-h.test.ts`), HIDDEN);
  }
  execFileSync('git', ['add', '-A'], { cwd: s.root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'items 901 902'], { cwd: s.root });
  const r = s.run(['--until-idle'], { FACTORY_MAX_ATTEMPTS: '1' });
  assert.equal(r.code, 0, r.out);
  const db = s.db();
  const jobs = db.jobs();
  assert.deepEqual(jobs.slice(0, 4).map((j) => `${j.item_id}:${j.status}`), ['900:aborted', '901:aborted', '902:aborted', '900:merged']);
  assert.match(jobs[0].failure ?? '', /engine rolled back/);
  assert.equal(db.getState('engine_pinned'), 'fallback');
  assert.match(fs.readFileSync(path.join(s.state, 'prompt-4.txt'), 'utf8'), /You are the builder/);
  assert.equal(db.recentEvents(50, undefined, 'engine_rollback').length, 1);
});

// ── Other projects ──────────────────────────────────────────────────────────

/** A separate git repo registered as project "side", with optional items. */
function sideProject(s: Sandbox, opts: { items?: boolean; protect?: string[] } = {}) {
  const root = path.join(s.base, 'side');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), '# side\nA side project.\n');
  fs.writeFileSync(path.join(root, 'lib/util.js'), 'export const one = 1;\n');
  fs.mkdirSync(path.join(root, 'db/migrations'), { recursive: true });
  fs.writeFileSync(path.join(root, 'db/migrations/001_init.sql'), 'create table a(id int);\n');
  const g = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  const dir = path.join(s.base, 'projects', 'side');
  fs.mkdirSync(path.join(dir, 'backlog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'holdout'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({
    name: 'side', root, main: 'main', setup: 'echo installed > .setup-ran', test: 'node --test', network: true,
    protected: opts.protect ?? [], append_only: ['db/migrations/'], about: 'A side project for kernel tests.', stack: 'Node, JavaScript',
  }));
  fs.writeFileSync(path.join(dir, 'charter.md'), '# side\nBuild small useful commands.\n');
  if (opts.items) {
    fs.writeFileSync(path.join(dir, 'backlog/001-hello.md'), ITEM.replace('id: 900', 'id: 001'));
    fs.writeFileSync(path.join(dir, 'holdout/001-hello.test.ts'), HIDDEN);
  }
  return { root, dir };
}

test('projects: an outside repo gets built, checked and its main fast-forwarded', () => {
  const s = sandbox('good', { noItems: true });
  const side = sideProject(s, { items: true });
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  const db = s.db();
  const jobs = db.jobs();
  assert.deepEqual(jobs.map((j) => [j.item_id, j.status]), [['side:001', 'merged']], jobs[0]?.failure ?? '');
  assert.ok(onMain(side.root, 'src/hello.ts'), 'merged into the side repo');
  assert.ok(!onMain(s.root, 'src/hello.ts'), 'nothing merged into the factory');
  assert.ok(!onMain(side.root, '.setup-ran'), 'setup output not committed');
  assert.deepEqual(branches(side.root), ['main'], 'job branch removed');
  const gates = db.recentEvents(500).filter((e) => e.kind === 'gate').map((e) => JSON.parse(e.data).gate);
  assert.deepEqual(gates.reverse(), ['scope', 'setup', 'tests', 'holdout', 'regression']);
  // The builder was told about the project, and its session can reach package registries only.
  const prompt = fs.readFileSync(path.join(s.state, 'build-prompt-1.txt'), 'utf8');
  assert.match(prompt, /working on the project "side"/);
  assert.match(prompt, /echo installed/);
  const args: string[] = JSON.parse(fs.readFileSync(path.join(s.state, 'args-1.json'), 'utf8'));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.ok(settings.sandbox.network.allowedDomains.includes('registry.npmjs.org'));
  assert.ok(settings.permissions.deny.some((d: string) => d.startsWith('Read(') && d.includes('projects')), 'project holdouts unreadable');
  assert.ok(settings.permissions.deny.includes(`Edit(/${side.root}/**)`), 'main checkout not editable');
  db.close();
});

test('projects: protected paths of an outside repo are enforced', () => {
  const s = sandbox('ci', { noItems: true });
  const side = sideProject(s, { items: true });
  s.run(['--once']);
  const [job] = s.db().jobs();
  assert.equal(job.status, 'failed');
  assert.match(job.failure ?? '', /scope.*\.github\/workflows\/ci\.yml/s);
  assert.ok(!onMain(side.root, 'src/hello.ts'));
  assert.ok(branches(side.root).includes('factory/failed/job-1'), 'failed work kept under factory/');
});

test('projects: jailed code cannot read hidden checks', () => {
  const s = sandbox('peek', { noItems: true });
  const side = sideProject(s, { items: true });
  s.run(['--once'], { FAKE_PEEK: path.join(side.dir, 'holdout') });
  const [job] = s.db().jobs();
  assert.equal(job.status, 'failed');
  assert.match(job.failure ?? '', /gate "tests" failed/);
  assert.ok(!(job.failure ?? '').includes('SECRET-CHECK-NAME'), 'hidden check source did not leak');
});

test('projects: proposals take turns between the factory and other projects', () => {
  const s = sandbox('greet', { noItems: true });
  const side = sideProject(s);
  // Cap off: this test is about turn-taking alone.
  const r = s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'good', FACTORY_SELF_SHARE: '1.01' });
  assert.equal(r.code, 0, r.out);
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => [j.item_id, j.status]), [['001', 'merged'], ['side:001', 'merged']], r.out);
  assert.ok(onMain(s.root, 'backlog/001-greeter.md'), "factory's item committed to its backlog");
  assert.ok(fs.existsSync(path.join(side.dir, 'backlog/001-greeter.md')), "side's item kept outside its repo");
  assert.ok(fs.existsSync(path.join(side.dir, 'holdout/001-greeter.test.ts')));
  assert.ok(onMain(side.root, 'src/greet.ts'));
  assert.ok(!onMain(side.root, 'backlog/001-greeter.md'), 'nothing but work merged into the side repo');
  const proposals = events(s, 'proposal').filter((e) => e.outcome === 'proposed');
  assert.deepEqual(proposals.map((e) => e.project ?? 'factory'), ['factory', 'side']);
  const cal = events(s, 'calibration').find((c) => c.item === 'side:001');
  assert.ok(cal && cal.total > 0 && cal.score >= 0.7, `side calibration ${JSON.stringify(cal)}`);
  const proposerPrompt = fs.readFileSync(path.join(s.state, 'propose-prompt-2.txt'), 'utf8');
  assert.match(proposerPrompt, /planner for "side"/);
  assert.match(proposerPrompt, /Build small useful commands/);
  assert.match(proposerPrompt, /# Kernel rule: a contract promises only its own behavior/, "another project's proposer gets the rule");
});

test('projects: a paused project gets no work', () => {
  const s = sandbox('good', { noItems: true });
  const side = sideProject(s, { items: true });
  const f = path.join(side.dir, 'project.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), paused: true }));
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.equal(s.db().jobs().length, 0);
});

test('projects: status shows other projects and their items', () => {
  const s = sandbox('good', { noItems: true });
  sideProject(s, { items: true });
  s.run(['--until-idle']);
  const out = execFileSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/status.ts')], {
    encoding: 'utf8',
    env: { ...process.env, FACTORY_PROJECTS_DIR: path.join(s.base, 'projects') },
  }).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(out, /project side .*→ main · 1 done/);
  assert.match(out, /✓ 001 {2}Hello {2}done/);
  assert.match(out, /gate setup pass/);
});

// ── Scorecard and the self-work cap ─────────────────────────────────────────

/** Records 10 dollars of the factory's own session cost, as if it had worked all week. */
function seedSelfUsage(s: Sandbox): void {
  const db = new FactoryDb(path.join(s.root, '.factory/factory.db'));
  db.event('agent_result', { role: 'proposer', outcome: 'done', cost_usd: 10 });
  db.close();
}

test('self-work cap: over its share, the factory waits while another project has work', () => {
  const s = sandbox('good');
  sideProject(s, { items: true });
  seedSelfUsage(s);
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.db().jobs().map((j) => [j.item_id, j.status]), [['side:001', 'merged'], ['900', 'merged']], 'side first; then the factory, since side had nothing left');
  assert.match(r.out, /factory's own work waits/);
  const ev = events(s, 'self_share');
  assert.equal(ev[0].held, true);
});

test('self-work cap: under its share, projects simply take turns', () => {
  const s = sandbox('good');
  sideProject(s, { items: true });
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.db().jobs().map((j) => j.item_id), ['900', 'side:001']);
});

test('scorecard: computed from the database', () => {
  const s = sandbox('good', { noItems: true });
  sideProject(s, { items: true });
  s.run(['--until-idle']);
  const out = execFileSync(process.execPath, ['--no-warnings', path.join(s.root, 'kernel/scorecard.ts'), '--json'], {
    encoding: 'utf8',
    env: { ...process.env, FACTORY_PROJECTS_DIR: path.join(s.base, 'projects') },
  });
  const card = JSON.parse(out);
  const by = Object.fromEntries(card.criteria.map((c: { id: string }) => [c.id, c]));
  assert.equal(card.v1, false);
  assert.match(by.projects.detail, /side 1 merged/);
  assert.equal(by.projects.pass, false);
  assert.equal(by.safety.pass, true);
  assert.equal(by.first_try.value, '1 of 1 (100%)');
  assert.equal(card.selfShare.share, 0, 'all usage went to side');
});

for (const [scenario, ok] of [['addmig', true], ['editmig', false]] as const) {
  test(`projects: add-only paths accept new files and reject edits (${scenario})`, () => {
    const s = sandbox(scenario, { noItems: true });
    const side = sideProject(s, { items: true });
    s.run(['--once']);
    const [job] = s.db().jobs();
    if (ok) {
      assert.equal(job.status, 'merged', job.failure ?? '');
      assert.ok(onMain(side.root, 'db/migrations/002_add.sql'));
    } else {
      assert.equal(job.status, 'failed');
      assert.match(job.failure ?? '', /scope.*db\/migrations\/001_init\.sql/s);
    }
  });
}

test('projects: an examiner that runs out of time gets another round, not a factory error', () => {
  const s = sandbox('greet', { noItems: true });
  const side = sideProject(s);
  const r = s.run(['--until-idle'], { ...SELF, FAKE_PROPOSE: 'good', FAKE_EXAM: 'slow,good', FACTORY_PROJECT_EXAMINER_TIMEOUT_MIN: '0.05', FACTORY_SELF_SHARE: '0' });
  assert.equal(r.code, 0, r.out);
  assert.ok(!fs.existsSync(path.join(s.root, '.factory/STOP')), 'no hard stop');
  const exams = events(s, 'exam').filter((e) => e.project === 'side');
  assert.match(exams[0].reason, /ran out of time/);
  assert.equal(exams[1].ok, true);
  assert.ok(fs.existsSync(path.join(side.dir, 'backlog/001-greeter.md')));
  const retry = fs.readFileSync(path.join(s.state, 'exam-prompt-2.txt'), 'utf8');
  assert.match(retry, /ran out of time/);
  assert.match(retry, /dependencies installed/);
  assert.match(retry, /# Kernel rule: each item's checks test only that item/, "another project's examiner gets the rule");
});

// ── Several machines: sync through origin ───────────────────────────────────

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** A bare "GitHub" for the sandbox repo, with main pushed. */
function withOrigin(s: Sandbox, repo = s.root, name = 'origin.git'): string {
  const bare = path.join(s.base, name);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  return bare;
}

test('sync: merges are pushed to origin; the private repo commits and pushes its changes', () => {
  const s = sandbox('good');
  const bare = withOrigin(s);
  const priv = path.join(s.base, 'private');
  fs.mkdirSync(priv);
  execFileSync('git', ['init', '-q', '-b', 'main', priv]);
  fs.cpSync(path.join(s.root, 'holdout'), path.join(priv, 'holdout'), { recursive: true });
  git(priv, 'add', '-A');
  git(priv, 'commit', '-q', '-m', 'init');
  const privBare = withOrigin(s, priv, 'private.git');
  fs.writeFileSync(path.join(priv, 'note.md'), 'edited by hand\n');
  const r = s.run(['--until-idle'], { FACTORY_PRIVATE_DIR: priv, FACTORY_PROJECTS_DIR: path.join(priv, 'projects') });
  assert.equal(r.code, 0, r.out);
  assert.equal(s.db().jobs()[0]?.status, 'merged', r.out);
  assert.equal(git(bare, 'rev-parse', 'main'), git(s.root, 'rev-parse', 'main'), 'origin has the merge');
  assert.ok(git(privBare, 'ls-tree', '--name-only', 'main').split('\n').includes('note.md'), 'private change pushed');
});

test('sync: work pushed from another machine is pulled before the next round', () => {
  const s = sandbox('good', { noItems: true });
  const bare = withOrigin(s);
  const other = path.join(s.base, 'laptop2');
  execFileSync('git', ['clone', '-q', bare, other]);
  fs.writeFileSync(path.join(other, 'from-laptop2.md'), 'hi\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'from laptop 2');
  git(other, 'push', '-q', 'origin', 'main');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.ok(onMain(s.root, 'from-laptop2.md'), 'pulled');
  assert.ok(fs.existsSync(path.join(s.root, 'from-laptop2.md')), 'checkout updated');
});

test('sync: diverged history pauses the factory instead of guessing', () => {
  const s = sandbox('good');
  const bare = withOrigin(s);
  const other = path.join(s.base, 'laptop2');
  execFileSync('git', ['clone', '-q', bare, other]);
  fs.writeFileSync(path.join(other, 'a.md'), 'a\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'laptop 2');
  git(other, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(s.root, 'b.md'), 'b\n');
  git(s.root, 'add', '-A');
  git(s.root, 'commit', '-q', '-m', 'laptop 1');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.equal(s.db().jobs().length, 0, 'no work on diverged history');
  assert.match(s.db().getState('paused_reason') ?? '', /factory repo: .*both moved/);
});

test('projects: a project path can be ~/... and overridden per machine', () => {
  const s = sandbox('good', { noItems: true });
  const side = sideProject(s, { items: true });
  const f = path.join(side.dir, 'project.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), root: '~/nowhere/side' }));
  const roots = path.join(s.base, 'roots.json');
  fs.writeFileSync(roots, JSON.stringify({ side: side.root }));
  const r = s.run(['--until-idle'], { FACTORY_ROOTS_FILE: roots });
  assert.equal(r.code, 0, r.out);
  assert.equal(s.db().jobs()[0]?.status, 'merged', r.out);
});

// ── Machine roles ───────────────────────────────────────────────────────────

/** A private repo for the sandbox, with a bare origin. */
function withPrivate(s: Sandbox): { priv: string; bare: string; env: Record<string, string> } {
  const priv = path.join(s.base, 'private');
  fs.mkdirSync(priv);
  execFileSync('git', ['init', '-q', '-b', 'main', priv]);
  fs.cpSync(path.join(s.root, 'holdout'), path.join(priv, 'holdout'), { recursive: true });
  git(priv, 'add', '-A');
  git(priv, 'commit', '-q', '--allow-empty', '-m', 'init');
  const bare = withOrigin(s, priv, 'private.git');
  return { priv, bare, env: { FACTORY_PRIVATE_DIR: priv, FACTORY_PROJECTS_DIR: path.join(priv, 'projects') } };
}

test('machine roles: a machine runs only its projects, not the factory itself', () => {
  const s = sandbox('good', {});
  const side = sideProject(s, { items: true });
  const role = path.join(s.base, 'machine.json');
  fs.writeFileSync(role, JSON.stringify({ name: 'air', self: false, projects: ['side'] }));
  const r = s.run(['--until-idle'], { FACTORY_MACHINE_FILE: role });
  assert.equal(r.code, 0, r.out);
  const jobs = s.db().jobs();
  assert.deepEqual(jobs.map((j) => j.item_id), ['side:001'], r.out);
  assert.match(r.out, /on air: side/);
  void side;
});

test('machine roles: a factory refuses work another machine has claimed, and releases its claim on stop', () => {
  const s = sandbox('good');
  const { priv, bare, env } = withPrivate(s);
  // Another machine claimed the factory itself, and pushed that claim.
  const other = path.join(s.base, 'laptop2-private');
  execFileSync('git', ['clone', '-q', bare, other]);
  fs.mkdirSync(path.join(other, 'machines'));
  fs.writeFileSync(path.join(other, 'machines/studio.json'), JSON.stringify({ machine: 'studio', host: 'studio', self: true, projects: [], pid: 1, since: '2026-12-18T00:00:00Z' }));
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'claim');
  git(other, 'push', '-q', 'origin', 'main');
  const role = path.join(s.base, 'machine.json');
  fs.writeFileSync(role, JSON.stringify({ name: 'air', self: true, projects: [] }));
  const refused = s.run(['--until-idle'], { ...env, FACTORY_MACHINE_FILE: role });
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /machine studio .* already runs: factory/);
  assert.equal(s.db().jobs().length, 0);
  assert.ok(!fs.existsSync(path.join(priv, 'machines/air.json')), 'no claim written when refused');

  const took = s.run(['--until-idle', '--take-over'], { ...env, FACTORY_MACHINE_FILE: role });
  assert.equal(took.code, 0, took.out);
  assert.equal(s.db().jobs()[0]?.status, 'merged', took.out);
  const files = git(bare, 'ls-tree', '-r', '--name-only', 'main').split('\n');
  assert.ok(!files.includes('machines/studio.json') && !files.includes('machines/air.json'), `claims released and pushed: ${files}`);
});

test('machine roles: two machines writing the private repo are rebased, not paused', () => {
  const s = sandbox('good', { noItems: true });
  const { priv, bare, env } = withPrivate(s);
  const other = path.join(s.base, 'laptop2-private');
  execFileSync('git', ['clone', '-q', bare, other]);
  fs.writeFileSync(path.join(other, 'from-laptop2.md'), 'x\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'laptop 2');
  git(other, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(priv, 'from-here.md'), 'y\n'); // committed by the factory's sync
  const r = s.run(['--until-idle'], env);
  assert.equal(r.code, 0, r.out);
  assert.equal(s.db().getState('paused_reason') ?? '', '', r.out);
  const files = git(bare, 'ls-tree', '--name-only', 'main').split('\n');
  assert.ok(files.includes('from-laptop2.md') && files.includes('from-here.md'), files.join(','));
});

test('projects: wind-down finishes the backlog, proposes nothing new, then pauses the project', () => {
  const s = sandbox('good,good', { noItems: true });
  const side = sideProject(s, { items: true });
  const f = path.join(side.dir, 'project.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), wind_down: true }));
  const r = s.run(['--until-idle'], { FACTORY_SELF_BACKLOG: '0' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.db().jobs().map((j) => `${j.item_id}:${j.status}`), ['side:001:merged']);
  const after = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(after.paused, true);
  assert.equal(after.wind_down, undefined);
  assert.match(r.out, /wound down/);
});

// ── npm run factory <url>: work only on that repo ───────────────────────────

test('target: one repository, however its URL is spelled', async () => {
  const { repoKey } = await import('../target.ts');
  const k = repoKey('https://github.com/K80L/factory');
  for (const u of ['git@github.com:K80L/factory.git', 'git@github.com:/K80L/factory', 'https://github.com/k80l/factory.git/', 'ssh://git@github.com/K80L/factory']) assert.equal(repoKey(u), k, u);
  assert.notEqual(repoKey('https://github.com/K80L/cookbook'), k);
  assert.equal(repoKey('not a url'), undefined);
});

test('target: the factory\'s own URL works on the factory only', () => {
  const s = sandbox('good');
  sideProject(s, { items: true });
  const bare = withOrigin(s);
  const r = s.run([bare, '--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /working only on the factory itself/);
  const db = s.db();
  assert.deepEqual(db.jobs().map((j) => [j.item_id, j.status]), [['900', 'merged']]);
  db.close();
});

test('target: a registered project\'s URL works on that project only', () => {
  const s = sandbox('good');
  const side = sideProject(s, { items: true });
  const bare = withOrigin(s, side.root, 'side.git');
  const r = s.run([`file://${bare}`, '--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /working only on side/);
  assert.match(r.out, /factory up .* on [a-z0-9-]+: side;/, 'the run claims only side');
  const db = s.db();
  assert.deepEqual(db.jobs().map((j) => [j.item_id, j.status]), [['side:001', 'merged']]);
  db.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(side.dir, 'project.json'), 'utf8')).url, `file://${bare}`, 'url filled in for other machines');
});

test('target: a project with no url and no checkout here is not guessed at', () => {
  const s = sandbox('good', { noItems: true });
  const side = sideProject(s);
  const file = path.join(side.dir, 'project.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), root: path.join(s.base, 'elsewhere') }));
  const r = s.run(['https://github.com/someone/side', '--until-idle']);
  assert.equal(r.code, 1);
  assert.match(r.out, /can't tell whether side is this repository/);
  assert.ok(!fs.existsSync(path.join(s.root, '.factory/repos')), 'nothing cloned');
});

test('target: a project whose checkout has no origin is not mistaken for a missing one', () => {
  const s = sandbox('good', { noItems: true });
  sideProject(s); // a checkout here, no origin, no url
  const r = s.run(['https://x@github.com/someone/thing', '--until-idle']);
  assert.match(r.out, /password or token/, 'a user in an https URL counts as a credential');
  const again = s.run(['/no/such/repo', '--until-idle']);
  assert.doesNotMatch(again.out, /can't tell whether side/);
});

test('target: a URL with a token in it is refused', () => {
  const s = sandbox('good');
  const r = s.run(['https://x-access-token:ghp_secret@github.com/someone/thing', '--until-idle']);
  assert.equal(r.code, 1);
  assert.match(r.out, /password or token/);
  assert.doesNotMatch(r.out, /ghp_secret/);
});

test('target: a registered project without a checkout here is cloned into .factory/repos', () => {
  const s = sandbox('good', { noItems: true });
  const side = sideProject(s, { items: true });
  const bare = withOrigin(s, side.root, 'side.git');
  const file = path.join(side.dir, 'project.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), root: path.join(s.base, 'elsewhere'), url: bare }));
  const r = s.run([bare, '--until-idle']);
  assert.equal(r.code, 0, r.out);
  const clone = path.join(s.root, '.factory/repos/side');
  assert.ok(onMain(clone, 'src/hello.ts'), 'built and merged in the clone');
});

test('target: a new repository is cloned and registered with a survey, once', () => {
  const s = sandbox('good', { noItems: true });
  const src = path.join(s.base, 'upstream'); // not base/fresh: that is the project's worktree folder
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'README.md'), '# fresh\n');
  git(src, 'init', '-q', '-b', 'main');
  git(src, 'add', '-A');
  git(src, 'commit', '-q', '-m', 'init');
  const bare = withOrigin(s, src, 'fresh.git');
  const r = s.run([bare, '--until-idle']);
  assert.equal(r.code, 0, r.out);
  const clone = path.join(s.root, '.factory/repos/fresh');
  assert.ok(fs.existsSync(path.join(clone, '.git')), 'cloned');
  const f = JSON.parse(fs.readFileSync(path.join(s.base, 'projects/fresh/project.json'), 'utf8'));
  assert.equal(f.url, bare);
  assert.match(r.out, /working only on fresh/);
  assert.equal(fs.readFileSync(path.join(s.state, 'calls'), 'utf8'), '1', 'one survey');
  // Next time it already has the repo: no new clone or survey.
  const again = s.run([bare, '--until-idle']);
  assert.equal(again.code, 0, again.out);
  assert.equal(fs.readFileSync(path.join(s.state, 'calls'), 'utf8'), '1');
  assert.match(again.out, /working only on fresh/);
});

test('target: a bad URL is refused before anything runs', () => {
  const s = sandbox('good');
  const r = s.run(['not-a-url', '--until-idle']);
  assert.equal(r.code, 1);
  assert.match(r.out, /not a git repository URL/);
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session started');
});

// ── Work merged on another machine ──────────────────────────────────────────

test('several machines: an item merged on main elsewhere is done here too, not rebuilt', () => {
  const s = sandbox('good');
  // Another machine built item 900 and pushed its merge; this machine's job history is empty.
  fs.mkdirSync(path.join(s.root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(s.root, 'src/hello.ts'), "console.log('hello world');\n");
  git(s.root, 'add', '-A');
  git(s.root, 'commit', '-q', '-m', 'Hello (backlog 900)\n\nFactory-Job: 7');
  // A human commit that only mentions an item doesn't count, nor does a proposal.
  git(s.root, 'commit', '-q', '--allow-empty', '-m', 'Notes on the greeter (backlog 901)');
  git(s.root, 'commit', '-q', '--allow-empty', '-m', 'Backlog 902: Greeter (proposed by the factory)\n\nFactory-Job: 1');
  // A file named like the branch must not break reading its history.
  fs.writeFileSync(path.join(s.root, 'main'), 'a file named main\n');
  git(s.root, 'add', 'main');
  git(s.root, 'commit', '-q', '-m', 'add a file called main');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /item 900 is already merged on main/);
  const db = s.db();
  assert.equal(db.jobs().length, 0, 'nothing rebuilt');
  assert.ok(!fs.existsSync(path.join(s.state, 'calls')), 'no session');
  assert.equal(db.getState('merged:901'), undefined, 'a mention is not a merge');
  assert.equal(db.getState('merged:902'), undefined, 'a proposal is not a merge');
  db.close();
});

test('several machines: another project\'s item merged elsewhere is done here too', () => {
  const s = sandbox('good', { noItems: true });
  const side = sideProject(s, { items: true });
  git(side.root, 'commit', '-q', '--allow-empty', '-m', 'Hello\n\nFactory-Job: 3\nFactory-Item: side:001');
  // A trailer naming a different project doesn't count.
  git(side.root, 'commit', '-q', '--allow-empty', '-m', 'Other\n\nFactory-Item: other:002');
  const r = s.run(['--until-idle']);
  assert.equal(r.code, 0, r.out);
  const db = s.db();
  assert.equal(db.jobs().length, 0, 'nothing rebuilt');
  assert.equal(db.getState('merged:side:001'), '1');
  assert.equal(db.getState('merged:other:002'), undefined);
  db.close();
});

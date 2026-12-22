// Gates decide whether a job's work may merge. All are deterministic; none is
// an LLM, and the builder can change none of them (kernel/ and holdout/ are protected).
//  1. scope      – only writable paths changed, no protected path touched
//  2. setup      – other projects: the dependency install command succeeds (jailed,
//                  package registries reachable through kernel/proxy.ts)
//  3. tests      – the repo's own tests pass (run jailed)
//  4. engine     – the factory only: if src/engine changed, the new engine answers every request
//  5. holdout    – hidden acceptance checks for the item pass (run jailed)
//  6. regression – hidden checks of the project's finished items still pass
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { changedFiles, changedFileStatus, untrackedFiles } from './git.ts';
import { makeScratch, runJailed } from './jail.ts';
import type { BacklogItem } from './backlog.ts';
import { engineGate } from './engine.ts';
import { cacheEnv, selfProject, type Project } from './project.ts';
import { proxyEnv, registryProxy } from './proxy.ts';

/**
 * Non-interactive, uncolored output for other projects' tools. CI=1 alone makes
 * some (Vitest) force colors, which breaks checks that match their output.
 */
const PLAIN_OUTPUT = { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' };

export interface GateResult {
  gate: string;
  ok: boolean;
  detail: string; // safe to show the builder on retry
  ms: number;
}

function findTests(dir: string, sub: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.(ts|js|mjs)$/.test(e.name)) out.push(p);
    }
  };
  walk(path.join(dir, sub));
  return out;
}

function tail(s: string, n: number): string {
  return s.length > n ? '…' + s.slice(-n) : s;
}

export async function scopeGate(dir: string, p: Project = selfProject()): Promise<GateResult> {
  const t = Date.now();
  const files = await changedFiles(dir, p.main);
  const isProtected = (f: string) => p.protectedPaths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x));
  const isWritable = (f: string) => !p.writablePaths || p.writablePaths.some((x) => f.startsWith(x));
  const bad = files.filter((f) => isProtected(f) || !isWritable(f));
  if (p.appendOnlyPaths.length) {
    for (const { status, file } of await changedFileStatus(dir, p.main)) {
      if (status !== 'A' && p.appendOnlyPaths.some((x) => file.startsWith(x)) && !bad.includes(file)) bad.push(file);
    }
  }
  return {
    gate: 'scope',
    ok: files.length > 0 && bad.length === 0,
    detail: files.length === 0
      ? 'no files changed'
      : bad.length
        ? p.writablePaths
          ? `changed files outside ${p.writablePaths.join(', ')}: ${bad.join(', ')}`
          : `changed protected files (${p.protectedPaths.join(', ')}${p.appendOnlyPaths.length ? `; existing files under ${p.appendOnlyPaths.join(', ')} may not change, only new ones be added` : ''}): ${bad.join(', ')}`
        : `${files.length} files changed`,
    ms: Date.now() - t,
  };
}

/**
 * How jailed code of a project runs: its package cache, and for projects with
 * network, the registry proxy.
 */
export async function projectJail(p: Project): Promise<{ cache?: string; env: Record<string, string> }> {
  if (p.self || !p.cacheDir) return { env: {} };
  const cache = fs.realpathSync(mkdirp(p.cacheDir));
  // HOME too: some tools ignore cache settings and write under ~ (Prisma 5 uses
  // ~/.cache/prisma), which the jail forbids. The jail still hides the real
  // home's secrets either way.
  const env: Record<string, string> = { ...cacheEnv(cache), HOME: mkdirp(path.join(cache, 'home')), ...PLAIN_OUTPUT };
  if (p.network) Object.assign(env, proxyEnv(await registryProxy(p.allowHosts)));
  return { cache: p.cacheDir, env };
}

function mkdirp(d: string): string {
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Run a project's shell command (setup or tests) in the jail. */
export async function runProjectCommand(p: Project, dir: string, command: string, timeoutMs: number): Promise<{ ok: boolean; out: string; timedOut: boolean }> {
  const scratch = makeScratch();
  try {
    const j = await projectJail(p);
    const r = await runJailed('/bin/sh', ['-c', command], { work: dir, scratch, timeoutMs, cache: j.cache, env: j.env });
    return { ok: r.code === 0 && !r.timedOut, out: (r.stdout + '\n' + r.stderr).trim(), timedOut: r.timedOut };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export async function setupGate(dir: string, p: Project): Promise<GateResult> {
  const t = Date.now();
  if (!p.setup) return { gate: 'setup', ok: true, detail: 'no setup command', ms: 0 };
  const r = await runProjectCommand(p, dir, p.setup, config.setupTimeoutMs);
  return {
    gate: 'setup',
    ok: r.ok,
    detail: r.timedOut ? `\`${p.setup}\` timed out after ${config.setupTimeoutMs / 1000}s\n${tail(r.out, 2000)}` : r.ok ? `\`${p.setup}\` succeeded` : `\`${p.setup}\` failed:\n${tail(r.out, 3000)}`,
    ms: Date.now() - t,
  };
}

export async function testsGate(dir: string, p: Project = selfProject()): Promise<GateResult> {
  const t = Date.now();
  if (!p.self) {
    if (!p.test) return { gate: 'tests', ok: true, detail: 'project has no test command (hidden checks still apply)', ms: 0 };
    const r = await runProjectCommand(p, dir, p.test, config.gateTimeoutMs);
    return {
      gate: 'tests',
      ok: r.ok,
      detail: r.timedOut ? `\`${p.test}\` timed out after ${config.gateTimeoutMs / 1000}s\n${tail(r.out, 2000)}` : tail(r.out, 3000),
      ms: Date.now() - t,
    };
  }
  const files = [...findTests(dir, 'test'), ...findTests(dir, 'src')];
  if (!files.length) return { gate: 'tests', ok: false, detail: 'no test files found under test/ or src/', ms: Date.now() - t };
  const scratch = makeScratch();
  try {
    const r = await runJailed(process.execPath, ['--test', '--test-reporter=spec', ...files.map((f) => path.relative(dir, f))], {
      work: dir,
      scratch,
      timeoutMs: config.gateTimeoutMs,
    });
    const out = (r.stdout + '\n' + r.stderr).trim();
    return {
      gate: 'tests',
      ok: r.code === 0 && !r.timedOut,
      detail: r.timedOut ? `tests timed out after ${config.gateTimeoutMs / 1000}s\n${tail(out, 2000)}` : tail(out, 3000),
      ms: Date.now() - t,
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Failure output from hidden checks, with their source locations removed. */
function redactHoldout(out: string, hidden: string): string {
  return out
    .split('\n')
    .filter((l) => !l.includes(hidden) && !/^\s+at /.test(l))
    .join('\n');
}

export interface HoldoutRun {
  ok: boolean;
  tests: number;
  pass: number;
  fail: number;
  timedOut: boolean;
  detail: string; // redacted: no hidden source locations
  passed: string[]; // tests (not suites) that passed, by a name only they have (see testResults)
  failed: string[]; // tests (not suites) that failed
}

/**
 * The tests (leaves, not describe() suites) a TAP report lists, by outcome. A test that
 * fails in its own body counts as failed even when it has subtests.
 *
 * A name goes into `passed` only if a skip by that name (see skipPattern) would skip
 * exactly that test: Node matches a test's own name, its suites' names, and its full name
 * (suites and test joined by spaces). So names that two rows share, or that equal some
 * row's full name, are left out. So are names with a backslash in their TAP form: TAP
 * writes a newline and a literal backslash-n the same way, so they can't be decoded.
 */
export function testResults(tap: string): { passed: string[]; failed: string[] } {
  type Row = { name: string; raw: string; ok: boolean; depth: number; suite: boolean; full: string; ownFailure: boolean };
  const rows: Row[] = [];
  const stack: string[] = []; // "# Subtest:" names by depth: the suites a result line belongs to
  const lines = tap.split('\n');
  let lastDepth = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const sub = /^( *)# Subtest: (.*)$/.exec(l);
    if (sub) {
      const d = Math.floor(sub[1].length / 4);
      stack.length = d;
      stack[d] = sub[2];
      continue;
    }
    const m = /^( *)(not ok|ok) \d+ - (.*)$/.exec(l);
    if (!m) continue;
    const depth = Math.floor(m[1].length / 4);
    const raw = m[3];
    const suite = lastDepth > depth;
    lastDepth = depth;
    if (/ # (SKIP|TODO)\b/i.test(raw)) continue;
    const name = raw.replace(/\\#/g, '#');
    const ok = m[2] === 'ok';
    // A failed parent's YAML says 'subtestsFailed' when only its children failed.
    let ownFailure = !ok;
    if (!ok && suite) {
      for (let k = i + 1; k < lines.length && !/^ *(not ok|ok) \d+ - |^ *# Subtest: /.test(lines[k]); k++) {
        if (/failureType: 'subtestsFailed'/.test(lines[k])) ownFailure = false;
      }
    }
    const full = [...stack.slice(0, depth).map((n) => n.replace(/\\#/g, '#')), name].join(' ');
    rows.push({ name, raw, ok, depth, suite, full, ownFailure });
  }
  const seen = new Map<string, number>();
  for (const r of rows) {
    seen.set(r.name, (seen.get(r.name) ?? 0) + 1);
    if (r.full !== r.name) seen.set(r.full, (seen.get(r.full) ?? 0) + 1);
  }
  return {
    passed: rows.filter((r) => r.ok && !r.suite && !r.raw.replace(/\\#/g, '').includes('\\') && seen.get(r.name) === 1).map((r) => r.name),
    failed: rows.filter((r) => !r.ok && (!r.suite || r.ownFailure)).map((r) => r.name),
  };
}

/** Names of the tests a TAP report marks as passing (see testResults). */
export const passedTests = (tap: string): string[] => testResults(tap).passed;

/**
 * Tests of an item's hidden checks that already passed on main when they were accepted
 * (the red check). They check behavior that existed before the item, so later items may
 * change it: the regression gate skips them. Stored next to the checks.
 */
export const pinnedFile = (checks: string): string => {
  if (!checks.endsWith('.test.ts')) throw new Error(`not a hidden-check file: ${checks}`);
  return checks.slice(0, -'.test.ts'.length) + '.passed-on-main.json';
};

export function readPassedOnMain(checks: string): string[] {
  try {
    const v = JSON.parse(fs.readFileSync(pinnedFile(checks), 'utf8'));
    return Array.isArray(v.tests) ? v.tests.filter((t: unknown) => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

export function writePassedOnMain(checks: string, tests: string[]): void {
  const f = pinnedFile(checks);
  if (tests.length) fs.writeFileSync(f, JSON.stringify({ tests, note: 'these tests passed on main before the item existed; the regression gate skips them' }, null, 2) + '\n');
  else fs.rmSync(f, { force: true });
}

const skipPattern = (names: string[]): string => `^(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`;

/** Run hidden checks (copied to a scratch dir) against the code in `subject`, jailed. */
export async function runHoldout(subject: string, files: string[], timeoutMs = config.gateTimeoutMs, p: Project = selfProject(), skip: string[] = []): Promise<HoldoutRun> {
  const scratch = makeScratch();
  const hidden = path.join(scratch, 'hidden');
  const tap = path.join(scratch, 'result.tap');
  try {
    fs.mkdirSync(hidden);
    const copies = files.map((f) => {
      const dest = path.join(hidden, path.basename(f));
      fs.copyFileSync(f, dest);
      return dest;
    });
    // No cache dir and no proxy here: code running next to the hidden checks
    // must have nowhere to leave a copy of them that outlives this run.
    const r = await runJailed(
      process.execPath,
      [
        '--test', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tap}`,
        ...(skip.length ? [`--test-skip-pattern=${skipPattern(skip)}`] : []),
        ...copies,
      ],
      {
        work: subject,
        scratch,
        timeoutMs,
        env: { FACTORY_SUBJECT: fs.realpathSync(subject), FACTORY_KERNEL: config.kernelDir, ...(p.self ? {} : PLAIN_OUTPUT) },
      },
    );
    const tapText = fs.existsSync(tap) ? fs.readFileSync(tap, 'utf8') : '';
    const count = (k: string) => Number(new RegExp(`^# ${k} (\\d+)`, 'm').exec(tapText)?.[1] ?? 0);
    const out = redactHoldout((r.stdout + '\n' + r.stderr).trim(), hidden);
    return {
      ok: r.code === 0 && !r.timedOut,
      tests: count('tests'),
      pass: count('pass'),
      fail: count('fail'),
      timedOut: r.timedOut,
      detail: r.timedOut ? 'hidden checks timed out' : tail(out, 3000),
      ...testResults(tapText),
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export async function holdoutGate(dir: string, item: BacklogItem, p: Project = selfProject()): Promise<GateResult> {
  const t = Date.now();
  if (!item.holdout.length) return { gate: 'holdout', ok: false, detail: 'item has no hidden checks', ms: 0 };
  const r = await runHoldout(dir, item.holdout, config.gateTimeoutMs, p);
  return { gate: 'holdout', ok: r.ok, detail: r.detail, ms: Date.now() - t };
}

const REGRESSION_PARALLEL = 4;
/** An item isn't started with less than this left of the gate's budget: it would only time out. */
const minRunMs = (budget: number): number => Math.min(30_000, budget / 4);

/** Hidden checks of items already merged must keep passing: the code is shared. */
export async function regressionGate(dir: string, done: BacklogItem[], p: Project = selfProject()): Promise<GateResult> {
  const t = Date.now();
  const withChecks = done.filter((i) => i.holdout.length);
  if (!withChecks.length) return { gate: 'regression', ok: true, detail: 'no finished items yet', ms: 0 };
  // One run per item: a failure names the items whose checks broke, and each item's
  // passed-on-main tests are skipped without touching another item's tests of the same name.
  // One time budget for the whole gate, as when all items ran in one process: a change that
  // makes every check hang must not cost a full timeout per finished item. A few items run at
  // once; an item isn't started with less than MIN_RUN_MS left (it would only time out).
  const deadline = t + config.gateTimeoutMs;
  const minRun = minRunMs(config.gateTimeoutMs);
  let tests = 0;
  const broken: { id: string; detail: string }[] = [];
  const notRun: string[] = [];
  const queue = [...withChecks];
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      const left = deadline - Date.now();
      if (left < minRun) {
        notRun.push(i.id);
        continue;
      }
      const r = await runHoldout(dir, i.holdout, left, p, i.holdout.flatMap(readPassedOnMain));
      tests += r.tests;
      if (!r.ok) broken.push({ id: i.id, detail: r.detail });
    }
  };
  await Promise.all(Array.from({ length: Math.min(REGRESSION_PARALLEL, withChecks.length) }, worker));
  const order = (ids: string[]) => withChecks.map((i) => i.id).filter((id) => ids.includes(id));
  broken.sort((a, b) => withChecks.findIndex((i) => i.id === a.id) - withChecks.findIndex((i) => i.id === b.id));
  const per = Math.max(600, Math.floor(3000 / Math.max(1, broken.length)));
  const skipped = notRun.length
    ? `the regression gate ran out of time before checking ${notRun.length === 1 ? `finished item ${notRun[0]}; it is` : `${notRun.length} finished items (${order(notRun).join(', ')}); they are`} not known to be broken`
    : '';
  return {
    gate: 'regression',
    ok: !broken.length && !notRun.length,
    detail: !broken.length && !notRun.length
      ? `${tests} checks from ${withChecks.length} finished items pass`
      : [
          ...(broken.length ? [`this change breaks finished items (${broken.map((b) => b.id).join(', ')}):\n` + broken.map((b) => `## ${b.id}\n${tail(b.detail, per)}`).join('\n\n')] : []),
          ...(skipped ? [skipped] : []),
        ].join('\n\n'),
    ms: Date.now() - t,
  };
}

export async function runGates(
  dir: string,
  item: BacklogItem,
  onGate: (g: GateResult) => void,
  done: BacklogItem[] = [],
  p: Project = selfProject(),
): Promise<GateResult[]> {
  const results: GateResult[] = [];
  const engine = async (): Promise<GateResult> => {
    const t = Date.now();
    const r = await engineGate(dir, await changedFiles(dir, p.main));
    return { gate: 'engine', ok: r.ok, detail: r.detail, ms: Date.now() - t };
  };
  const gates = p.self
    ? [() => scopeGate(dir, p), () => testsGate(dir, p), engine, () => holdoutGate(dir, item, p), () => regressionGate(dir, done, p)]
    : [() => scopeGate(dir, p), () => setupGate(dir, p), () => testsGate(dir, p), () => holdoutGate(dir, item, p), () => regressionGate(dir, done, p)];
  for (const gate of gates) {
    const g = await gate();
    onGate(g);
    results.push(g);
    if (!g.ok) break; // later gates are pointless once one fails
  }
  return results;
}

/**
 * Other projects: run the setup command in a fresh worktree before an agent
 * session starts, so the session finds dependencies installed. (Inside Claude
 * Code's sandbox some installs can't run: Prisma 5, for one, writes under ~.)
 */
export async function prepareWorktree(p: Project, dir: string): Promise<{ ok: boolean; detail: string; created: string[] }> {
  if (p.self || !p.setup) return { ok: true, detail: 'no setup', created: [] };
  const before = new Set(await untrackedFiles(dir));
  const r = await runProjectCommand(p, dir, p.setup, config.setupTimeoutMs);
  // Files setup made (a copied .env, generated code...) aren't the builder's work.
  const created = (await untrackedFiles(dir)).filter((f) => !before.has(f));
  return { ok: r.ok, detail: r.ok ? 'setup done' : tail(r.out, 1500), created };
}

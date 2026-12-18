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
}

/** Run hidden checks (copied to a scratch dir) against the code in `subject`, jailed. */
export async function runHoldout(subject: string, files: string[], timeoutMs = config.gateTimeoutMs, p: Project = selfProject()): Promise<HoldoutRun> {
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
      ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tap}`, ...copies],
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

/** Hidden checks of items already merged must keep passing: the code is shared. */
export async function regressionGate(dir: string, done: BacklogItem[], p: Project = selfProject()): Promise<GateResult> {
  const t = Date.now();
  const files = done.flatMap((i) => i.holdout);
  if (!files.length) return { gate: 'regression', ok: true, detail: 'no finished items yet', ms: 0 };
  const r = await runHoldout(dir, files, config.gateTimeoutMs, p);
  return {
    gate: 'regression',
    ok: r.ok,
    detail: r.ok ? `${r.tests} checks from ${done.length} finished items pass` : `this change breaks finished items (${done.map((i) => i.id).join(', ')}):\n${r.detail}`,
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

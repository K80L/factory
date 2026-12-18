// Gates decide whether a job's work may merge. All are deterministic; none is
// an LLM, and the builder can change none of them (kernel/ and holdout/ are protected).
//  1. scope     – only writable paths changed, no protected path touched
//  2. tests     – the repo's own tests pass (run jailed)
//  3. holdout   – hidden acceptance checks for the item pass (run jailed)
//  4. engine    – if src/engine changed, the new engine answers every request (run jailed)
//  5. holdout / 6. regression as below
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { changedFiles } from './git.ts';
import { makeScratch, runJailed } from './jail.ts';
import type { BacklogItem } from './backlog.ts';
import { engineGate } from './engine.ts';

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

export async function scopeGate(dir: string): Promise<GateResult> {
  const t = Date.now();
  const files = await changedFiles(dir, 'main');
  const isProtected = (f: string) => config.protectedPaths.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
  const isWritable = (f: string) => config.writablePaths.some((p) => f.startsWith(p));
  const bad = files.filter((f) => isProtected(f) || !isWritable(f));
  return {
    gate: 'scope',
    ok: files.length > 0 && bad.length === 0,
    detail: files.length === 0
      ? 'no files changed'
      : bad.length
        ? `changed files outside ${config.writablePaths.join(', ')}: ${bad.join(', ')}`
        : `${files.length} files changed`,
    ms: Date.now() - t,
  };
}

export async function testsGate(dir: string): Promise<GateResult> {
  const t = Date.now();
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
export async function runHoldout(subject: string, files: string[], timeoutMs = config.gateTimeoutMs): Promise<HoldoutRun> {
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
    const r = await runJailed(
      process.execPath,
      ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tap}`, ...copies],
      {
        work: subject,
        scratch,
        timeoutMs,
        env: { FACTORY_SUBJECT: fs.realpathSync(subject), FACTORY_KERNEL: config.kernelDir },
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

export async function holdoutGate(dir: string, item: BacklogItem): Promise<GateResult> {
  const t = Date.now();
  if (!item.holdout.length) return { gate: 'holdout', ok: false, detail: 'item has no hidden checks', ms: 0 };
  const r = await runHoldout(dir, item.holdout);
  return { gate: 'holdout', ok: r.ok, detail: r.detail, ms: Date.now() - t };
}

/** Hidden checks of items already merged must keep passing: src/ is shared. */
export async function regressionGate(dir: string, done: BacklogItem[]): Promise<GateResult> {
  const t = Date.now();
  const files = done.flatMap((i) => i.holdout);
  if (!files.length) return { gate: 'regression', ok: true, detail: 'no finished items yet', ms: 0 };
  const r = await runHoldout(dir, files);
  return {
    gate: 'regression',
    ok: r.ok,
    detail: r.ok ? `${r.tests} checks from ${done.length} finished items pass` : `this change breaks finished items (${done.map((i) => i.id).join(', ')}):\n${r.detail}`,
    ms: Date.now() - t,
  };
}

export async function runGates(dir: string, item: BacklogItem, onGate: (g: GateResult) => void, done: BacklogItem[] = []): Promise<GateResult[]> {
  const results: GateResult[] = [];
  const engine = async (): Promise<GateResult> => {
    const t = Date.now();
    const r = await engineGate(dir, await changedFiles(dir));
    return { gate: 'engine', ok: r.ok, detail: r.detail, ms: Date.now() - t };
  };
  for (const gate of [() => scopeGate(dir), () => testsGate(dir), engine, () => holdoutGate(dir, item), () => regressionGate(dir, done)]) {
    const g = await gate();
    onGate(g);
    results.push(g);
    if (!g.ok) break; // later gates are pointless once one fails
  }
  return results;
}

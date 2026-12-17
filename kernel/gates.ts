// Gates decide whether a job's work may merge. All are deterministic; none is
// an LLM, and the builder can change none of them (kernel/ and holdout/ are protected).
//  1. scope     – only writable paths changed, no protected path touched
//  2. tests     – the repo's own tests pass (run jailed)
//  3. holdout   – hidden acceptance checks for the item pass (run jailed)
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { changedFiles } from './git.ts';
import { makeScratch, runJailed } from './jail.ts';
import type { BacklogItem } from './backlog.ts';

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

export async function holdoutGate(dir: string, item: BacklogItem): Promise<GateResult> {
  const t = Date.now();
  if (!item.holdout.length) return { gate: 'holdout', ok: false, detail: 'item has no hidden checks', ms: 0 };
  const scratch = makeScratch();
  const hidden = path.join(scratch, 'hidden');
  try {
    fs.mkdirSync(hidden);
    const copies = item.holdout.map((f) => {
      const dest = path.join(hidden, path.basename(f));
      fs.copyFileSync(f, dest);
      return dest;
    });
    const r = await runJailed(process.execPath, ['--test', '--test-reporter=spec', ...copies], {
      work: dir,
      scratch,
      timeoutMs: config.gateTimeoutMs,
      env: { FACTORY_SUBJECT: fs.realpathSync(dir), FACTORY_KERNEL: config.kernelDir },
    });
    const out = redactHoldout((r.stdout + '\n' + r.stderr).trim(), hidden);
    return {
      gate: 'holdout',
      ok: r.code === 0 && !r.timedOut,
      detail: r.timedOut ? 'hidden checks timed out' : tail(out, 3000),
      ms: Date.now() - t,
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export async function runGates(dir: string, item: BacklogItem, onGate: (g: GateResult) => void): Promise<GateResult[]> {
  const results: GateResult[] = [];
  for (const gate of [() => scopeGate(dir), () => testsGate(dir), () => holdoutGate(dir, item)]) {
    const g = await gate();
    onGate(g);
    results.push(g);
    if (!g.ok) break; // later gates are pointless once one fails
  }
  return results;
}

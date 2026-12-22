// The factory's engine: code the factory itself owns and improves (src/engine/),
// which writes every prompt the kernel sends to an agent. This file is the core
// side, and stays human-owned:
//
// - The engine runs from a committed snapshot of src/ (never a working tree),
//   inside the jail: no network, no writes outside a scratch dir, no secrets.
// - It only returns text. The kernel still enforces everything (billing guard,
//   gates, merge), so a bad engine can waste a job but can't weaken a check.
// - Any engine failure (crash, timeout, bad output) falls back to the built-in
//   prompts in kernel/prompts.ts for that call.
// - If, since the last merge, 3 different items each fail in a new way with a new
//   engine version (see maybeRollback), the kernel pins the last engine
//   version that produced a merge (rollback), and those failures don't count as
//   attempts (they still count toward the cap on builds per item).
//
// Protocol: `node src/engine/main.ts` reads one JSON request on stdin and
// writes one JSON response `{ "prompt": "..." }` on stdout. Requests:
//   { op: "builder", item: {id,title,body,source}, attempt, previousFailure? }
//   { op: "proposer", charter, items: [{id,title,status,source,note?}], snapshotDb, scorecard? }
//   { op: "examiner", itemText, outPath, feedback? }
//   { op: "strengthen", itemText, currentChecks, survivors, subject, outPath, score }
// Requests for another project (not the factory itself) also carry
// `project`: {name, about, stack, setup, test, protected, appendOnly, writable, network,
// registries} (see projectBrief in project.ts), and a proposer request's
// charter is that project's charter.
// Environment: FACTORY_ROOT (the factory checkout, read-only), FACTORY_DB (a
// snapshot of the factory database, read-only).
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import type { FactoryDb } from './db.ts';
import { git } from './git.ts';
import { makeScratch, runJailed } from './jail.ts';
import { run } from './proc.ts';
import { kernelRuleFor } from './prompts.ts';

export const ENGINE_DIR = 'src/engine';
export const ENGINE_MAIN = 'src/engine/main.ts';
export type EngineOp = 'builder' | 'proposer' | 'examiner' | 'strengthen';
export interface EngineCall {
  prompt: string;
  source: 'engine' | 'fallback';
  version: string | null; // git tree id of src/engine that was used
  commit: string | null;
  error?: string;
}

const MIN_PROMPT = 200;
const MAX_PROMPT = 200_000;

async function treeOf(root: string, commit: string): Promise<string | null> {
  const t = (await git(['rev-parse', '--verify', '-q', `${commit}:${ENGINE_DIR}`], root, true)).trim();
  return t || null;
}

/** Which engine commit to run: the pinned one after a rollback, else main. */
export async function engineCommit(db: FactoryDb, root = config.root): Promise<string | null> {
  const pinned = db.getState('engine_pinned');
  if (pinned === 'fallback') return null;
  if (pinned) {
    // A later change to src/engine supersedes the pin.
    const bad = db.getState('engine_bad');
    const head = (await git(['rev-parse', 'main'], root)).trim();
    const now = await treeOf(root, head);
    if (now && now !== bad && now !== (await treeOf(root, pinned))) {
      db.setState('engine_pinned', null);
      db.setState('engine_bad', null);
      db.event('engine_unpinned', { version: now });
      return head;
    }
    return pinned;
  }
  return (await git(['rev-parse', 'main'], root)).trim();
}

/** Copies src/ at `commit` into dir (so the engine can import the factory's other tools). */
async function materialize(root: string, commit: string, dir: string): Promise<void> {
  const tar = path.join(dir, 'src.tar');
  await git(['archive', '--format=tar', '-o', tar, commit, 'src'], root);
  const r = await run('tar', ['-xf', tar, '-C', dir]);
  if (r.code !== 0) throw new Error(`tar: ${r.stderr}`);
  fs.rmSync(tar);
}

/** Runs the engine in `repoDir` (which has src/engine/main.ts) under the jail. */
export async function invokeEngine(repoDir: string, request: object, env: { root: string; db?: string }, timeoutMs = 60_000): Promise<string> {
  const scratch = makeScratch('factory-engine-');
  try {
    const r = await runJailed(process.execPath, ['--no-warnings', path.join(repoDir, ENGINE_MAIN)], {
      work: scratch,
      scratch,
      env: { FACTORY_ROOT: env.root, FACTORY_DB: env.db ?? '' },
      timeoutMs,
      input: JSON.stringify(request),
    });
    if (r.timedOut) throw new Error(`engine timed out after ${timeoutMs / 1000}s`);
    if (r.code !== 0) throw new Error(`engine exited ${r.code}: ${r.stderr.trim().slice(-800)}`);
    let out: unknown;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      throw new Error(`engine output is not JSON: ${r.stdout.slice(0, 200)}`);
    }
    const prompt = (out as { prompt?: unknown })?.prompt;
    if (typeof prompt !== 'string') throw new Error('engine output has no "prompt" string');
    if (prompt.length < MIN_PROMPT || prompt.length > MAX_PROMPT) throw new Error(`engine prompt length ${prompt.length} is outside ${MIN_PROMPT}..${MAX_PROMPT}`);
    return prompt;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Things the kernel requires of a prompt regardless of who wrote it. */
export function promptProblem(op: EngineOp, request: Record<string, any>, prompt: string): string | null {
  if (op === 'builder' && !prompt.includes(request.item.id)) return `builder prompt doesn't mention item ${request.item.id}`;
  if (request.project && !prompt.includes(request.project.name)) return `${op} prompt doesn't name the project "${request.project.name}"`;
  if ((op === 'examiner' || op === 'strengthen') && !prompt.includes(request.outPath)) return `${op} prompt doesn't name the output file`;
  return null;
}

/** The kernel's own rule for this op goes after the prompt, whoever wrote it. */
const withKernelRule = (op: string, prompt: string): string => {
  const rule = kernelRuleFor(op);
  return rule ? `${prompt}\n\n${rule}` : prompt;
};

/**
 * Gets a prompt from the engine, falling back to `fallback()` on any problem.
 * Logs an `engine` event (with `jobId`, if any) recording what was used.
 */
export async function enginePrompt(
  db: FactoryDb,
  op: EngineOp,
  request: Record<string, unknown>,
  fallback: () => string,
  jobId: number | null = null,
  root = config.root,
): Promise<EngineCall> {
  const t = Date.now();
  let commit: string | null = null;
  let version: string | null = null;
  let error: string | undefined;
  const scratch = makeScratch('factory-engine-src-');
  try {
    commit = await engineCommit(db, root);
    version = commit ? await treeOf(root, commit) : null;
    if (commit && version) {
      await materialize(root, commit, scratch);
      const snap = path.join(scratch, 'factory.db');
      db.snapshot(snap);
      const prompt = await invokeEngine(scratch, { op, ...request }, { root, db: snap });
      const problem = promptProblem(op, { op, ...request }, prompt);
      if (!problem) {
        db.event('engine', { op, source: 'engine', version, commit, ms: Date.now() - t }, jobId);
        return { prompt: withKernelRule(op, prompt), source: 'engine', version, commit };
      }
      error = problem;
    } else {
      error = commit ? 'no src/engine in this commit' : 'engine pinned to the built-in prompts';
    }
  } catch (e) {
    error = (e as Error).message;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  db.event('engine', { op, source: 'fallback', version, commit, error: error?.slice(0, 1000), ms: Date.now() - t }, jobId);
  return { prompt: withKernelRule(op, fallback()), source: 'fallback', version, commit, error };
}

/** After a merge: the engine version that wrote this job's prompt is known good. */
export function markEngineGood(db: FactoryDb, jobId: number): void {
  const e = db.recentEvents(20, jobId, 'engine').find((x) => JSON.parse(x.data).op === 'builder');
  const d = e ? JSON.parse(e.data) : null;
  if (d?.source === 'engine' && d.commit) db.setState('engine_good', d.commit);
}

/** Where a job failed: the gate it failed at, or the first words of its failure. */
export function failureKind(failure: string | null): string {
  const f = (failure ?? '').replace(/^engine rolled back \(this failure doesn't count\): /, '');
  return /^gate "(\w+)"/.exec(f)?.[1] ?? /^after rebasing onto \S+, gate "(\w+)"/.exec(f)?.[1]?.replace(/^/, 'reverify:') ?? f.split('\n')[0].slice(0, 40);
}

/** Failures that come from newer work on main, not from the build: never evidence against an engine. */
const notTheEngine = (failure: string | null): boolean => /^(could not rebase onto|after rebasing onto)/.test(failure ?? '');

/**
 * After a failed job: if, since the last merge, `n` different items each failed with the
 * same new engine version, in a way that item hadn't failed before, pin the
 * known-good engine (or the built-in prompts if there is none) and stop counting those
 * failures. A failure the item already had with another engine version (same gate) is
 * not evidence: the item, or its checks, is the likelier cause.
 */
export async function maybeRollback(db: FactoryDb, n = 3, root = config.root): Promise<string | null> {
  const versionOf = (jobId: number): string | null => {
    const e = db.recentEvents(20, jobId, 'engine').find((x) => JSON.parse(x.data).op === 'builder');
    const d = e ? JSON.parse(e.data) : null;
    return d?.source === 'engine' ? (d.version as string) : null;
  };
  // The failures since the last merge, newest first.
  const window: { id: number; status: string; failure: string | null; item_id: string }[] = [];
  for (const j of db.db.prepare(`select * from jobs where status in ('failed', 'merged') order by id desc limit 50`).all() as unknown as typeof window) {
    if (j.status === 'merged') break;
    window.push(j);
  }
  if (!window.length) return null;
  const v = versionOf(window[0].id);
  if (!v) return null;
  // Evidence: failures with this engine version that are a new way of failing for their item:
  // the item's first failure of that kind, and not one it already had with another engine.
  // (An item failing the same way three times is one piece of evidence, not three.)
  // The item's own history leaves out failures an earlier rollback blamed on an engine, and
  // failures from before a person retried the item (they fixed the cause of those).
  const itemFailures = (item: string, before: number) => {
    const after = Number(db.getState(`retry_after:${item}`) ?? 0);
    return db.jobsForItem(item).filter((o) => o.id < before && o.id > after && (o.status === 'failed' || (o.status === 'aborted' && !/^engine rolled back/.test(o.failure ?? ''))));
  };
  const evidence = window.filter(
    (j) => versionOf(j.id) === v && !notTheEngine(j.failure) && !itemFailures(j.item_id, j.id).some((o) => failureKind(o.failure) === failureKind(j.failure)),
  );
  // It takes `n` different items: a hard item can fail in two different ways on its own
  // (its checks, then an older item's), and that says nothing about the engine. When it
  // fires, all of the evidence is excused, so none of it stays in an item's history.
  const items = new Set(evidence.map((j) => j.item_id));
  if (items.size < n) return null;
  const good = db.getState('engine_good');
  if (good && (await treeOf(root, good)) === v) return null; // a proven engine; the items are just hard
  db.setState('engine_pinned', good ?? 'fallback');
  db.setState('engine_bad', v);
  for (const j of evidence) {
    db.updateJob(j.id, { status: 'aborted', failure: `engine rolled back (this failure doesn't count): ${j.failure ?? ''}`.slice(0, 4000) });
  }
  const reason = `${items.size} different items failed in new ways with engine ${v.slice(0, 8)}; now using ${good ? `engine from ${good.slice(0, 8)}` : 'the built-in prompts'}`;
  db.event('engine_rollback', { bad: v, pinned: good ?? 'fallback', jobs: evidence.map((j) => j.id), reason });
  return reason;
}

const SAMPLE_PROJECT = {
  name: 'sample-todo',
  about: 'A command-line todo list.',
  stack: 'Node 22, JavaScript, npm, node:test',
  setup: 'npm ci',
  test: 'npm test',
  protected: ['.git/', '.github/', '.claude/', 'CLAUDE.md', 'AGENTS.md', '.env', '.envrc'],
  writable: null,
  network: true,
  registries: ['registry.npmjs.org'],
};

/** Sample requests every engine must answer (used by the engine gate). */
export function sampleRequests(outPath: string): Record<string, unknown>[] {
  const item = { id: '999', title: 'Sample item', body: '## Goal\nA sample.\n\n## Contract\n`node src/x.ts` prints `ok`.', source: 'factory' };
  return [
    { op: 'builder', item, attempt: 1 },
    { op: 'builder', item, attempt: 2, previousFailure: 'gate "holdout" failed:\nexpected ok' },
    { op: 'proposer', charter: '# Charter\nBuild useful things.', items: [{ id: '001', title: 'First', status: 'done', source: 'human' }], snapshotDb: '/tmp/x.db' },
    { op: 'examiner', itemText: '# 999 Sample\n## Contract\n`node src/x.ts` prints `ok`.', outPath },
    { op: 'strengthen', itemText: '# 999 Sample', currentChecks: "test('x', () => {})", survivors: ['src/x.ts:1  1 → 2'], subject: '/tmp/subject', outPath, score: 0.5 },
    { op: 'builder', item, attempt: 1, project: SAMPLE_PROJECT },
    { op: 'proposer', charter: '# Charter\nA todo app.', items: [], snapshotDb: '/tmp/x.db', project: SAMPLE_PROJECT },
    { op: 'examiner', itemText: '# 999 Sample\n## Contract\n`todo add x` prints `1`.', outPath, project: SAMPLE_PROJECT },
    { op: 'strengthen', itemText: '# 999 Sample', currentChecks: "test('x', () => {})", survivors: ['lib/x.js:1  1 → 2'], subject: '/tmp/subject', outPath, score: 0.5, project: SAMPLE_PROJECT },
  ];
}

/** Gate: if a job changed src/engine, the new engine must answer every sample request. */
export async function engineGate(dir: string, changed: string[]): Promise<{ ok: boolean; detail: string }> {
  if (!changed.some((f) => f.startsWith(`${ENGINE_DIR}/`))) return { ok: true, detail: 'engine unchanged' };
  if (!fs.existsSync(path.join(dir, ENGINE_MAIN))) return { ok: false, detail: `${ENGINE_MAIN} is missing` };
  const outPath = '.exam/999-sample.test.ts';
  for (const req of sampleRequests(outPath)) {
    try {
      const prompt = await invokeEngine(dir, req, { root: dir });
      const problem = promptProblem(req.op as EngineOp, req, prompt);
      if (problem) return { ok: false, detail: `engine ${req.op}: ${problem}` };
    } catch (e) {
      return { ok: false, detail: `engine ${req.op}${(req as any).previousFailure ? ' (retry)' : ''}: ${(e as Error).message}` };
    }
  }
  return { ok: true, detail: 'engine answers every request' };
}

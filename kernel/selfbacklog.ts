// The self-written backlog.
//
//   proposer  → reads the charter, the repo and a database snapshot; proposes one item
//   examiner  → writes hidden checks from the item text alone (never sees builder code)
//   red check → the checks must FAIL on current main (else they test nothing)
//   accepted  → item committed to backlog/, checks saved to holdout/
//
// After a build passes, kernel/calibrate.ts plants bugs in it. If the checks of a
// factory-written item catch too few, strengthenChecks() gives the examiner one
// round to improve them, with the surviving bugs in hand.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import type { FactoryDb } from './db.ts';
import { itemStatus, loadBacklog, nextItemId, type BacklogItem } from './backlog.ts';
import { authGuard, runAgent, type AgentResult } from './agent.ts';
import { runHoldout } from './gates.ts';
import { makeScratch } from './jail.ts';
import { commitFileOnMain, createDetachedWorktree, git, removeDetachedWorktree } from './git.ts';
import { examinerPrompt, PROPOSAL_SCHEMA, proposerPrompt, strengthenPrompt, type ItemSummary } from './prompts.ts';
import type { Calibration } from './calibrate.ts';
import { enginePrompt } from './engine.ts';

export type SessionVerdict = 'ok' | 'billing' | 'limited' | 'error';

export interface Ctx {
  db: FactoryDb;
  log: (msg: string) => void;
  /** Record a finished session and apply billing/usage policy. */
  afterSession: (role: string, r: AgentResult, jobId: number | null) => SessionVerdict;
  /** Called when the billing guard refuses before a session starts. */
  billingStop: (reason: string) => void;
}

const DEFAULT_CHARTER = 'Make the factory more visible, more trustworthy and cheaper to run.';

export function shouldPropose(db: FactoryDb, root = config.root): { ok: boolean; reason: string } {
  if (!config.selfBacklog) return { ok: false, reason: 'self-written backlog is off (FACTORY_SELF_BACKLOG=0)' };
  const streak = Number(db.getState('proposal_streak') ?? 0);
  if (streak >= config.proposalHaltStreak) {
    return { ok: false, reason: `halted: the last ${streak} factory-written items ended stuck or parked (reset with --reset-proposals)` };
  }
  const after = Number(db.getState('propose_after') ?? 0);
  if (after > Date.now()) return { ok: false, reason: `proposer found nothing worth doing; next try ${new Date(after).toLocaleString()}` };
  const today = db.countEvents('proposal', Date.now() - 24 * 3600_000);
  if (today >= config.maxProposalsPerDay) return { ok: false, reason: `daily cap of ${config.maxProposalsPerDay} proposals reached` };
  return { ok: true, reason: '' };
}

function slugify(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface Proposal {
  skip: boolean;
  title: string;
  goal: string;
  contract: string;
  rationale: string;
}

export function validateProposal(p: unknown, items: BacklogItem[]): string[] {
  const errors: string[] = [];
  const x = p as Partial<Proposal> | undefined;
  if (!x || typeof x !== 'object') return ['no structured output'];
  for (const k of ['title', 'goal', 'contract', 'rationale'] as const) if (typeof x[k] !== 'string') errors.push(`${k} missing`);
  if (errors.length) return errors;
  if (x.title!.length < 3 || x.title!.length > 80) errors.push('title must be 3-80 characters');
  if (/[\n\r]/.test(x.title!)) errors.push('title must be one line');
  if (x.goal!.trim().length < 20) errors.push('goal too short');
  if (x.contract!.trim().length < 150) errors.push('contract too short to test');
  if (x.contract!.length > 8000) errors.push('contract longer than 8000 characters');
  if (!x.contract!.includes('src/')) errors.push('contract names no file under src/');
  if (items.some((i) => norm(i.title) === norm(x.title!))) errors.push(`an item titled "${x.title}" already exists`);
  return errors;
}

export function itemMarkdown(id: string, p: Proposal): string {
  return `---
id: ${id}
title: ${p.title.trim()}
source: factory
---
## Goal

${p.goal.trim()}

## Contract

${p.contract.trim()}

## Why

${p.rationale.trim()}
`;
}

interface CheckValidation {
  ok: boolean;
  reason: string;
  tests: number;
  fail: number;
}

/** Hidden checks must load, have enough cases, and fail on a clean checkout of main. */
async function redCheck(content: string, fileName: string): Promise<CheckValidation> {
  const dir = path.join(config.workDir, `red-${Date.now()}`);
  const scratch = makeScratch('factory-red-');
  const file = path.join(scratch, fileName);
  fs.writeFileSync(file, content);
  await createDetachedWorktree(config.root, dir);
  try {
    const r = await runHoldout(dir, [file], 120_000);
    if (r.tests < 3) return { ok: false, reason: `only ${r.tests} test case(s) ran (the file may not load). Output:\n${r.detail}`, tests: r.tests, fail: r.fail };
    if (r.ok || r.fail === 0) return { ok: false, reason: 'the checks PASS on current main, where the feature does not exist yet, so they test nothing', tests: r.tests, fail: r.fail };
    return { ok: true, reason: '', tests: r.tests, fail: r.fail };
  } finally {
    await removeDetachedWorktree(config.root, dir);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Run an examiner session in a throwaway checkout; returns the file it wrote. */
async function runExaminer(
  ctx: Ctx,
  label: string,
  makePrompt: (outPath: string) => string | Promise<string>,
  outName: string,
  jobId: number | null,
  denyEdit: string[] = [],
): Promise<{ verdict: SessionVerdict | 'nofile'; content?: string }> {
  const dir = path.join(config.workDir, `${label}-${Date.now()}`);
  fs.mkdirSync(config.workDir, { recursive: true });
  await createDetachedWorktree(config.root, dir);
  try {
    const auth = await authGuard();
    if (!auth.ok) {
      ctx.billingStop(`billing guard: ${auth.reason}`);
      return { verdict: 'billing' };
    }
    const out = `.exam/${outName}`;
    const r = await runAgent({
      cwd: dir,
      prompt: await makePrompt(out),
      name: `factory ${label} ${outName}`,
      emit: (kind, data) => ctx.db.event(kind, { role: 'examiner', ...(data as object) }, jobId),
      timeoutMs: config.plannerTimeoutMs,
      role: { readHoldout: true, denyEdit },
      onActivity: (what) => ctx.db.setState('activity', JSON.stringify({ what, at: Date.now() })),
    });
    const verdict = ctx.afterSession('examiner', r, jobId);
    if (verdict !== 'ok') return { verdict };
    const p = path.join(dir, out);
    if (!fs.existsSync(p)) return { verdict: 'nofile' };
    const content = fs.readFileSync(p, 'utf8');
    if (content.length > 120_000) return { verdict: 'nofile' };
    return { verdict: 'ok', content };
  } finally {
    await removeDetachedWorktree(config.root, dir);
  }
}

export type ProposeOutcome = 'accepted' | 'rejected' | 'skip' | 'billing' | 'limited' | 'error';

export async function proposeItem(ctx: Ctx): Promise<ProposeOutcome> {
  const { db, log } = ctx;
  const items = loadBacklog(config.backlogDir, config.holdoutDir);
  const summaries: ItemSummary[] = items.map((i) => {
    const st = itemStatus(db, i, config.maxAttempts);
    const lastFail = db.jobsForItem(i.id).filter((j) => j.failure).at(-1)?.failure;
    return {
      id: i.id,
      title: i.title,
      status: st,
      source: i.source,
      note: st === 'stuck' || st === 'parked' ? (db.getState(`parked:${i.id}`) ?? lastFail ?? '').split('\n')[0].slice(0, 160) : undefined,
    };
  });
  const charter = fs.existsSync(config.charterFile) ? fs.readFileSync(config.charterFile, 'utf8') : DEFAULT_CHARTER;

  db.setState('phase', 'proposing');
  log('proposing the next backlog item');
  const dir = path.join(config.workDir, `propose-${Date.now()}`);
  fs.mkdirSync(config.workDir, { recursive: true });
  await createDetachedWorktree(config.root, dir);
  let proposal: Proposal;
  try {
    const auth = await authGuard();
    if (!auth.ok) {
      ctx.billingStop(`billing guard: ${auth.reason}`);
      return 'billing';
    }
    const snapshot = path.join(dir, '.factory-snapshot.db');
    db.snapshot(snapshot);
    const r = await runAgent({
      cwd: dir,
      prompt: (await enginePrompt(db, 'proposer', { charter, items: summaries, snapshotDb: snapshot }, () => proposerPrompt(charter, summaries, snapshot))).prompt,
      name: 'factory proposer',
      emit: (kind, data) => db.event(kind, { role: 'proposer', ...(data as object) }),
      timeoutMs: config.plannerTimeoutMs,
      tools: 'Read,Grep,Glob,Bash',
      jsonSchema: PROPOSAL_SCHEMA,
      onActivity: (what) => db.setState('activity', JSON.stringify({ what, at: Date.now() })),
    });
    const verdict = ctx.afterSession('proposer', r, null);
    if (verdict !== 'ok') return verdict === 'limited' ? 'limited' : verdict;
    proposal = r.structured as Proposal;
  } finally {
    await removeDetachedWorktree(config.root, dir);
  }

  if (proposal?.skip === true) {
    db.event('proposal', { outcome: 'skip', rationale: proposal.rationale });
    db.setState('propose_after', Date.now() + 6 * 3600_000);
    log('proposer found nothing worth doing; trying again in 6 hours');
    return 'skip';
  }
  const errors = validateProposal(proposal, items);
  if (errors.length) {
    db.event('proposal', { outcome: 'invalid', errors, title: proposal?.title });
    log(`proposal rejected: ${errors.join('; ')}`);
    return 'rejected';
  }

  const id = nextItemId(items);
  const slug = slugify(proposal.title);
  const itemText = itemMarkdown(id, proposal);
  const checksName = `${id}-${slug}.test.ts`;
  db.event('proposal', { outcome: 'proposed', id, title: proposal.title, rationale: proposal.rationale });
  log(`proposed ${id} "${proposal.title}"; writing hidden checks`);

  db.setState('phase', 'examining');
  let feedback = '';
  let accepted: string | undefined;
  for (let round = 1; round <= 2 && !accepted; round++) {
    const res = await runExaminer(
      ctx,
      'exam',
      async (out) => {
        const fb = feedback;
        return (await enginePrompt(db, 'examiner', { itemText, outPath: out, feedback: fb || undefined }, () => examinerPrompt(itemText, out) + (fb ? `\n\n# Your previous attempt was rejected\n${fb}` : ''))).prompt;
      },
      checksName,
      null,
    );
    if (res.verdict === 'billing' || res.verdict === 'limited' || res.verdict === 'error') return res.verdict;
    if (res.verdict === 'nofile') {
      feedback = `You did not write the checks to .exam/${checksName}.`;
      db.event('exam', { id, round, ok: false, reason: 'no file written' });
      continue;
    }
    const v = await redCheck(res.content!, checksName);
    db.event('exam', { id, round, ok: v.ok, tests: v.tests, fail: v.fail, reason: v.reason.slice(0, 500) });
    if (v.ok) accepted = res.content;
    else feedback = v.reason;
  }
  if (!accepted) {
    db.event('proposal', { outcome: 'rejected', id, title: proposal.title, reason: 'examiner could not produce valid checks' });
    log(`proposal ${id} dropped: no valid hidden checks`);
    return 'rejected';
  }

  fs.mkdirSync(config.holdoutDir, { recursive: true });
  fs.writeFileSync(path.join(config.holdoutDir, checksName), accepted);
  const rel = `backlog/${id}-${slug}.md`;
  fs.writeFileSync(path.join(config.root, rel), itemText);
  try {
    await commitFileOnMain(config.root, rel, `Backlog ${id}: ${proposal.title} (proposed by the factory)\n\nCo-Authored-By: Claude <noreply@anthropic.com>`);
  } catch (e) {
    fs.rmSync(path.join(config.root, rel), { force: true });
    fs.rmSync(path.join(config.holdoutDir, checksName), { force: true });
    db.event('proposal', { outcome: 'rejected', id, reason: `could not commit: ${(e as Error).message}` });
    log(`proposal ${id} dropped: ${(e as Error).message}`);
    return 'error';
  }
  db.event('item_added', { id, title: proposal.title, source: 'factory' });
  log(`added backlog ${id} "${proposal.title}"`);
  return 'accepted';
}

/**
 * One round for the examiner to strengthen a factory item's checks, given the
 * planted bugs they missed. Returns the new checks, validated (they must still
 * fail on main), or why there are none.
 */
export async function strengthenChecks(
  ctx: Ctx,
  item: BacklogItem,
  builderDir: string,
  cal: Calibration,
  jobId: number,
): Promise<{ verdict: SessionVerdict | 'invalid'; content?: string; reason?: string }> {
  const checksFile = item.holdout[0];
  const current = fs.readFileSync(checksFile, 'utf8');
  const itemText = fs.readFileSync(item.file, 'utf8');
  const subject = fs.realpathSync(builderDir);
  const res = await runExaminer(
    ctx,
    'strengthen',
    async (out) =>
      (await enginePrompt(ctx.db, 'strengthen', { itemText, currentChecks: current, survivors: cal.survivors, subject, outPath: out, score: cal.score }, () => strengthenPrompt(itemText, current, cal.survivors, subject, out, cal.score), jobId)).prompt,
    path.basename(checksFile),
    jobId,
    [subject],
  );
  if (res.verdict === 'nofile') return { verdict: 'invalid', reason: 'examiner wrote no file' };
  if (res.verdict !== 'ok') return { verdict: res.verdict };
  const v = await redCheck(res.content!, path.basename(checksFile));
  ctx.db.event('exam', { id: item.id, round: 'strengthen', ok: v.ok, tests: v.tests, fail: v.fail, reason: v.reason.slice(0, 500) }, jobId);
  if (!v.ok) return { verdict: 'invalid', reason: v.reason };
  return { verdict: 'ok', content: res.content };
}

/** Is the root checkout on main? (Proposals commit there.) */
export async function rootOnMain(): Promise<boolean> {
  return (await git(['rev-parse', '--abbrev-ref', 'HEAD'], config.root, true)) === 'main';
}

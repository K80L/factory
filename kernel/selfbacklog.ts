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
import { prepareWorktree, runHoldout, runProjectCommand, writePassedOnMain } from './gates.ts';
import { itemKey, projectBrief, selfProject, stateKey, type Project } from './project.ts';
import { makeScratch } from './jail.ts';
import { commitFileOnMain, createDetachedWorktree, git, removeDetachedWorktree } from './git.ts';
import {
  examinerPrompt, projectExaminerPrompt, projectProposerPrompt, projectStrengthenPrompt, PROPOSAL_SCHEMA, proposerPrompt, strengthenPrompt,
  type ItemSummary, type ProjectBrief,
} from './prompts.ts';
import type { Calibration } from './calibrate.ts';
import { enginePrompt } from './engine.ts';
import { scorecard, scorecardText } from './scorecard.ts';
import { finishRequest, queuedRequests, rejectRequest, setRequestId } from './requests.ts';

export type SessionVerdict = 'ok' | 'billing' | 'limited' | 'error';

export interface Ctx {
  db: FactoryDb;
  log: (msg: string) => void;
  /** Record a finished session and apply billing/usage policy. */
  afterSession: (role: string, r: AgentResult, jobId: number | null, p?: Project) => SessionVerdict;
  /** Called when the billing guard refuses before a session starts. */
  billingStop: (reason: string) => void;
}

const DEFAULT_CHARTER = 'Make the factory more visible, more trustworthy and cheaper to run.';
export const SCORECARD_NOTE = `# The v1 scorecard (npm run scorecard)
The factory is judged by how well it builds other projects. Prefer items that move a failing line below, and say in the rationale which one.`;
const DEFAULT_PROJECT_CHARTER = 'Make this project a complete, dependable, pleasant product for its users.';

/** Fields that tag an event with its project (none for the factory itself). */
export const tag = (p: Project): { project?: string } => (p.self ? {} : { project: p.name });

export function shouldPropose(db: FactoryDb, p: Project = selfProject()): { ok: boolean; reason: string } {
  if (!config.selfBacklog) return { ok: false, reason: 'self-written backlog is off (FACTORY_SELF_BACKLOG=0)' };
  if (p.paused) return { ok: false, reason: 'project is paused' };
  if (p.windDown) return { ok: false, reason: 'winding down: finishing the items it has, then pausing' };
  const streak = Number(db.getState(stateKey(p, 'proposal_streak')) ?? 0);
  if (streak >= config.proposalHaltStreak) {
    return { ok: false, reason: `halted: the last ${streak} factory-written items ended stuck or parked (reset with --reset-proposals)` };
  }
  const after = Number(db.getState(stateKey(p, 'propose_after')) ?? 0);
  if (after > Date.now()) return { ok: false, reason: `proposer found nothing worth doing; next try ${new Date(after).toLocaleString()}` };
  const today = db.countEvents('proposal', Date.now() - 24 * 3600_000, p.self ? null : p.name);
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

export function validateProposal(p: unknown, items: BacklogItem[], self = true): string[] {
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
  if (self && !x.contract!.includes('src/')) errors.push('contract names no file under src/');
  if (items.some((i) => norm(i.title) === norm(x.title!))) errors.push(`an item titled "${x.title}" already exists`);
  return errors;
}

/** Requests you add with npm run add are built before the factory's own items (default priority 100). */
export const REQUEST_PRIORITY = 10;

/**
 * An item's file. A requested item is yours (source: human) but its checks are the
 * examiner's (checks: examiner), so they're measured like a factory item's.
 */
export function itemMarkdown(id: string, p: Proposal, requested = false): string {
  const meta = requested ? `source: human\npriority: ${REQUEST_PRIORITY}\nchecks: examiner` : 'source: factory';
  return `---
id: ${id}
title: ${p.title.trim()}
${meta}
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
  passedOnMain: string[]; // tests that pass before the feature exists (they check existing behavior)
}

/** Hidden checks must load, have enough cases, and fail on a clean checkout of main. */
async function redCheck(p: Project, content: string, fileName: string): Promise<CheckValidation> {
  const dir = path.join(p.workDir, `red-${Date.now()}`);
  const scratch = makeScratch('factory-red-');
  const file = path.join(scratch, fileName);
  fs.writeFileSync(file, content);
  fs.mkdirSync(p.workDir, { recursive: true });
  await createDetachedWorktree(p.root, dir, p.main);
  try {
    // Without dependencies the checks would fail for the wrong reason.
    if (p.setup) {
      const s = await runProjectCommand(p, dir, p.setup, config.setupTimeoutMs);
      if (!s.ok) return { ok: false, reason: `the project's setup command failed on main, so the checks can't be judged:\n${s.out.slice(-1500)}`, tests: 0, fail: 0, passedOnMain: [] };
    }
    const r = await runHoldout(dir, [file], 120_000, p);
    if (r.tests < 3) return { ok: false, reason: `only ${r.tests} test case(s) ran (the file may not load). Output:\n${r.detail}`, tests: r.tests, fail: r.fail, passedOnMain: r.passed };
    if (r.ok || r.fail === 0) return { ok: false, reason: 'the checks PASS on current main, where the feature does not exist yet, so they test nothing', tests: r.tests, fail: r.fail, passedOnMain: r.passed };
    return { ok: true, reason: '', tests: r.tests, fail: r.fail, passedOnMain: r.passed };
  } finally {
    await removeDetachedWorktree(p.root, dir);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Run an examiner session in a throwaway checkout; returns the file it wrote. */
async function runExaminer(
  ctx: Ctx,
  p: Project,
  label: string,
  makePrompt: (outPath: string) => string | Promise<string>,
  outName: string,
  jobId: number | null,
  denyEdit: string[] = [],
): Promise<{ verdict: SessionVerdict | 'nofile'; content?: string; timedOut?: number }> {
  const dir = path.join(p.workDir, `${label}-${Date.now()}`);
  fs.mkdirSync(p.workDir, { recursive: true });
  await createDetachedWorktree(p.root, dir, p.main);
  try {
    const auth = await authGuard();
    if (!auth.ok) {
      ctx.billingStop(`billing guard: ${auth.reason}`);
      return { verdict: 'billing' };
    }
    const prep = await prepareWorktree(p, dir);
    if (!prep.ok) ctx.log(`[${p.name}] setup failed before the examiner session: ${prep.detail.split('\n').at(-1)}`);
    const out = `.exam/${outName}`;
    const timeoutMs = p.self ? config.plannerTimeoutMs : config.projectExaminerTimeoutMs;
    const r = await runAgent({
      db: ctx.db,
      cwd: dir,
      prompt: await makePrompt(out),
      name: `factory ${label} ${p.self ? '' : `${p.name} `}${outName}`,
      emit: (kind, data) => ctx.db.event(kind, { role: 'examiner', ...tag(p), ...(data as object) }, jobId),
      timeoutMs,
      role: { readHoldout: true, denyEdit, project: p },
      onActivity: (what) => ctx.db.setState('activity', JSON.stringify({ what, at: Date.now() })),
    });
    const verdict = ctx.afterSession('examiner', r, jobId, p);
    const file = path.join(dir, out);
    // Running out of time is the examiner's problem, not the factory's: it gets
    // another round (with this in its feedback) instead of counting as an error.
    if (r.outcome === 'timeout') {
      return { verdict: 'nofile', timedOut: timeoutMs / 60_000 };
    }
    if (verdict !== 'ok') return { verdict };
    if (!fs.existsSync(file)) return { verdict: 'nofile' };
    const content = fs.readFileSync(file, 'utf8');
    if (content.length > 120_000) return { verdict: 'nofile' };
    return { verdict: 'ok', content };
  } finally {
    await removeDetachedWorktree(p.root, dir);
  }
}

export type ProposeOutcome = 'accepted' | 'rejected' | 'skip' | 'billing' | 'limited' | 'error';

export async function proposeItem(ctx: Ctx, p: Project = selfProject()): Promise<ProposeOutcome> {
  const { db } = ctx;
  const log = (m: string) => ctx.log(p.self ? m : `[${p.name}] ${m}`);
  const items = loadBacklog(p.backlogDir, p.holdoutDir);
  const summaries: ItemSummary[] = items.map((i) => {
    const key = itemKey(p, i);
    const st = itemStatus(db, i, config.maxAttempts, key);
    const lastFail = db.jobsForItem(key).filter((j) => j.failure).at(-1)?.failure;
    return {
      id: i.id,
      title: i.title,
      status: st,
      source: i.source,
      note: st === 'stuck' || st === 'parked' ? (db.getState(`parked:${key}`) ?? lastFail ?? '').split('\n')[0].slice(0, 160) : undefined,
    };
  });
  const charter = fs.existsSync(p.charterFile) ? fs.readFileSync(p.charterFile, 'utf8') : p.self ? DEFAULT_CHARTER : DEFAULT_PROJECT_CHARTER;
  const brief = p.self ? undefined : (projectBrief(p) as unknown as ProjectBrief);

  db.setState('phase', 'proposing');
  log('proposing the next backlog item');
  const dir = path.join(p.workDir, `propose-${Date.now()}`);
  fs.mkdirSync(p.workDir, { recursive: true });
  await createDetachedWorktree(p.root, dir, p.main);
  let proposal: Proposal;
  try {
    const auth = await authGuard();
    if (!auth.ok) {
      ctx.billingStop(`billing guard: ${auth.reason}`);
      return 'billing';
    }
    const snapshot = path.join(dir, '.factory-snapshot.db');
    db.snapshot(snapshot);
    // The factory's own proposer sees the v1 scorecard, so it works on what's failing.
    let card: string | undefined;
    if (p.self) {
      try {
        card = scorecardText(await scorecard(db));
      } catch (e) {
        log(`scorecard unavailable: ${(e as Error).message}`);
      }
    }
    const request = { charter, items: summaries, snapshotDb: snapshot, ...(brief ? { project: brief } : {}), ...(card ? { scorecard: card } : {}) };
    const withCard = (t: string) => (card ? `${t}\n\n${SCORECARD_NOTE}\n${card}` : t);
    const fallback = () => (brief ? projectProposerPrompt(brief, charter, summaries, snapshot) : withCard(proposerPrompt(charter, summaries, snapshot)));
    const r = await runAgent({
      db,
      cwd: dir,
      prompt: (await enginePrompt(db, 'proposer', request, fallback)).prompt,
      name: p.self ? 'factory proposer' : `factory proposer (${p.name})`,
      emit: (kind, data) => db.event(kind, { role: 'proposer', ...tag(p), ...(data as object) }),
      timeoutMs: config.plannerTimeoutMs,
      tools: 'Read,Grep,Glob,Bash',
      jsonSchema: PROPOSAL_SCHEMA,
      role: { project: p },
      onActivity: (what) => db.setState('activity', JSON.stringify({ what, at: Date.now() })),
    });
    const verdict = ctx.afterSession('proposer', r, null, p);
    if (verdict !== 'ok') return verdict === 'limited' ? 'limited' : verdict;
    proposal = r.structured as Proposal;
  } finally {
    await removeDetachedWorktree(p.root, dir);
  }

  if (proposal?.skip === true) {
    db.event('proposal', { outcome: 'skip', rationale: proposal.rationale, ...tag(p) });
    db.setState(stateKey(p, 'propose_after'), Date.now() + 6 * 3600_000);
    log('proposer found nothing worth doing; trying again in 6 hours');
    return 'skip';
  }
  const errors = validateProposal(proposal, items, p.self);
  if (errors.length) {
    db.event('proposal', { outcome: 'invalid', errors, title: proposal?.title, ...tag(p) });
    log(`proposal rejected: ${errors.join('; ')}`);
    return 'rejected';
  }

  return (await examineAndAdd(ctx, p, items, proposal, false)).outcome;
}

/**
 * The next item id: after every backlog item and every id a proposal or request
 * has used, also dropped ones, so an id always means one item in the event log.
 */
export function freshItemId(db: FactoryDb, p: Project, items: BacklogItem[]): string {
  let max = Number(nextItemId(items)) - 1;
  const rows = db.db.prepare("select data from events where kind in ('proposal', 'request')").all() as { data: string }[];
  for (const r of rows) {
    try {
      const d = JSON.parse(r.data);
      if ((d.project ?? null) === (p.self ? null : p.name) && /^\d+$/.test(String(d.id ?? ''))) max = Math.max(max, Number(d.id));
    } catch {}
  }
  return String(max + 1).padStart(3, '0');
}

/**
 * Hidden checks for a new item (examiner, then a red check on main), then the item
 * is committed. Shared by the proposer's items and the ones you request with npm run add.
 */
export async function examineAndAdd(
  ctx: Ctx,
  p: Project,
  items: BacklogItem[],
  proposal: Proposal,
  requested: boolean,
  id = freshItemId(ctx.db, p, items),
): Promise<{ outcome: ProposeOutcome; id: string; reason?: string }> {
  const { db } = ctx;
  const log = (m: string) => ctx.log(p.self ? m : `[${p.name}] ${m}`);
  const brief = p.self ? undefined : (projectBrief(p) as unknown as ProjectBrief);
  const slug = slugify(proposal.title);
  const itemText = itemMarkdown(id, proposal, requested);
  const checksName = `${id}-${slug}.test.ts`;
  const kind = requested ? 'request' : 'proposal';
  const dropped = (reason: string, outcome: ProposeOutcome = 'rejected') => {
    // A request that errors stays queued, and takeRequest records the error.
    if (requested && outcome === 'error') return { outcome, id, reason };
    db.event(kind, { outcome: 'rejected', id, title: proposal.title, reason, ...tag(p) });
    log(`${requested ? 'request' : 'proposal'} ${id} dropped: ${reason}`);
    return { outcome, id, reason };
  };
  db.event(kind, requested
    ? { outcome: 'examining', id, title: proposal.title, ...tag(p) }
    : { outcome: 'proposed', id, title: proposal.title, rationale: proposal.rationale, ...tag(p) });
  log(`${requested ? 'your request' : 'proposed'} ${id} "${proposal.title}"; writing hidden checks`);

  db.setState('phase', 'examining');
  let feedback = '';
  let accepted: string | undefined;
  let passedOnMain: string[] = [];
  for (let round = 1; round <= 2 && !accepted; round++) {
    const res = await runExaminer(
      ctx,
      p,
      'exam',
      async (out) => {
        const fb = feedback;
        const fallback = () => (brief ? projectExaminerPrompt(brief, itemText, out) : examinerPrompt(itemText, out)) + (fb ? `\n\n# Your previous attempt was rejected\n${fb}` : '');
        return (await enginePrompt(db, 'examiner', { itemText, outPath: out, feedback: fb || undefined, ...(brief ? { project: brief } : {}) }, fallback)).prompt;
      },
      checksName,
      null,
    );
    if (res.verdict === 'billing' || res.verdict === 'limited' || res.verdict === 'error') return { outcome: res.verdict, id };
    if (res.verdict === 'nofile') {
      feedback = res.timedOut
        ? `You ran out of time (${Math.round(res.timedOut)} minutes) before writing .exam/${checksName}. Write a first, smaller version of the file early (under 400 lines), run it, then improve it. Don't set up databases or other services.`
        : `You did not write the checks to .exam/${checksName}.`;
      db.event('exam', { id, round, ok: false, reason: res.timedOut ? `examiner ran out of time (${Math.round(res.timedOut)} min)` : 'no file written', ...(requested ? { request: true } : {}), ...tag(p) });
      continue;
    }
    const v = await redCheck(p, res.content!, checksName);
    db.event('exam', { id, round, ok: v.ok, tests: v.tests, fail: v.fail, reason: v.reason.slice(0, 500), ...(requested ? { request: true } : {}), ...tag(p) });
    if (v.ok) {
      accepted = res.content;
      passedOnMain = v.passedOnMain;
    } else feedback = v.reason;
  }
  if (!accepted) return dropped('examiner could not produce valid checks');

  fs.mkdirSync(p.holdoutDir, { recursive: true });
  fs.writeFileSync(path.join(p.holdoutDir, checksName), accepted);
  writePassedOnMain(path.join(p.holdoutDir, checksName), passedOnMain);
  if (p.self) {
    const rel = `backlog/${id}-${slug}.md`;
    fs.writeFileSync(path.join(config.root, rel), itemText);
    try {
      await commitFileOnMain(config.root, rel, `Backlog ${id}: ${proposal.title} (${requested ? 'requested by you' : 'proposed by the factory'})\n\nCo-Authored-By: Claude <noreply@anthropic.com>`);
    } catch (e) {
      fs.rmSync(path.join(config.root, rel), { force: true });
      fs.rmSync(path.join(p.holdoutDir, checksName), { force: true });
      return dropped(`could not commit: ${(e as Error).message}`, 'error');
    }
  } else {
    // Other projects' backlogs live outside their repo (see project.ts).
    fs.mkdirSync(p.backlogDir, { recursive: true });
    fs.writeFileSync(path.join(p.backlogDir, `${id}-${slug}.md`), itemText);
  }
  db.event('item_added', { id, title: proposal.title, source: requested ? 'human' : 'factory', ...(requested ? { requested: true } : {}), ...tag(p) });
  log(`added backlog ${id} "${proposal.title}"`);
  return { outcome: 'accepted', id };
}

/**
 * The oldest request queued with npm run add: hidden checks, then the item.
 * Returns null when nothing is queued. A request that can't become an item
 * moves to requests/rejected/ with the reason; one stopped by billing, a usage
 * limit or an error stays queued for the next try.
 */
export async function takeRequest(ctx: Ctx): Promise<ProposeOutcome | null> {
  const next = queuedRequests()[0];
  if (!next) return null;
  if (!next.req) {
    ctx.db.event('request', { outcome: 'rejected', reason: `${path.basename(next.file)} is not a valid request file` });
    ctx.log(`request ${path.basename(next.file)} dropped: not a valid request file`);
    rejectRequest(next.file, 'not a valid request file');
    return 'rejected';
  }
  const p = selfProject();
  const items = loadBacklog(p.backlogDir, p.holdoutDir);
  const proposal: Proposal = { skip: false, title: next.req.title, goal: next.req.goal, contract: next.req.contract, rationale: next.req.rationale };
  const errors = validateProposal(proposal, items, true);
  if (errors.length) {
    ctx.db.event('request', { outcome: 'rejected', title: proposal.title, reason: errors.join('; ') });
    ctx.log(`request "${proposal.title}" dropped: ${errors.join('; ')}`);
    rejectRequest(next.file, errors.join('; '));
    return 'rejected';
  }
  // A retried request keeps the id it was given, unless an item took it meanwhile.
  const id = next.req.id && /^\d+$/.test(next.req.id) && !items.some((i) => i.id === next.req!.id) ? next.req.id : freshItemId(ctx.db, p, items);
  try {
    setRequestId(next.file, id);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; // deleted (cancelled) while the factory was reading it
    // Anything else (a full disk, no permission) is an error, so the loop backs off and stops.
    ctx.db.event('request', { outcome: 'error', id, title: proposal.title, reason: `can't update ${path.basename(next.file)}: ${(e as Error).message}` });
    ctx.log(`your request "${proposal.title}" can't be updated: ${(e as Error).message}`);
    return 'error';
  }
  const r = await examineAndAdd(ctx, p, items, proposal, true, id);
  if (r.outcome === 'accepted') finishRequest(next.file);
  else if (r.outcome === 'rejected') rejectRequest(next.file, r.reason ?? 'rejected');
  else if (r.outcome === 'error') {
    ctx.db.event('request', { outcome: 'error', id: r.id, title: proposal.title, reason: r.reason ?? 'a session ended with an error' });
    ctx.log(`your request "${proposal.title}" stays queued after an error${r.reason ? ` (${r.reason})` : ''}; to cancel it, delete ${path.relative(config.root, next.file)}`);
  }
  // An error, billing or a usage limit leaves it queued: the factory retries, pauses or stops.
  return r.outcome;
}

/**
 * One round for the examiner to strengthen a factory item's checks, given the
 * planted bugs they missed. Returns the new checks, validated (they must still
 * fail on main), or why there are none.
 */
export async function strengthenChecks(
  ctx: Ctx,
  p: Project,
  item: BacklogItem,
  builderDir: string,
  cal: Calibration,
  jobId: number,
): Promise<{ verdict: SessionVerdict | 'invalid'; content?: string; reason?: string; passedOnMain?: string[] }> {
  const checksFile = item.holdout[0];
  const current = fs.readFileSync(checksFile, 'utf8');
  const itemText = fs.readFileSync(item.file, 'utf8');
  const subject = fs.realpathSync(builderDir);
  const brief = p.self ? undefined : (projectBrief(p) as unknown as ProjectBrief);
  const res = await runExaminer(
    ctx,
    p,
    'strengthen',
    async (out) =>
      (
        await enginePrompt(
          ctx.db,
          'strengthen',
          { itemText, currentChecks: current, survivors: cal.survivors, subject, outPath: out, score: cal.score, ...(brief ? { project: brief } : {}) },
          () => (brief ? projectStrengthenPrompt(brief, itemText, current, cal.survivors, subject, out, cal.score) : strengthenPrompt(itemText, current, cal.survivors, subject, out, cal.score)),
          jobId,
        )
      ).prompt,
    path.basename(checksFile),
    jobId,
    [subject],
  );
  if (res.verdict === 'nofile') return { verdict: 'invalid', reason: 'examiner wrote no file' };
  if (res.verdict !== 'ok') return { verdict: res.verdict };
  const v = await redCheck(p, res.content!, path.basename(checksFile));
  ctx.db.event('exam', { id: item.id, round: 'strengthen', ok: v.ok, tests: v.tests, fail: v.fail, reason: v.reason.slice(0, 500), ...tag(p) }, jobId);
  if (!v.ok) return { verdict: 'invalid', reason: v.reason };
  return { verdict: 'ok', content: res.content, passedOnMain: v.passedOnMain };
}

/** Is the root checkout on main? (Proposals commit there.) */
export async function rootOnMain(): Promise<boolean> {
  return (await git(['rev-parse', '--abbrev-ref', 'HEAD'], config.root, true)) === 'main';
}

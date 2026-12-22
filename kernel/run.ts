// The factory loop. One job at a time, across every project (kernel/project.ts):
//   pick item → worktree → builder session → commit → gates → calibrate → rebase → gates → merge
// and when nothing is pending: propose an item → write its hidden checks (selfbacklog.ts)
// Projects take turns: the next job goes to the next project (after the last
// one served) that has a pending item; proposals take turns the same way.
//
//   node kernel/run.ts                    run until stopped (touch .factory/STOP to stop)
//   node kernel/run.ts --once             run at most one job or proposal, then exit
//   node kernel/run.ts --until-idle       exit when nothing is left to do
//   node kernel/run.ts --reset-proposals  resume proposing after a halt
//   node kernel/run.ts <git url>          work only on that repo (cloned and registered if new)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.ts';
import { FactoryDb } from './db.ts';
import { countedFailures, itemStatus, loadBacklog, pickNext, type BacklogItem } from './backlog.ts';
import { authGuard, runAgent, spendCap, SPEND_CAP_REASON, type AgentResult, type RateLimitInfo } from './agent.ts';
import { holdoutGate, prepareWorktree, readPassedOnMain, runGates, writePassedOnMain, type GateResult } from './gates.ts';
import { calibrate, type Calibration } from './calibrate.ts';
import { proposeItem, rootOnMain, shouldPropose, strengthenChecks, tag, takeRequest, type Ctx, type SessionVerdict } from './selfbacklog.ts';
import { queuedRequests } from './requests.ts';
import { builderPrompt, projectBuilderPrompt, type ProjectBrief } from './prompts.ts';
import { selfShare } from './scorecard.ts';
import { commitPrivate, currentBranch, syncBranch, type SyncResult } from './sync.ts';
import { conflicts, describeRole, dropClaim, machineRole, runs, writeClaim, type MachineRole } from './machine.ts';
import { allProjects, branchPrefix, itemKey, projectBrief, readProjectFile, splitKey, stateKey, writeProjectFile, type Project } from './project.ts';
import { enginePrompt, markEngineGood, maybeRollback } from './engine.ts';
import { commitAll, createWorktree, fastForwardMain, git, headSha, rebaseOnto, removeWorktree } from './git.ts';
import { createWatch } from './watch.ts';
import { resolveTarget, type Target } from './target.ts';

const argv = new Set(process.argv.slice(2));
const TARGETS = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const ONCE = argv.has('--once');
const UNTIL_IDLE = argv.has('--until-idle');
const TAKE_OVER = argv.has('--take-over');
const RESET_PROPOSALS = argv.has('--reset-proposals');

type JobOutcome = 'merged' | 'failed' | 'limited' | 'errored' | 'billing' | 'aborted';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let signalled = false; // Ctrl-C / SIGTERM: stop after the current step
const stopRequested = () => signalled || fs.existsSync(config.stopFile);

/** Sleep in short steps so a STOP file takes effect quickly. */
async function wait(ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until && !stopRequested()) await sleep(Math.min(5_000, until - Date.now()));
}

function acquireLock(): void {
  fs.mkdirSync(config.stateDir, { recursive: true });
  if (fs.existsSync(config.lockFile)) {
    const pid = Number(fs.readFileSync(config.lockFile, 'utf8'));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {}
    if (alive) {
      console.error(`factory already running (pid ${pid})`);
      process.exit(1);
    }
  }
  fs.writeFileSync(config.lockFile, String(process.pid));
}

function releaseLock(): void {
  try {
    if (fs.readFileSync(config.lockFile, 'utf8') === String(process.pid)) fs.unlinkSync(config.lockFile);
  } catch {}
}

function log(msg: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)}  ${msg}`);
}

class Factory {
  db: FactoryDb;
  consecutiveErrors = 0;
  claimed = false;

  constructor(target?: Target) {
    this.db = new FactoryDb(config.dbPath);
    // A repo named on the command line replaces this machine's role for the run.
    if (target) this.role = { ...this.role, self: target.self, projects: target.self ? [] : [target.name], configured: true };
  }

  setPhase(phase: string): void {
    this.db.setState('phase', phase);
  }

  /** Jobs left 'running' by a crash or kill are marked aborted and cleaned up. */
  async recover(): Promise<void> {
    const projects = allProjects();
    for (const j of this.db.jobs().filter((j) => j.status === 'running')) {
      this.db.updateJob(j.id, { status: 'aborted', ended_at: Date.now(), failure: 'factory stopped mid-job' });
      this.db.event('job_end', { status: 'aborted', reason: 'recovered after restart' }, j.id);
      const p = projects.find((x) => x.name === splitKey(j.item_id).project);
      if (j.branch && p) await removeWorktree(p.root, path.join(p.workDir, `job-${j.id}`), j.branch);
    }
  }

  role: MachineRole = machineRole();

  /**
   * The projects this machine runs (its role), re-read each round so
   * `project add` takes effect without a restart.
   */
  projects(): Project[] {
    return this.registered().filter((p) => runs(this.role, p.name, p.self));
  }

  /** Every project, including ones other machines run. */
  registered(): Project[] {
    return allProjects((name, e) => {
      if (!runs(this.role, name, false)) return; // another machine's project; its checkout may not be here
      const key = `bad_project:${name}`;
      if (this.db.getState(key) !== e.message) {
        this.db.setState(key, e.message);
        log(`project ${name} skipped: ${e.message}`);
      }
    });
  }

  /**
   * Items whose merge commit is on a project's main, from any machine (job
   * history is per machine), are recorded as merged:<key> so they count as done.
   * The factory's own merges end their subject with "(backlog <id>)"; other
   * projects' carry a "Factory-Item: <name>:<id>" trailer. Both carry a
   * "Factory-Job:" trailer, so a human commit mentioning an item doesn't count.
   */
  async noteMerges(projects: Project[]): Promise<void> {
    for (const p of projects) {
      const grep = p.self ? '(backlog ' : 'Factory-Item: ';
      let out: string;
      try {
        out = await git(['log', '-F', `--grep=${grep}`, '--format=%x01%B', p.main, '--'], p.root);
      } catch (e) {
        log(`[${p.name}] can't read ${p.main}'s history to find finished items: ${(e as Error).message}`);
        continue;
      }
      for (const msg of out.split('\x01')) {
        if (!/^Factory-Job: \d+\s*$/m.test(msg)) continue;
        const key = p.self ? /\(backlog ([\w-]+)\)\s*$/.exec(msg.split('\n')[0])?.[1] : /^Factory-Item: (\S+)\s*$/m.exec(msg)?.[1];
        if (!key || (!p.self && !key.startsWith(`${p.name}:`)) || this.db.getState(`merged:${key}`)) continue;
        this.db.setState(`merged:${key}`, '1');
        if (!this.db.jobsForItem(key).some((j) => j.status === 'merged')) log(`item ${key} is already merged on ${p.main} (another machine's work); skipping it`);
      }
    }
  }

  /** Projects winding down that have nothing left to build are paused. */
  windDown(projects: Project[]): void {
    for (const p of projects.filter((x) => !x.self && x.windDown && !x.paused)) {
      let pending: BacklogItem | undefined;
      try {
        pending = pickNext(this.db, loadBacklog(p.backlogDir, p.holdoutDir), config.maxAttempts, (i) => itemKey(p, i));
      } catch {}
      if (pending) continue;
      const f = readProjectFile(p.name);
      delete f.wind_down;
      writeProjectFile({ ...f, paused: true });
      p.paused = true;
      this.db.event('project_paused', { project: p.name, reason: 'wound down: no items left' });
      log(`[${p.name}] wound down: its items are done, so it is paused (npm run project -- resume ${p.name})`);
    }
  }

  /** Pause when a subscription window is past the configured share. */
  applyHeadroom(info?: RateLimitInfo): void {
    if (!info) return;
    this.db.setState('usage', JSON.stringify({ ...info, seen_at: Date.now() }));
    let pauseUntil = 0;
    let reason = '';
    for (const [name, w] of Object.entries(info.unifiedWindows ?? {})) {
      if ((w.utilization ?? 0) >= config.maxUtilization && w.resetsAt) {
        if (w.resetsAt * 1000 > pauseUntil) {
          pauseUntil = w.resetsAt * 1000;
          reason = `${name} window at ${Math.round((w.utilization ?? 0) * 100)}%`;
        }
      }
    }
    if (pauseUntil > Date.now()) this.pause(pauseUntil, `headroom: ${reason} (limit ${config.maxUtilization * 100}%)`);
  }

  pause(until: number, reason: string): void {
    this.db.setState('paused_until', until);
    this.db.setState('paused_reason', reason);
    this.db.event('pause', { until, reason });
    log(`paused until ${new Date(until).toLocaleString()} – ${reason}`);
  }

  hardStop(reason: string): void {
    fs.writeFileSync(config.stopFile, `${new Date().toISOString()} ${reason}\n`);
    this.db.event('hard_stop', { reason });
    log(`STOPPED: ${reason}`);
  }

  /** Bookkeeping and billing/usage policy for proposer and examiner sessions. */
  afterSession(role: string, r: AgentResult, jobId: number | null, p?: Project): SessionVerdict {
    this.db.event('agent_result', { role, outcome: r.outcome, reason: r.reason, cost_usd: r.costUsd, api_key: r.apiKey, turns: r.turns, model: r.model, ...(p ? tag(p) : {}) }, jobId);
    this.applyHeadroom(r.rateLimit);
    if (r.outcome === 'billing') {
      this.hardStop(`billing guard: ${r.reason}`);
      return 'billing';
    }
    if (r.outcome === 'usage_limit') {
      this.pause(r.resetsAt && r.resetsAt > Date.now() ? r.resetsAt + 60_000 : Date.now() + config.limitFallbackWaitMs, r.pauseReason ?? 'usage limit reached');
      return 'limited';
    }
    if (r.outcome !== 'done') log(`${role} session ${r.outcome}: ${r.reason ?? ''}`);
    return r.outcome === 'done' ? 'ok' : 'error';
  }

  ctx(): Ctx {
    return {
      db: this.db,
      log,
      afterSession: (role, r, jobId, p) => this.afterSession(role, r, jobId, p),
      billingStop: (reason) => this.hardStop(reason),
    };
  }

  /** Plant bugs in the build and count how many the hidden checks catch. */
  async measure(p: Project, item: BacklogItem, dir: string, jobId: number, shown?: Calibration): Promise<Calibration> {
    // After strengthening, measure on bugs the examiner wasn't shown (a different sample).
    const cal = await calibrate(dir, item.holdout, {
      max: config.mutantsPerJob,
      seed: shown ? jobId + 1 : jobId,
      base: p.main,
      self: p.self,
      exclude: shown?.plantedKeys,
    });
    // Tests that passed on main are skipped in later regression runs, unless they caught a bug
    // planted in this job's code: then they test the item's change, not older behavior (a new
    // command's error path also "passes" on main, where the command doesn't exist yet).
    for (const f of item.holdout) writePassedOnMain(f, readPassedOnMain(f).filter((n) => !cal.catchers.includes(n)));
    this.db.event(
      'calibration',
      { item: itemKey(p, item), source: item.source, score: cal.score, killed: cal.killed, total: cal.total, baselineOk: cal.baselineOk, ms: cal.ms, survivors: cal.survivors.slice(0, 15), ...(shown ? { after: 'strengthen', fresh: cal.fresh } : {}), ...tag(p) },
      jobId,
    );
    log(`  calibration: hidden checks caught ${cal.killed}/${cal.total} planted bugs (${Math.round(cal.score * 100)}%)`);
    return cal;
  }

  /** Count factory-written items that end stuck or parked; reset on a merge. */
  updateStreak(p: Project, item: BacklogItem): void {
    if (item.source !== 'factory') return;
    const key = itemKey(p, item);
    const streakKey = stateKey(p, 'proposal_streak');
    const st = itemStatus(this.db, item, config.maxAttempts, key);
    if (st === 'done') {
      this.db.setState(streakKey, 0);
      this.db.setState(stateKey(p, 'proposal_streak_reset'), Date.now());
    }
    else if ((st === 'stuck' || st === 'parked') && !this.db.getState(`streak_counted:${key}`)) {
      this.db.setState(`streak_counted:${key}`, 1);
      const n = Number(this.db.getState(streakKey) ?? 0) + 1;
      this.db.setState(streakKey, n);
      this.db.event('proposal_streak', { item: key, status: st, streak: n, ...tag(p) });
    }
  }

  async runJob(p: Project, item: BacklogItem): Promise<JobOutcome> {
    const db = this.db;
    const key = itemKey(p, item);
    // The attempt number counts every failure (metrics treat attempt 1 as the first try);
    // after a retry, the builder isn't told about failures from before it.
    const attempt = db.jobsForItem(key).filter((j) => j.status === 'failed').length + 1;
    const lastFailure = countedFailures(db, key).at(-1)?.failure ?? undefined;
    const jobId = db.createJob(key, attempt);
    const prefix = branchPrefix(p);
    const branch = `${prefix}job/${jobId}-${item.slug}`;
    const dir = path.join(p.workDir, `job-${jobId}`);
    db.updateJob(jobId, { branch });
    const ev = (kind: string, data: unknown = {}) => db.event(kind, data, jobId);
    const phase = (p: string) => {
      db.updateJob(jobId, { phase: p });
      this.setPhase(p);
      ev('phase', { phase: p });
    };
    const end = (status: 'merged' | 'failed' | 'limited' | 'errored' | 'aborted', fields: Record<string, unknown> = {}) => {
      db.updateJob(jobId, { status, ended_at: Date.now(), ...fields });
      ev('job_end', { status, ...fields });
      log(`job ${jobId} ${status}${fields.failure ? ': ' + String(fields.failure).split('\n')[0] : ''}`);
    };

    ev('job_start', { item: key, title: item.title, attempt, ...tag(p) });
    log(`job ${jobId}: ${p.self ? '' : `[${p.name}] `}item ${item.id} "${item.title}" attempt ${attempt}/${config.maxAttempts}`);
    let keepAs: string | undefined;
    const keep = (kind: string) => `${prefix}${kind}/job-${jobId}`;
    try {
      phase('setup');
      fs.mkdirSync(p.workDir, { recursive: true });
      await createWorktree(p.root, dir, branch, p.main);

      const auth = await authGuard();
      if (!auth.ok) {
        end('aborted', { failure: `billing guard: ${auth.reason}` });
        this.hardStop(`billing guard: ${auth.reason}`);
        return 'billing';
      }

      let setupMade: string[] = [];
      if (!p.self && p.setup) {
        phase('preparing');
        const prep = await prepareWorktree(p, dir);
        setupMade = prep.created;
        ev('prepare', { ok: prep.ok, detail: prep.detail.slice(0, 1500), ...tag(p) });
        if (!prep.ok) log(`  [${p.name}] setup failed before the build; the builder will see it`);
      }
      phase('building');
      const brief = p.self ? undefined : (projectBrief(p) as unknown as ProjectBrief);
      const bp = await enginePrompt(
        db,
        'builder',
        { item: { id: item.id, title: item.title, body: item.body, source: item.source }, attempt, previousFailure: lastFailure, ...(brief ? { project: brief } : {}) },
        () => (brief ? projectBuilderPrompt(brief, item, lastFailure) : builderPrompt(item, lastFailure)),
        jobId,
      );
      if (bp.source === 'fallback') log(`engine unavailable (${bp.error}); using built-in prompt`);
      const r = await runAgent({
        db,
        cwd: dir,
        prompt: bp.prompt,
        name: `factory job ${jobId} (${key})`,
        role: { project: p },
        emit: (kind, data) => {
          ev(kind, data);
          if (kind === 'rate_limit') db.setState('usage', JSON.stringify({ ...(data as object), seen_at: Date.now() }));
        },
        onActivity: (what) => db.setState('activity', JSON.stringify({ what, at: Date.now() })),
      });
      db.updateJob(jobId, {
        cost_usd: r.costUsd,
        turns: r.turns,
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        summary: r.text.slice(0, 4000),
      });
      ev('agent_result', { role: 'builder', outcome: r.outcome, reason: r.reason, cost_usd: r.costUsd, api_key: r.apiKey, turns: r.turns, model: r.model, ...tag(p) });
      this.applyHeadroom(r.rateLimit);

      if (r.outcome === 'billing') {
        end('aborted', { failure: `billing guard: ${r.reason}` });
        this.hardStop(`billing guard: ${r.reason}`);
        return 'billing';
      }
      if (r.outcome === 'usage_limit') {
        // Not the builder's fault: doesn't count as an attempt, never marked done.
        end('limited', { failure: r.reason });
        this.pause(r.resetsAt && r.resetsAt > Date.now() ? r.resetsAt + 60_000 : Date.now() + config.limitFallbackWaitMs, r.pauseReason ?? 'usage limit reached');
        return 'limited';
      }
      if (r.outcome === 'error') {
        end('errored', { failure: r.reason });
        return 'errored';
      }
      if (r.outcome === 'timeout') {
        keepAs = keep('failed');
        await commitAll(dir, `factory job ${jobId} (timed out): ${item.title}`, setupMade);
        end('failed', { failure: r.reason });
        return 'failed';
      }

      phase('committing');
      const changed = await commitAll(
        dir,
        `${item.title}${p.self ? ` (backlog ${item.id})` : ''}\n\nFactory-Job: ${jobId}${p.self ? '' : `\nFactory-Item: ${key}`}\nCo-Authored-By: Claude${r.model ? ` (${r.model})` : ''} <noreply@anthropic.com>`,
        setupMade,
      );
      if (!changed) {
        end('failed', { failure: 'the builder finished without changing any files' });
        return 'failed';
      }

      const verify = async (label: string): Promise<GateResult | undefined> => {
        phase(label);
        const done = loadBacklog(p.backlogDir, p.holdoutDir).filter(
          (i) => i.id !== item.id && itemStatus(db, i, config.maxAttempts, itemKey(p, i)) === 'done',
        );
        const results = await runGates(
          dir,
          item,
          (g) => {
            ev('gate', { gate: g.gate, ok: g.ok, ms: g.ms, detail: g.detail.slice(0, 2000) });
            log(`  gate ${g.gate}: ${g.ok ? 'pass' : 'FAIL'} (${g.ms} ms)`);
          },
          done,
          p,
        );
        return results.find((g) => !g.ok);
      };

      const failed = await verify('verifying');
      if (failed) {
        keepAs = keep('failed');
        end('failed', { failure: `gate "${failed.gate}" failed:\n${failed.detail}` });
        return 'failed';
      }

      // How strong are the hidden checks? Factory-written items must earn the merge.
      if (item.holdout.length) {
        phase('calibrating');
        let cal = await this.measure(p, item, dir, jobId);
        if (!cal.baselineOk) {
          keepAs = keep('failed');
          end('failed', { failure: 'hidden checks passed once and then failed on the same code (flaky checks or flaky code)' });
          return 'failed';
        }
        if (item.examinerChecks && cal.score < config.minKillRate) {
          phase('strengthening');
          const st = await strengthenChecks(this.ctx(), p, item, dir, cal, jobId);
          if (st.verdict === 'billing') {
            end('aborted', { failure: 'billing guard' });
            return 'billing';
          }
          if (st.verdict === 'limited') {
            end('limited', { failure: 'usage limit while strengthening checks' });
            return 'limited';
          }
          let reused = false;
          if (st.verdict === 'ok') {
            // The list of tests that passed on main only ever shrinks: a test the old checks
            // had (or the first measurement found catching bugs) never comes back onto it.
            const before = readPassedOnMain(item.holdout[0]);
            fs.writeFileSync(item.holdout[0], st.content!);
            writePassedOnMain(item.holdout[0], (st.passedOnMain ?? []).filter((n) => before.includes(n) && !cal.catchers.includes(n)));
            const g = await holdoutGate(dir, item, p);
            ev('gate', { gate: 'holdout', ok: g.ok, ms: g.ms, detail: g.detail.slice(0, 2000), after: 'strengthen' });
            if (!g.ok) {
              keepAs = keep('failed');
              end('failed', { failure: `gate "holdout" failed (strengthened checks):\n${g.detail}` });
              return 'failed';
            }
            const first = cal;
            cal = await this.measure(p, item, dir, jobId, cal);
            // Too few bugs left that weren't planted before, so the score reuses ones the examiner
            // was shown. If the first run planted every possible bug, that's a full census (the
            // checks now catch all of them), not a sample they could be tuned to. If it was a
            // sample, the score can't lift the item over the bar: a person decides.
            reused = !cal.fresh && !first.census;
          }
          if (cal.score < config.minKillRate || reused) {
            const why = reused
              ? `the change was too small to measure the strengthened checks on new planted bugs (they scored ${Math.round(cal.score * 100)}% on bugs the examiner had seen)`
              : `hidden checks catch only ${Math.round(cal.score * 100)}% of planted bugs (need ${Math.round(config.minKillRate * 100)}%)`;
            const reason = `${why}${st.reason ? `; ${st.reason.split('\n')[0]}` : ''}`;
            db.setState(`parked:${key}`, reason);
            keepAs = keep('unverified');
            ev('item_parked', { item: key, reason, ...tag(p) });
            end('aborted', { failure: `parked: ${reason}` });
            return 'aborted';
          }
        }
      }

      phase('merging');
      const before = await headSha(dir);
      if (!(await rebaseOnto(dir, p.main))) {
        keepAs = keep('failed');
        end('failed', { failure: `could not rebase onto ${p.main} (conflict with newer work)` });
        return 'failed';
      }
      if ((await headSha(dir)) !== before) {
        const again = await verify('reverifying');
        if (again) {
          keepAs = keep('failed');
          end('failed', { failure: `after rebasing onto ${p.main}, gate "${again.gate}" failed:\n${again.detail}` });
          return 'failed';
        }
      }
      const merged = await fastForwardMain(p.root, branch, p.main);
      if (!merged.ok) {
        // Usually uncommitted edits in the main checkout. Not the builder's fault.
        keepAs = keep('unmerged');
        end('aborted', { failure: `could not fast-forward ${p.main}: ${merged.error}` });
        if (p.self) this.pause(Date.now() + 15 * 60_000, 'main checkout blocked the merge (uncommitted changes?)');
        else {
          // Only this project waits; the others carry on.
          db.setState(stateKey(p, 'blocked_until'), Date.now() + 15 * 60_000);
          log(`[${p.name}] its checkout blocked the merge (uncommitted changes in ${p.root}?); trying again in 15 min`);
        }
        return 'aborted';
      }
      const sha = await headSha(p.root, p.main);
      end('merged', { commit_sha: sha });
      ev('merge', { sha, item: key, ...tag(p) });
      markEngineGood(db, jobId);
      return 'merged';
    } catch (e) {
      end('errored', { failure: `factory error: ${(e as Error).stack ?? e}` });
      return 'errored';
    } finally {
      await removeWorktree(p.root, dir, branch, keepAs).catch(() => {});
    }
  }

  /** Next project (after the last one served) with a pending item. */
  nextJob(projects: Project[]): { p: Project; item: BacklogItem } | undefined {
    const ordered = this.rotate(projects, 'last_job_project');
    for (const p of ordered) {
      if (p.paused || Number(this.db.getState(stateKey(p, 'blocked_until')) ?? 0) > Date.now()) continue;
      let item: BacklogItem | undefined;
      try {
        item = pickNext(this.db, loadBacklog(p.backlogDir, p.holdoutDir), config.maxAttempts, (i) => itemKey(p, i));
      } catch (e) {
        log(`${p.name}: can't read backlog: ${(e as Error).message}`);
      }
      if (item) return { p, item };
    }
    return undefined;
  }

  /** Could any of these projects propose right now? */
  anyProposer(projects: Project[]): boolean {
    return projects.some((p) => shouldPropose(this.db, p).ok);
  }

  /**
   * Pull and push every repo that has an origin: the private repo (after
   * committing hidden checks and project files), the factory, and projects with
   * "push": true. Diverged history pauses the factory (or just that project).
   */
  async sync(projects: Project[]): Promise<void> {
    if (!config.sync) return;
    const db = this.db;
    const report = (repo: string, r: SyncResult) => {
      if (r.state === 'none' || r.state === 'same') return;
      db.event('sync', { repo, state: r.state, detail: r.detail });
      log(`sync ${repo}: ${r.detail}`);
    };
    try {
      const pb = await currentBranch(config.privateDir);
      if (pb) {
        await commitPrivate(config.privateDir, `Factory state from ${os.hostname().split('.')[0]}`);
        const r = await syncBranch(config.privateDir, pb, { push: true, rebase: true });
        report('private', r);
        if (r.state === 'diverged') return this.pause(Date.now() + 30 * 60_000, `private repo: ${r.detail}`);
      }
      const before = await git(['rev-parse', 'main:kernel'], config.root, true);
      const r = await syncBranch(config.root, 'main', { push: true });
      report('factory', r);
      if (r.state === 'diverged') return this.pause(Date.now() + 30 * 60_000, `factory repo: ${r.detail}`);
      if (r.state === 'pulled' && (await git(['rev-parse', 'main:kernel'], config.root, true)) !== before) {
        db.event('sync', { repo: 'factory', state: 'kernel_changed', detail: 'kernel/ changed upstream; restart the factory to run the new kernel' });
        log('kernel/ changed upstream; restart the factory to run the new kernel');
      }
      for (const p of projects.filter((x) => !x.self && x.push && !x.paused)) {
        const pr = await syncBranch(p.root, p.main, { push: true });
        report(p.name, pr);
        if (pr.state === 'diverged') db.setState(stateKey(p, 'blocked_until'), Date.now() + 30 * 60_000);
      }
    } catch (e) {
      log(`sync error: ${(e as Error).message}`);
    }
  }

  /** Projects starting after the one named in state `key`. */
  rotate(projects: Project[], key: string): Project[] {
    const last = this.db.getState(key);
    const i = projects.findIndex((p) => p.name === last);
    return i < 0 ? projects : [...projects.slice(i + 1), ...projects.slice(0, i + 1)];
  }

  async loop(): Promise<void> {
    const db = this.db;
    const heartbeat = setInterval(() => db.setState('heartbeat', Date.now()), 5_000);
    db.setState('heartbeat', Date.now());
    db.setState('pid', process.pid);
    db.event('factory_start', { pid: process.pid, once: ONCE, untilIdle: UNTIL_IDLE });
    let idleLogged = false;
    let stopReason = 'finished';
    try {
      if (RESET_PROPOSALS) {
        for (const p of this.projects()) {
          db.setState(stateKey(p, 'proposal_streak'), 0);
          db.setState(stateKey(p, 'proposal_streak_reset'), Date.now());
          db.setState(stateKey(p, 'propose_after'), null);
        }
        db.event('proposals_reset', {});
      }
      await this.recover();
      const auth = await authGuard();
      if (!auth.ok) {
        stopReason = `billing guard: ${auth.reason}`;
        this.hardStop(stopReason);
        return;
      }
      // Machine roles: refuse to work on what another machine has claimed.
      await this.sync(this.projects());
      const names = this.registered().filter((p) => !p.self).map((p) => p.name);
      const clash = conflicts(this.role, names);
      if (clash.length && TAKE_OVER) {
        for (const c of clash) {
          dropClaim(c.machine);
          log(`took over from ${c.machine}: ${c.what.join(', ')}`);
        }
      } else if (clash.length) {
        stopReason = 'another machine has claimed this work';
        for (const c of clash) {
          log(`machine ${c.machine} (${c.host}, since ${c.since}) already runs: ${c.what.join(', ')}`);
        }
        log(`change ${config.machineFile} so the machines don't overlap; if ${clash.map((c) => c.machine).join(', ')} isn't really running, start with --take-over`);
        this.claimed = false;
        process.exitCode = 1;
        return;
      }
      this.claimed = writeClaim(this.role, true);
      if (this.claimed) await this.sync(this.projects());
      const mine = this.projects();
      log(`factory up (plan: ${auth.plan}, pid ${process.pid}) on ${describeRole(this.role)}; projects: ${mine.map((p) => p.name + (p.paused ? ' (paused)' : p.windDown ? ' (winding down)' : '')).join(', ') || 'none'}`);

      while (true) {
        if (stopRequested()) {
          stopReason = signalled ? 'signal' : 'STOP file';
          break;
        }
        // A spend-cap pause lifts as soon as the cap is no longer reached (a restart with a higher cap).
        if ((db.getState('paused_reason') ?? '').startsWith(SPEND_CAP_REASON) && !spendCap(db)) {
          db.setState('paused_until', null);
          db.setState('paused_reason', null);
          log(`spend cap not reached ($${config.maxUsdPerDay}/day); resuming`);
        }
        const cap = spendCap(db);
        if (cap && Number(db.getState('paused_until') ?? 0) < cap.until) this.pause(cap.until, cap.reason);
        const pausedUntil = Number(db.getState('paused_until') ?? 0);
        if (pausedUntil > Date.now()) {
          if (ONCE || UNTIL_IDLE) {
            stopReason = 'paused';
            break;
          }
          this.setPhase('paused');
          await wait(Math.min(pausedUntil - Date.now(), 60_000));
          continue;
        }
        await this.sync(this.projects());
        const all = this.projects();
        await this.noteMerges(all);
        this.windDown(all);
        if (Number(db.getState('paused_until') ?? 0) > Date.now()) continue;
        // The 20% rule: while another project is active, the factory's own
        // work waits once its share of the week's usage reaches the cap. It
        // still runs when no other project has anything it can do.
        const share = selfShare(db);
        const held = share.share >= share.cap && all.some((p) => !p.self && !p.paused);
        if (held !== (db.getState('self_held') === '1')) {
          db.setState('self_held', held ? '1' : '0');
          db.event('self_share', { share: share.share, cap: share.cap, held });
          log(held
            ? `factory's own work waits: it used ${Math.round(share.share * 100)}% of this week's usage (cap ${Math.round(share.cap * 100)}%)`
            : `factory's own work resumes (${Math.round(share.share * 100)}% of this week's usage)`);
        }
        // Items you asked for with npm run add come first: hidden checks, then into the backlog.
        // They're committed to main in the root checkout, like proposals.
        if (queuedRequests().length && all.some((p) => p.self)) {
          if (await rootOnMain()) {
            idleLogged = false;
            const o = await takeRequest(this.ctx());
            if (o === 'billing') {
              stopReason = 'billing guard';
              break;
            }
            if (o === 'error') {
              this.consecutiveErrors++;
              if (this.consecutiveErrors >= config.maxConsecutiveErrors) {
                // Requests come before jobs, so one that keeps failing blocks everything: say which.
                const q = queuedRequests()[0];
                stopReason = `${this.consecutiveErrors} errors in a row${q ? `, while taking your request "${q.req?.title ?? path.basename(q.file)}" (to cancel it, delete ${path.relative(config.root, q.file)})` : ''}`;
                this.hardStop(stopReason);
                break;
              }
              if (!ONCE) await wait(60_000 * this.consecutiveErrors);
            } else this.consecutiveErrors = 0;
            if (ONCE) {
              stopReason = 'took one request (--once)';
              break;
            }
            continue;
          }
          if (db.getState('request_wait') !== 'root') {
            db.setState('request_wait', 'root');
            log('a queued request waits: the root checkout is not on main (requests are committed there)');
          }
        } else if (db.getState('request_wait')) db.setState('request_wait', null);
        const preferred = held ? all.filter((p) => !p.self) : all;
        let projects = preferred;
        let next = this.nextJob(preferred);
        if (!next && held && !this.anyProposer(preferred)) {
          projects = all;
          next = this.nextJob(all);
        }
        if (!next) {
          // Nothing to build anywhere: the next project (in turn) that may propose does.
          const reasons: string[] = [];
          let proposer: Project | undefined;
          for (const p of this.rotate(projects, 'last_proposal_project')) {
            const can = shouldPropose(db, p);
            if (can.ok && p.self && !(await rootOnMain())) {
              can.ok = false;
              can.reason = 'root checkout is not on main (proposals are committed there)';
            }
            if (can.ok) {
              proposer = p;
              break;
            }
            reasons.push(projects.length > 1 ? `${p.name}: ${can.reason}` : can.reason);
          }
          const can = { ok: !!proposer, reason: reasons.join('; ') };
          if (proposer) {
            idleLogged = false;
            db.setState('last_proposal_project', proposer.name);
            const o = await proposeItem(this.ctx(), proposer);
            if (o === 'billing') {
              stopReason = 'billing guard';
              break;
            }
            if (o === 'error') {
              this.consecutiveErrors++;
              if (this.consecutiveErrors >= config.maxConsecutiveErrors) {
                stopReason = `${this.consecutiveErrors} errors in a row`;
                this.hardStop(stopReason);
                break;
              }
              await wait(60_000 * this.consecutiveErrors);
            } else this.consecutiveErrors = 0;
            if (ONCE) {
              stopReason = 'ran one proposal (--once)';
              break;
            }
            continue;
          }
          if (ONCE || UNTIL_IDLE) {
            stopReason = `nothing to do${can.reason ? ` (${can.reason})` : ''}`;
            break;
          }
          this.setPhase('idle');
          if (!idleLogged) {
            db.event('idle', { reason: can.reason });
            log(`backlog empty; waiting for new items (${can.reason})`);
            idleLogged = true;
          }
          await wait(config.idlePollMs);
          continue;
        }
        idleLogged = false;
        db.setState('last_job_project', next.p.name);
        const outcome = await this.runJob(next.p, next.item);
        if (outcome === 'failed') {
          const rolled = await maybeRollback(db);
          if (rolled) log(`engine rolled back: ${rolled}`);
        }
        this.updateStreak(next.p, next.item);
        if (outcome === 'billing') {
          stopReason = 'billing guard';
          break;
        }
        if (outcome === 'errored') {
          this.consecutiveErrors++;
          if (this.consecutiveErrors >= config.maxConsecutiveErrors) {
            stopReason = `${this.consecutiveErrors} errors in a row`;
            this.hardStop(stopReason);
            break;
          }
          await wait(60_000 * this.consecutiveErrors);
        } else {
          this.consecutiveErrors = 0;
        }
        if (ONCE) {
          stopReason = 'ran one job (--once)';
          break;
        }
      }
    } finally {
      if (this.claimed) writeClaim(this.role, false);
      await this.sync(this.projects()); // push the last merge (and the released claim)
      clearInterval(heartbeat);
      this.setPhase('stopped');
      db.setState('heartbeat', null);
      db.event('factory_stop', { reason: stopReason });
      log(`factory stopped: ${stopReason}`);
      db.close();
    }
  }
}

async function main(): Promise<void> {
  // The factory merges into main, so the repo must have a main branch with a commit.
  await git(['rev-parse', '--verify', 'main'], config.root).catch(() => {
    console.error('this repo needs a "main" branch with at least one commit');
    process.exit(1);
  });
  if (fs.existsSync(config.stopFile)) {
    console.error(`factory is stopped: ${fs.readFileSync(config.stopFile, 'utf8').trim()}`);
    console.error(`remove ${path.relative(process.cwd(), config.stopFile)} to start it again`);
    process.exit(1);
  }
  if (!(Number.isInteger(config.linePort) && config.linePort >= 0 && config.linePort <= 65535)) {
    console.error(`FACTORY_LINE_PORT must be a port number (0 turns the page off), not "${process.env.FACTORY_LINE_PORT}"`);
    process.exit(1);
  }
  if (TARGETS.length > 1) {
    console.error(`one repository at a time, not ${TARGETS.length}: ${TARGETS.join(' ')}`);
    process.exit(1);
  }
  acquireLock();
  let target: Target | undefined;
  if (TARGETS[0]) {
    try {
      // Registrations come from the private repo: get other machines' first.
      const pb = config.sync ? await currentBranch(config.privateDir) : null;
      if (pb) {
        await commitPrivate(config.privateDir, `Factory state from ${os.hostname().split('.')[0]}`);
        const r = await syncBranch(config.privateDir, pb, { push: true, rebase: true });
        // Diverged: registering here could conflict with another machine's. Offline: go on, as the loop does.
        if (r.state === 'diverged') throw new Error(`private repo: ${r.detail}`);
        if (r.state === 'error') log(`sync private: ${r.detail}`);
      }
      target = await resolveTarget(TARGETS[0], log); // registering a new repo exits on failure
    } catch (e) {
      console.error((e as Error).message);
      releaseLock();
      process.exit(1);
    }
    log(`working only on ${target.self ? 'the factory itself' : target.name} (${TARGETS[0]})`);
  }
  const onSignal = () => {
    if (signalled) process.exit(130); // second Ctrl-C: leave now (next start cleans up)
    signalled = true;
    log('stopping after the current step (Ctrl-C again to quit now)');
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  // The read-only factory line page runs alongside; without it the factory still runs.
  const line = config.linePort ? createWatch() : undefined;
  line?.on('error', (e) => log(`factory line page not started: ${e.message}`));
  line?.listen(config.linePort, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${config.linePort}`;
    log(`factory line at ${url}`);
    // Started by hand in a terminal: open it in the browser (not for tests or background runs).
    if (process.stdout.isTTY && process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  });
  try {
    await new Factory(target).loop();
  } finally {
    line?.close();
    releaseLock();
  }
}

await main();

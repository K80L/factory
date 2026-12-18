// The factory loop. One job at a time:
//   pick item → worktree → builder session → commit → gates → calibrate → rebase → gates → merge
// and when nothing is pending: propose an item → write its hidden checks (selfbacklog.ts)
//
//   node kernel/run.ts                    run until stopped (touch .factory/STOP to stop)
//   node kernel/run.ts --once             run at most one job or proposal, then exit
//   node kernel/run.ts --until-idle       exit when nothing is left to do
//   node kernel/run.ts --reset-proposals  resume proposing after a halt
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { FactoryDb } from './db.ts';
import { itemStatus, loadBacklog, pickNext, type BacklogItem } from './backlog.ts';
import { authGuard, runAgent, type AgentResult, type RateLimitInfo } from './agent.ts';
import { holdoutGate, runGates, type GateResult } from './gates.ts';
import { calibrate, type Calibration } from './calibrate.ts';
import { proposeItem, rootOnMain, shouldPropose, strengthenChecks, type Ctx, type SessionVerdict } from './selfbacklog.ts';
import { builderPrompt } from './prompts.ts';
import { enginePrompt, markEngineGood, maybeRollback } from './engine.ts';
import { commitAll, createWorktree, fastForwardMain, git, headSha, rebaseOnto, removeWorktree } from './git.ts';

const argv = new Set(process.argv.slice(2));
const ONCE = argv.has('--once');
const UNTIL_IDLE = argv.has('--until-idle');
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

  constructor() {
    this.db = new FactoryDb(config.dbPath);
  }

  setPhase(phase: string): void {
    this.db.setState('phase', phase);
  }

  /** Jobs left 'running' by a crash or kill are marked aborted and cleaned up. */
  async recover(): Promise<void> {
    for (const j of this.db.jobs().filter((j) => j.status === 'running')) {
      this.db.updateJob(j.id, { status: 'aborted', ended_at: Date.now(), failure: 'factory stopped mid-job' });
      this.db.event('job_end', { status: 'aborted', reason: 'recovered after restart' }, j.id);
      if (j.branch) await removeWorktree(config.root, path.join(config.workDir, `job-${j.id}`), j.branch);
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
  afterSession(role: string, r: AgentResult, jobId: number | null): SessionVerdict {
    this.db.event('agent_result', { role, outcome: r.outcome, reason: r.reason, cost_usd: r.costUsd, turns: r.turns, model: r.model }, jobId);
    this.applyHeadroom(r.rateLimit);
    if (r.outcome === 'billing') {
      this.hardStop(`billing guard: ${r.reason}`);
      return 'billing';
    }
    if (r.outcome === 'usage_limit') {
      this.pause(r.resetsAt && r.resetsAt > Date.now() ? r.resetsAt + 60_000 : Date.now() + config.limitFallbackWaitMs, 'usage limit reached');
      return 'limited';
    }
    if (r.outcome !== 'done') log(`${role} session ${r.outcome}: ${r.reason ?? ''}`);
    return r.outcome === 'done' ? 'ok' : 'error';
  }

  ctx(): Ctx {
    return {
      db: this.db,
      log,
      afterSession: (role, r, jobId) => this.afterSession(role, r, jobId),
      billingStop: (reason) => this.hardStop(reason),
    };
  }

  /** Plant bugs in the build and count how many the hidden checks catch. */
  async measure(item: BacklogItem, dir: string, jobId: number): Promise<Calibration> {
    const cal = await calibrate(dir, item.holdout, { max: config.mutantsPerJob, seed: jobId });
    this.db.event(
      'calibration',
      { item: item.id, source: item.source, score: cal.score, killed: cal.killed, total: cal.total, baselineOk: cal.baselineOk, ms: cal.ms, survivors: cal.survivors.slice(0, 15) },
      jobId,
    );
    log(`  calibration: hidden checks caught ${cal.killed}/${cal.total} planted bugs (${Math.round(cal.score * 100)}%)`);
    return cal;
  }

  /** Count factory-written items that end stuck or parked; reset on a merge. */
  updateStreak(item: BacklogItem): void {
    if (item.source !== 'factory') return;
    const st = itemStatus(this.db, item, config.maxAttempts);
    if (st === 'done') this.db.setState('proposal_streak', 0);
    else if ((st === 'stuck' || st === 'parked') && !this.db.getState(`streak_counted:${item.id}`)) {
      this.db.setState(`streak_counted:${item.id}`, 1);
      const n = Number(this.db.getState('proposal_streak') ?? 0) + 1;
      this.db.setState('proposal_streak', n);
      this.db.event('proposal_streak', { item: item.id, status: st, streak: n });
    }
  }

  async runJob(item: BacklogItem): Promise<JobOutcome> {
    const db = this.db;
    const prior = db.jobsForItem(item.id);
    const attempt = prior.filter((j) => j.status === 'failed').length + 1;
    const lastFailure = [...prior].reverse().find((j) => j.status === 'failed')?.failure ?? undefined;
    const jobId = db.createJob(item.id, attempt);
    const branch = `job/${jobId}-${item.slug}`;
    const dir = path.join(config.workDir, `job-${jobId}`);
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

    ev('job_start', { item: item.id, title: item.title, attempt });
    log(`job ${jobId}: item ${item.id} "${item.title}" attempt ${attempt}/${config.maxAttempts}`);
    let keepAs: string | undefined;
    try {
      phase('setup');
      fs.mkdirSync(config.workDir, { recursive: true });
      await createWorktree(config.root, dir, branch);

      const auth = await authGuard();
      if (!auth.ok) {
        end('aborted', { failure: `billing guard: ${auth.reason}` });
        this.hardStop(`billing guard: ${auth.reason}`);
        return 'billing';
      }

      phase('building');
      const bp = await enginePrompt(
        db,
        'builder',
        { item: { id: item.id, title: item.title, body: item.body, source: item.source }, attempt, previousFailure: lastFailure },
        () => builderPrompt(item, lastFailure),
        jobId,
      );
      if (bp.source === 'fallback') log(`engine unavailable (${bp.error}); using built-in prompt`);
      const r = await runAgent({
        cwd: dir,
        prompt: bp.prompt,
        name: `factory job ${jobId} (${item.id})`,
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
      ev('agent_result', { role: 'builder', outcome: r.outcome, reason: r.reason, cost_usd: r.costUsd, turns: r.turns, model: r.model });
      this.applyHeadroom(r.rateLimit);

      if (r.outcome === 'billing') {
        end('aborted', { failure: `billing guard: ${r.reason}` });
        this.hardStop(`billing guard: ${r.reason}`);
        return 'billing';
      }
      if (r.outcome === 'usage_limit') {
        // Not the builder's fault: doesn't count as an attempt, never marked done.
        end('limited', { failure: r.reason });
        this.pause(r.resetsAt && r.resetsAt > Date.now() ? r.resetsAt + 60_000 : Date.now() + config.limitFallbackWaitMs, 'usage limit reached');
        return 'limited';
      }
      if (r.outcome === 'error') {
        end('errored', { failure: r.reason });
        return 'errored';
      }
      if (r.outcome === 'timeout') {
        keepAs = `failed/job-${jobId}`;
        await commitAll(dir, `factory job ${jobId} (timed out): ${item.title}`);
        end('failed', { failure: r.reason });
        return 'failed';
      }

      phase('committing');
      const changed = await commitAll(
        dir,
        `${item.title} (backlog ${item.id})\n\nFactory-Job: ${jobId}\nCo-Authored-By: Claude${r.model ? ` (${r.model})` : ''} <noreply@anthropic.com>`,
      );
      if (!changed) {
        end('failed', { failure: 'the builder finished without changing any files' });
        return 'failed';
      }

      const verify = async (label: string): Promise<GateResult | undefined> => {
        phase(label);
        const done = loadBacklog(config.backlogDir, config.holdoutDir).filter(
          (i) => i.id !== item.id && itemStatus(db, i, config.maxAttempts) === 'done',
        );
        const results = await runGates(
          dir,
          item,
          (g) => {
            ev('gate', { gate: g.gate, ok: g.ok, ms: g.ms, detail: g.detail.slice(0, 2000) });
            log(`  gate ${g.gate}: ${g.ok ? 'pass' : 'FAIL'} (${g.ms} ms)`);
          },
          done,
        );
        return results.find((g) => !g.ok);
      };

      const failed = await verify('verifying');
      if (failed) {
        keepAs = `failed/job-${jobId}`;
        end('failed', { failure: `gate "${failed.gate}" failed:\n${failed.detail}` });
        return 'failed';
      }

      // How strong are the hidden checks? Factory-written items must earn the merge.
      if (item.holdout.length) {
        phase('calibrating');
        let cal = await this.measure(item, dir, jobId);
        if (!cal.baselineOk) {
          keepAs = `failed/job-${jobId}`;
          end('failed', { failure: 'hidden checks passed once and then failed on the same code (flaky checks or flaky code)' });
          return 'failed';
        }
        if (item.source === 'factory' && cal.score < config.minKillRate) {
          phase('strengthening');
          const st = await strengthenChecks(this.ctx(), item, dir, cal, jobId);
          if (st.verdict === 'billing') {
            end('aborted', { failure: 'billing guard' });
            return 'billing';
          }
          if (st.verdict === 'limited') {
            end('limited', { failure: 'usage limit while strengthening checks' });
            return 'limited';
          }
          if (st.verdict === 'ok') {
            fs.writeFileSync(item.holdout[0], st.content!);
            const g = await holdoutGate(dir, item);
            ev('gate', { gate: 'holdout', ok: g.ok, ms: g.ms, detail: g.detail.slice(0, 2000), after: 'strengthen' });
            if (!g.ok) {
              keepAs = `failed/job-${jobId}`;
              end('failed', { failure: `gate "holdout" failed (strengthened checks):\n${g.detail}` });
              return 'failed';
            }
            cal = await this.measure(item, dir, jobId);
          }
          if (cal.score < config.minKillRate) {
            const reason = `hidden checks catch only ${Math.round(cal.score * 100)}% of planted bugs (need ${Math.round(config.minKillRate * 100)}%)${st.reason ? `; ${st.reason.split('\n')[0]}` : ''}`;
            db.setState(`parked:${item.id}`, reason);
            keepAs = `unverified/job-${jobId}`;
            ev('item_parked', { item: item.id, reason });
            end('aborted', { failure: `parked: ${reason}` });
            return 'aborted';
          }
        }
      }

      phase('merging');
      const before = await headSha(dir);
      if (!(await rebaseOnto(dir, 'main'))) {
        keepAs = `failed/job-${jobId}`;
        end('failed', { failure: 'could not rebase onto main (conflict with newer work)' });
        return 'failed';
      }
      if ((await headSha(dir)) !== before) {
        const again = await verify('reverifying');
        if (again) {
          keepAs = `failed/job-${jobId}`;
          end('failed', { failure: `after rebasing onto main, gate "${again.gate}" failed:\n${again.detail}` });
          return 'failed';
        }
      }
      const merged = await fastForwardMain(config.root, branch);
      if (!merged.ok) {
        // Usually uncommitted edits in the main checkout. Not the builder's fault.
        keepAs = `unmerged/job-${jobId}`;
        end('aborted', { failure: `could not fast-forward main: ${merged.error}` });
        this.pause(Date.now() + 15 * 60_000, 'main checkout blocked the merge (uncommitted changes?)');
        return 'aborted';
      }
      const sha = await headSha(config.root, 'main');
      end('merged', { commit_sha: sha });
      ev('merge', { sha, item: item.id });
      markEngineGood(db, jobId);
      return 'merged';
    } catch (e) {
      end('errored', { failure: `factory error: ${(e as Error).stack ?? e}` });
      return 'errored';
    } finally {
      await removeWorktree(config.root, dir, branch, keepAs).catch(() => {});
    }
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
        db.setState('proposal_streak', 0);
        db.setState('propose_after', null);
        db.event('proposals_reset', {});
      }
      await this.recover();
      const auth = await authGuard();
      if (!auth.ok) {
        stopReason = `billing guard: ${auth.reason}`;
        this.hardStop(stopReason);
        return;
      }
      log(`factory up (plan: ${auth.plan}, pid ${process.pid})`);

      while (true) {
        if (stopRequested()) {
          stopReason = signalled ? 'signal' : 'STOP file';
          break;
        }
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
        const item = pickNext(db, loadBacklog(config.backlogDir, config.holdoutDir), config.maxAttempts);
        if (!item) {
          const can = shouldPropose(db);
          if (can.ok && !(await rootOnMain())) {
            can.ok = false;
            can.reason = 'root checkout is not on main (proposals are committed there)';
          }
          if (can.ok) {
            idleLogged = false;
            const o = await proposeItem(this.ctx());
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
        const outcome = await this.runJob(item);
        if (outcome === 'failed') {
          const rolled = await maybeRollback(db);
          if (rolled) log(`engine rolled back: ${rolled}`);
        }
        this.updateStreak(item);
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
  acquireLock();
  const onSignal = () => {
    if (signalled) process.exit(130); // second Ctrl-C: leave now (next start cleans up)
    signalled = true;
    log('stopping after the current step (Ctrl-C again to quit now)');
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    await new Factory().loop();
  } finally {
    releaseLock();
  }
}

await main();

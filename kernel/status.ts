// What is the factory doing right now?
//   node kernel/status.ts           one snapshot
//   node kernel/status.ts --watch   refresh every 2 s
//   node kernel/status.ts --job 7   one job's full event history
import fs from 'node:fs';
import { config } from './config.ts';
import { FactoryDb, type EventRow, type JobRow } from './db.ts';
import { countedFailures, itemStatus, loadBacklog } from './backlog.ts';
import { shouldPropose } from './selfbacklog.ts';
import { itemKey, registeredProjects } from './project.ts';
import { selfShare } from './scorecard.ts';
import { spentToday } from './agent.ts';

const args = process.argv.slice(2);
const WATCH = args.includes('--watch');
const JOB = args.includes('--job') ? Number(args[args.indexOf('--job') + 1]) : undefined;

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  ok: (s: string) => `\x1b[32m${s}\x1b[0m`,
  warn: (s: string) => `\x1b[33m${s}\x1b[0m`,
  bad: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function describe(e: EventRow): string {
  let d: Record<string, any> = {};
  try {
    d = JSON.parse(e.data);
  } catch {}
  switch (e.kind) {
    case 'tool': return `${d.name} ${c.dim(d.target ?? '')}`;
    case 'say': return c.dim(`“${String(d.text).split('\n')[0].slice(0, 90)}”`);
    case 'phase': return `phase → ${d.phase}`;
    case 'gate': return `gate ${d.gate} ${d.ok ? c.ok('pass') : c.bad('FAIL')} ${c.dim(`${d.ms} ms`)}`;
    case 'job_start': return c.bold(`start item ${d.item} "${d.title}" attempt ${d.attempt}`);
    case 'job_end': {
      const color = d.status === 'merged' ? c.ok : d.status === 'failed' ? c.bad : c.warn;
      return color(`end: ${d.status}`) + (d.failure ? ' ' + c.dim(String(d.failure).split('\n')[0].slice(0, 90)) : '');
    }
    case 'agent_init': return `session ${c.dim(String(d.session).slice(0, 8))} model ${d.model} billing ${d.apiKeySource === 'none' ? c.ok('subscription') : d.apiKeySource === 'apiKeyHelper' ? 'API key' : c.bad(d.apiKeySource)}`;
    case 'agent_result': return `${d.role ?? 'builder'} session ${d.outcome} · ${d.turns} turns · ~$${Number(d.cost_usd ?? 0).toFixed(2)} ${d.api_key ? 'billed' : 'API-equivalent'}`;
    case 'calibration': {
      const pct = Math.round(Number(d.score) * 100);
      const txt = `checks caught ${d.killed}/${d.total} planted bugs (${pct}%)`;
      return pct >= config.minKillRate * 100 ? c.ok(txt) : c.warn(txt);
    }
    case 'request': return d.outcome === 'queued' ? c.bold(`you asked for "${d.title}" (npm run add)`) : d.outcome === 'examining' ? c.bold(`your request: ${d.id} "${d.title}"`) : d.outcome === 'error' ? c.warn(`your request "${d.title}" hit an error and stays queued: ${d.reason}`) : c.warn(`your request${d.title ? ` "${d.title}"` : ''} was dropped: ${d.reason}`);
    case 'proposal': return d.outcome === 'proposed' ? c.bold(`proposed ${d.id} "${d.title}"`) : c.warn(`proposal ${d.outcome}${d.title ? ` "${d.title}"` : ''}${d.errors ? ': ' + d.errors.join('; ') : d.reason ? ': ' + d.reason : ''}`);
    case 'exam': return `examiner round ${d.round}: ${d.ok ? c.ok(`checks accepted (${d.tests} tests, ${d.fail} failing on main)`) : c.warn(String(d.reason).split('\n')[0].slice(0, 90))}`;
    case 'item_added': return c.ok(`added backlog ${d.id} "${d.title}"`);
    case 'item_parked': return c.warn(`parked item ${d.item}: ${d.reason}`);
    case 'proposal_streak': return c.warn(`factory item ${d.item} ended ${d.status} (${d.streak} in a row)`);
    case 'rate_limit': return c.dim(`usage ${Object.entries(d.unifiedWindows ?? {}).map(([k, w]: [string, any]) => `${k} ${Math.round((w.utilization ?? 0) * 100)}%`).join(' ')}`);
    case 'pause': return c.warn(`paused until ${clock(d.until)}: ${d.reason}`);
    case 'hard_stop': return c.bad(`HARD STOP: ${d.reason}`);
    case 'merge': return c.ok(`merged ${String(d.sha).slice(0, 8)} into ${d.project ? `${d.project}'s main` : 'main'}`);
    case 'project_added': return c.ok(`project ${d.project} added (${d.root})`);
    case 'api_retry': return c.warn(`API retry ${d.attempt}: ${d.error}`);
    default: return `${e.kind} ${c.dim(e.data.slice(0, 80))}`;
  }
}

function render(): string {
  if (!fs.existsSync(config.dbPath)) return 'factory has never run (no .factory/factory.db yet)';
  const db = new FactoryDb(config.dbPath, { readOnly: true });
  try {
    const out: string[] = [];
    if (JOB !== undefined) {
      const job = db.job(JOB);
      if (!job) return `no job ${JOB}`;
      out.push(c.bold(`job ${job.id} · item ${job.item_id} · attempt ${job.attempt} · ${job.status}`));
      for (const e of db.recentEvents(10_000, JOB).reverse()) out.push(`${c.dim(clock(e.ts))}  ${describe(e)}`);
      if (job.failure) out.push('', c.bad('failure:'), job.failure);
      if (job.summary) out.push('', c.bold('builder summary:'), job.summary);
      return out.join('\n');
    }

    const hb = Number(db.getState('heartbeat') ?? 0);
    const alive = hb > 0 && Date.now() - hb < 20_000;
    const phase = db.getState('phase') ?? 'stopped';
    const pausedUntil = Number(db.getState('paused_until') ?? 0);
    const stop = fs.existsSync(config.stopFile) ? fs.readFileSync(config.stopFile, 'utf8').trim() : '';
    const state = !alive
      ? c.dim('○ not running')
      : pausedUntil > Date.now()
        ? c.warn(`◐ paused until ${clock(pausedUntil)} (${db.getState('paused_reason')})`)
        : c.ok(`● ${phase}`);
    out.push(`${c.bold('factory')}  ${state}${alive ? c.dim(`  pid ${db.getState('pid')} · heartbeat ${ago(hb)} ago`) : ''}`);
    if (stop) out.push(c.bad(`         STOP file present: ${stop}`));

    const usageRaw = db.getState('usage');
    if (usageRaw) {
      const u = JSON.parse(usageRaw);
      const wins = Object.entries(u.unifiedWindows ?? {})
        .map(([k, w]: [string, any]) => {
          const pct = Math.round((w.utilization ?? 0) * 100);
          const txt = `${k} ${pct}%${w.resetsAt ? c.dim(` (resets ${new Date(w.resetsAt * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })})`) : ''}`;
          return pct >= config.maxUtilization * 100 ? c.warn(txt) : txt;
        })
        .join('   ');
      const extra = u.isUsingOverage ? c.bad('IN USE') : ['rejected', 'disabled'].includes(u.overageStatus) ? c.ok('off') : c.warn(String(u.overageStatus ?? 'unknown'));
      out.push(`${c.bold('usage')}    ${wins}   extra usage: ${extra}  ${c.dim(`as of ${ago(u.seen_at)} ago`)}`);
    }

    // From the database, so it shows even when this shell lacks the factory's settings.
    const spent = spentToday(db);
    if (config.apiKeyHelper || spent > 0) {
      const txt = `$${spent.toFixed(2)} billed to the API key today${config.apiKeyHelper ? ` (cap $${config.maxUsdPerDay})` : ''}`;
      out.push(`${c.bold('spend')}    ${config.apiKeyHelper && spent >= config.maxUsdPerDay ? c.warn(txt) : txt}`);
    }

    const jobs = db.jobs();
    const running = jobs.filter((j: JobRow) => j.status === 'running').at(-1);
    if (running && alive) {
      out.push(`${c.bold('now')}      job ${running.id} · item ${running.item_id} · attempt ${running.attempt}/${config.maxAttempts} · ${running.phase} for ${ago(running.started_at)}`);
    } else if (alive && ['proposing', 'examining'].includes(phase)) {
      out.push(`${c.bold('now')}      ${phase} the next backlog item`);
    }
    const act = db.getState('activity');
    if (alive && act && ['building', 'proposing', 'examining', 'strengthening'].includes(phase)) {
      const a = JSON.parse(act);
      const quiet = Date.now() - a.at;
      const txt = `model ${a.what === 'thinking' ? 'thinking' : a.what === 'tool' ? 'calling a tool' : 'writing'} · last output ${ago(a.at)} ago`;
      out.push(`         ${quiet > 5 * 60_000 ? c.warn(txt + ' (quiet; API retries show in recent)') : c.dim(txt)}`);
    }

    const items = loadBacklog(config.backlogDir, config.holdoutDir);
    const counts: Record<string, number> = {};
    out.push('', c.bold('backlog'));
    for (const it of items) {
      const st = itemStatus(db, it, config.maxAttempts);
      counts[st] = (counts[st] ?? 0) + 1;
      const mark = { done: c.ok('✓'), running: c.warn('●'), pending: '○', stuck: c.bad('✗'), blocked: c.dim('–'), parked: c.warn('◌') }[st];
      const tries = countedFailures(db, it.id).length;
      const score = db.recentEvents(1, undefined, 'calibration', it.id)[0];
      const pct = score ? ` · checks ${Math.round(JSON.parse(score.data).score * 100)}%` : '';
      out.push(`  ${mark} ${it.id}  ${it.title}  ${c.dim(st + (it.source === 'factory' ? ' · by factory' : '') + (tries ? ` · ${tries} failed` : '') + pct + (st === 'blocked' ? ' · no hidden checks in holdout/' : ''))}`);
    }
    const can = shouldPropose(db);
    const streak = Number(db.getState('proposal_streak') ?? 0);
    out.push(`  ${c.dim('proposals:')} ${can.ok ? c.ok('on') : c.warn(can.reason)}${streak ? c.dim(` · ${streak} factory item(s) in a row stuck or parked`) : ''}`);
    const others = registeredProjects();
    if (others.some((p) => !p.paused)) {
      const ss = selfShare(db);
      const txt = `factory's own share of this week's usage: ${Math.round(ss.share * 100)}% (cap ${Math.round(ss.cap * 100)}%)`;
      out.push(`  ${c.dim('self-work:')} ${ss.share >= ss.cap ? c.warn(txt + ' · waits while other projects have work') : c.dim(txt)}`);
    }

    // Other projects: one line each, then their items.
    for (const p of registeredProjects((name, e) => out.push('', c.bad(`project ${name}: ${e.message}`)))) {
      const pitems = loadBacklog(p.backlogDir, p.holdoutDir);
      const pc: Record<string, number> = {};
      const lines: string[] = [];
      for (const it of pitems) {
        const key = itemKey(p, it);
        const st = itemStatus(db, it, config.maxAttempts, key);
        pc[st] = (pc[st] ?? 0) + 1;
        const mark = { done: c.ok('✓'), running: c.warn('●'), pending: '○', stuck: c.bad('✗'), blocked: c.dim('–'), parked: c.warn('◌') }[st];
        const tries = countedFailures(db, key).length;
        lines.push(`  ${mark} ${it.id}  ${it.title}  ${c.dim(st + (tries ? ` · ${tries} failed` : ''))}`);
      }
      const pcan = shouldPropose(db, p);
      const summary = Object.entries(pc).map(([k, v]) => `${v} ${k}`).join(', ') || 'no items yet';
      out.push('', `${c.bold(`project ${p.name}`)}${p.paused ? c.warn('  paused') : ''}  ${c.dim(`${p.root} → ${p.main} · ${summary}`)}`);
      out.push(...lines.slice(-8));
      if (lines.length > 8) out.push(c.dim(`  … ${lines.length - 8} earlier`));
      out.push(`  ${c.dim('proposals:')} ${pcan.ok ? c.ok('on') : c.warn(pcan.reason)}`);
    }

    const merged = jobs.filter((j) => j.status === 'merged').length;
    const cost = db.sumSessionCost();
    out.push(
      '',
      `${c.bold('totals')}   ${jobs.length} jobs · ${c.ok(`${merged} merged`)} · ${jobs.filter((j) => j.status === 'failed').length} failed · ${jobs.filter((j) => ['limited', 'errored', 'aborted'].includes(j.status)).length} interrupted · ~$${cost.toFixed(2)} API-equivalent ${c.dim(spent > 0 || config.apiKeyHelper ? '(see spend for what the API key was billed)' : '(covered by subscription)')}`,
    );

    out.push('', c.bold('recent'));
    for (const e of db.recentEvents(14).reverse()) {
      out.push(`  ${c.dim(clock(e.ts))} ${e.job_id ? c.dim(`#${e.job_id}`.padEnd(4)) : '    '} ${describe(e)}`);
    }
    return out.join('\n');
  } finally {
    db.close();
  }
}

if (WATCH) {
  const tick = () => process.stdout.write('\x1b[2J\x1b[H' + render() + '\n' + c.dim('\n(watching; Ctrl-C to exit)') + '\n');
  tick();
  setInterval(tick, 2000);
} else {
  console.log(render());
}

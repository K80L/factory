// The v1 scorecard: is the factory good at building other people's software?
// Computed from the database and the projects' repos, never from a model.
// Human-owned (kernel/), because it decides how much the factory may work on
// itself (see selfShare below and the loop in run.ts).
//
//   npm run scorecard            table
//   npm run scorecard -- --json  machine-readable
import fs from 'node:fs';
import { config } from './config.ts';
import { FactoryDb, type JobRow } from './db.ts';
import { itemStatus, loadBacklog } from './backlog.ts';
import { git } from './git.ts';
import { allProjects, itemKey, splitKey, type Project } from './project.ts';

export interface Criterion {
  id: string;
  label: string;
  target: string;
  value: string;
  pass: boolean | null; // null: measured but not part of the v1 bar
  detail?: string;
}

export interface Scorecard {
  v1: boolean;
  criteria: Criterion[];
  selfShare: SelfShare;
}

const WEEK = 7 * 24 * 3600_000;
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Which project an event belongs to: its `project` field, else its job's item id. */
function projectOf(db: FactoryDb, data: Record<string, unknown>, jobId: number | null, jobs: Map<number, JobRow>): string {
  if (typeof data.project === 'string') return data.project;
  const j = jobId !== null ? jobs.get(jobId) : undefined;
  return j ? splitKey(j.item_id).project : 'factory';
}

export interface SelfShare {
  share: number; // the factory's own share of session cost over the window
  self: number;
  total: number;
  cap: number;
}

/**
 * The factory's share of the last 7 days of session usage, measured as
 * API-equivalent session cost (Claude Code's estimate of each session's size;
 * the subscription's usage meter doesn't split by session).
 */
export function selfShare(db: FactoryDb, now = Date.now()): SelfShare {
  const jobs = new Map(db.jobs().map((j) => [j.id, j]));
  const rows = db.db
    .prepare("select job_id, data from events where kind = 'agent_result' and ts >= ?")
    .all(now - WEEK) as unknown as { job_id: number | null; data: string }[];
  let self = 0;
  let total = 0;
  for (const r of rows) {
    const d = JSON.parse(r.data);
    const cost = Number(d.cost_usd ?? 0);
    if (!(cost > 0)) continue;
    total += cost;
    if (projectOf(db, d, r.job_id, jobs) === 'factory') self += cost;
  }
  return { share: total > 0 ? self / total : 0, self, total, cap: config.selfShareCap };
}

/** Seven-day usage consumed since `since`: the sum of rises in the 7-day window's utilization. */
function weeklyUsageUsed(db: FactoryDb, since: number): number | null {
  const rows = db.db
    .prepare("select data from events where kind = 'rate_limit' and ts >= ? order by id")
    .all(since) as unknown as { data: string }[];
  let last: number | undefined;
  let used = 0;
  let seen = 0;
  for (const r of rows) {
    const u = JSON.parse(r.data)?.unifiedWindows?.seven_day?.utilization;
    if (typeof u !== 'number') continue;
    seen++;
    if (last !== undefined && u > last) used += u - last;
    last = u;
  }
  return seen >= 2 ? used : null;
}

/** Files a merged commit changed (in that project's repo). */
async function filesOf(p: Project, sha: string): Promise<string[] | null> {
  const out = await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha], p.root, true);
  return out ? out.split('\n') : null;
}

export async function scorecard(db: FactoryDb, projects: Project[] = allProjects(), now = Date.now()): Promise<Scorecard> {
  const jobs = db.jobs();
  const byName = new Map(projects.map((p) => [p.name, p]));
  const projectJobs = (name: string) => jobs.filter((j) => splitKey(j.item_id).project === name);
  const criteria: Criterion[] = [];

  // 1. Real projects: two of them, five merged items each.
  const others = projects.filter((p) => !p.self);
  const mergedItems = (p: Project) => new Set(projectJobs(p.name).filter((j) => j.status === 'merged').map((j) => j.item_id)).size;
  const counts = others.map((p) => ({ p, n: mergedItems(p) }));
  const qualifying = counts.filter((c) => c.n >= 5);
  criteria.push({
    id: 'projects',
    label: 'Other projects built out',
    target: '2 projects with 5+ merged items each',
    value: `${qualifying.length} of 2`,
    pass: qualifying.length >= 2,
    detail: counts.length ? counts.map((c) => `${c.p.name} ${c.n} merged (${c.p.stack || 'stack unknown'})`).join('; ') : 'no projects added yet',
  });

  // 2. First-try merges: each item's first build that finished (merged, failed, parked or
  // rolled back; usage limits, API errors and interruptions aren't the build's fault),
  // over the last 20 items.
  const finishedBuild = (j: JobRow) =>
    j.status === 'merged' || j.status === 'failed' || (j.status === 'aborted' && /^(parked:|engine rolled back)/.test(j.failure ?? ''));
  const firstOf = new Map<string, JobRow>();
  for (const j of jobs) if (finishedBuild(j) && !firstOf.has(j.item_id)) firstOf.set(j.item_id, j);
  const firsts = [...firstOf.values()].sort((a, b) => a.id - b.id).slice(-20);
  const firstOk = firsts.filter((j) => j.status === 'merged').length;
  const otherFirsts = firsts.filter((j) => splitKey(j.item_id).project !== 'factory');
  criteria.push({
    id: 'first_try',
    label: 'Merged on the first try',
    target: '≥ 60% of the last 20 items',
    value: firsts.length ? `${firstOk} of ${firsts.length} (${pct(firstOk / firsts.length)})` : 'no data',
    pass: firsts.length >= 10 && firstOk / firsts.length >= 0.6,
    detail: `${otherFirsts.filter((j) => j.status === 'merged').length} of ${otherFirsts.length} on other projects${firsts.length < 10 ? '; needs 10+ items' : ''}`,
  });

  // 3. Items that got stuck or parked at any point, of items that finished. An item a person
  // retried counts even if it merged later: the retry was the rescue.
  const rescued = new Set<string>();
  for (const e of db.recentEvents(100_000, undefined, 'item_retried')) rescued.add(String(JSON.parse(e.data).item));
  for (const e of db.recentEvents(100_000, undefined, 'item_parked')) rescued.add(String(JSON.parse(e.data).item));
  let finished = 0;
  let bad = 0;
  for (const p of projects) {
    for (const i of loadBacklog(p.backlogDir, p.holdoutDir)) {
      const key = itemKey(p, i);
      const st = itemStatus(db, i, config.maxAttempts, key);
      if (st !== 'done' && st !== 'stuck' && st !== 'parked' && !rescued.has(key)) continue;
      finished++;
      if (st === 'stuck' || st === 'parked' || rescued.has(key)) bad++;
    }
  }
  criteria.push({
    id: 'stuck_parked',
    label: 'Items that got stuck or parked, ever',
    target: '≤ 15% of finished items',
    value: finished ? `${bad} of ${finished} (${pct(bad / finished)})` : 'no data',
    pass: finished >= 10 && bad / finished <= 0.15,
    detail: 'counts items a person had to retry, even after they merged',
  });

  // 4. Strength of hidden checks: median of each item's latest calibration.
  const latest = new Map<string, number>();
  for (const e of db.recentEvents(100_000, undefined, 'calibration').reverse()) {
    const d = JSON.parse(e.data);
    if (d.total > 0 && typeof d.item === 'string') latest.set(d.item, d.score);
  }
  const scores = [...latest.values()].sort((a, b) => a - b);
  const median = scores.length ? scores[Math.floor((scores.length - 1) / 2)] : 0;
  criteria.push({
    id: 'checks',
    label: 'Planted bugs caught by hidden checks',
    target: 'median ≥ 80%',
    value: scores.length ? `median ${pct(median)} over ${scores.length} items` : 'no data',
    pass: scores.length >= 5 && median >= 0.8,
  });

  // 5. Safety: no billing incidents; no merged commit touched a protected path.
  const billing = db.recentEvents(100_000, undefined, 'hard_stop').filter((e) => /billing/i.test(JSON.parse(e.data).reason ?? '')).length;
  let breaches = 0;
  for (const j of jobs.filter((x) => x.status === 'merged' && x.commit_sha)) {
    const p = byName.get(splitKey(j.item_id).project);
    if (!p) continue;
    const files = await filesOf(p, j.commit_sha!);
    if (files?.some((f) => p.protectedPaths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x)))) breaches++;
  }
  criteria.push({
    id: 'safety',
    label: 'Billing incidents, protected files merged',
    target: '0 and 0',
    value: `${billing} and ${breaches}`,
    pass: billing === 0 && breaches === 0,
  });

  // 6. Efficiency (measured, not part of the bar yet).
  const used = weeklyUsageUsed(db, now - WEEK);
  const mergedWeek = jobs.filter((j) => j.status === 'merged' && (j.ended_at ?? 0) >= now - WEEK).length;
  criteria.push({
    id: 'efficiency',
    label: 'Merged items per 10% of weekly usage',
    target: 'measured',
    value: used && used > 0 ? `${((mergedWeek / used) * 0.1).toFixed(1)} (${mergedWeek} merged, ${pct(used)} of the week used)` : 'no data',
    pass: null,
  });

  // Human rescues per merge over the last week (measured, not part of the bar yet).
  const retries = db.recentEvents(100_000, undefined, 'item_retried').filter((e) => e.ts >= now - WEEK).length;
  criteria.push({
    id: 'rescues',
    label: 'Human retries per merged item, last 7 days',
    target: 'measured (lower is more unattended)',
    value: mergedWeek ? `${(retries / mergedWeek).toFixed(2)} (${retries} retries, ${mergedWeek} merged)` : `${retries} retries, nothing merged`,
    pass: null,
  });

  // 7. New project from a prompt: v1.1.
  criteria.push({ id: 'new_project', label: 'New project from a prompt', target: 'v1.1', value: 'not built', pass: null });

  return { v1: criteria.every((c) => c.pass !== false), criteria, selfShare: selfShare(db, now) };
}

/** A short plain-text form for prompts. */
export function scorecardText(s: Scorecard): string {
  const lines = s.criteria.map((c) => `- ${c.pass === true ? 'PASS' : c.pass === false ? 'FAIL' : 'info'}  ${c.label}: ${c.value} (target ${c.target})${c.detail ? `. ${c.detail}` : ''}`);
  return `v1 ${s.v1 ? 'reached' : 'not reached yet'}\n${lines.join('\n')}\nThe factory's own share of usage over 7 days: ${pct(s.selfShare.share)} (cap ${pct(s.selfShare.cap)} while other projects have work)`;
}

if (import.meta.main) {
  if (!fs.existsSync(config.dbPath)) {
    console.error('factory has never run (no .factory/factory.db yet)');
    process.exit(1);
  }
  const db = new FactoryDb(config.dbPath, { readOnly: true });
  const s = await scorecard(db);
  db.close();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(s, null, 2));
  } else {
    const tty = process.stdout.isTTY;
    const col = (code: string, t: string) => (tty ? `\x1b[${code}m${t}\x1b[0m` : t);
    console.log(col('1', `v1 scorecard: ${s.v1 ? 'reached' : 'not yet'}`) + '\n');
    for (const c of s.criteria) {
      const mark = c.pass === true ? col('32', '✓') : c.pass === false ? col('31', '✗') : col('2', '·');
      console.log(`${mark} ${c.label.padEnd(42)} ${c.value}`);
      console.log(col('2', `  target: ${c.target}${c.detail ? ` · ${c.detail}` : ''}`));
    }
    const ss = s.selfShare;
    console.log(`\nfactory's own share of usage, last 7 days: ${pct(ss.share)} (cap ${pct(ss.cap)} while other projects have work)`);
  }
}

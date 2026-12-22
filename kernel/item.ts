// One item's story for the factory line page: what it is and why, how it was built,
// and every build attempt with why it failed. Read-only: the database, the backlog file, and git.
import { execFileSync } from 'node:child_process';
import { config } from './config.ts';
import { itemStatus, countedBuilds, countedFailures } from './backlog.ts';
import type { BacklogItem, ItemStatus } from './backlog.ts';
import type { FactoryDb, EventRow, JobRow } from './db.ts';

export interface ItemAttempt {
  job: number;
  attempt: number;
  status: JobRow['status'];
  counts: boolean; // a failed build that still counts toward stuck (not wiped by npm run retry)
  startedAt: number;
  endedAt: number | null;
  costUsd: number | null; // every session the job ran (builder, and examiner when strengthening); null before any ended
  reached: string; // the last step it got to
  checks: { killed: number; total: number; score: number } | null;
  strengthened: 'no' | 'measured' | 'tried'; // tried: a strengthening round ran but the checks weren't measured again
  summary: string | null; // the builder's own account of what it did
  failure: string | null;
  failingLines: string[]; // the lines of the failure worth reading first
}

export interface ItemDetail {
  id: string;
  title: string;
  source: BacklogItem['source'];
  requested: boolean; // you asked for it with npm run add; the drafter and examiner wrote it
  status: ItemStatus;
  headline: string; // one sentence: why the item is where it is
  goal: string | null;
  why: string | null;
  effect: string | null;
  body: string;
  hiddenChecks: number; // files of hidden checks
  built: null | {
    sha: string;
    at: number | null; // when it merged
    elsewhere: boolean; // merged by another machine; no local build record
    summary: string | null;
    files: ChangedFile[] | null;
    checks: { killed: number; total: number; score: number } | null;
  };
  attempts: ItemAttempt[]; // newest first
}

const STEP: Record<string, string> = {
  setup: 'Setup', building: 'Build', committing: 'Build', verifying: 'Gates', reverifying: 'Gates',
  calibrating: 'Plant bugs', strengthening: 'Plant bugs', merging: 'Merge',
};

const parse = (e: EventRow): Record<string, any> => {
  try {
    return JSON.parse(e.data);
  } catch {
    return {};
  }
};

/** The text of a "## <name>" section of an item, up to the next "## " heading. */
export function section(body: string, name: string): string | null {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${name}\\s*$`, 'i').test(l.trim()));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  const text = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
  return text || null;
}

/** Lines of a failure that say what went wrong: failed tests and assertion output, not the passing ones. */
export function failingLines(failure: string | null, max = 14): string[] {
  if (!failure) return [];
  const lines = failure.split('\n');
  const hits = lines.filter((l) => /✖|^\s*not ok\b|Error\b|expected|actual|timed out|^gate "|breaks finished items/i.test(l) && !/^\s*✔/.test(l));
  return [...new Set(hits.length ? hits : lines)].slice(0, max).map((l) => (l.length > 300 ? l.slice(0, 300) + '…' : l));
}

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

type ChangedFile = { path: string; added: number | null; removed: number | null };

// A commit's files and a merge's commit never change, so each is asked of git once per process:
// the page polls an open item every few seconds, from inside the factory's own process.
const filesCache = new Map<string, ChangedFile[]>();
const mergeCache = new Map<string, { sha: string; at: number } | { missingSince: number }>();
const MISS_RETRY_MS = 60_000; // a merge not on main yet may arrive with the next pull

function changedFiles(root: string, sha: string): ChangedFile[] | null {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return null;
  const key = `${root}\0${sha}`;
  if (filesCache.has(key)) return filesCache.get(key)!;
  const out = git(root, ['show', '--numstat', '--format=', sha, '--']);
  if (out === null) return null;
  const files = out.split('\n').filter(Boolean).map((l) => {
    const [a, r, ...p] = l.split('\t');
    return { path: p.join('\t'), added: a === '-' ? null : Number(a), removed: r === '-' ? null : Number(r) };
  });
  filesCache.set(key, files);
  return files;
}

/** The merge on main for an item merged by another machine (same rule as noteMerges in run.ts). */
function mergeOnMain(root: string, id: string): { sha: string; at: number } | null {
  if (!/^[\w-]+$/.test(id)) return null;
  const key = `${root}\0${id}`;
  const hit = mergeCache.get(key);
  if (hit && 'sha' in hit) return hit;
  if (hit && Date.now() - hit.missingSince < MISS_RETRY_MS) return null;
  const out = git(root, ['log', '-F', `--grep=(backlog ${id})`, '--format=%x01%H%x02%ct%x02%B', 'main', '--']);
  for (const rec of (out ?? '').split('\x01')) {
    const [sha, ct, msg = ''] = rec.split('\x02');
    if (sha && msg.split('\n')[0].trimEnd().endsWith(`(backlog ${id})`) && /^Factory-Job: \d+\s*$/m.test(msg)) {
      const m = { sha, at: Number(ct) * 1000 };
      mergeCache.set(key, m);
      return m;
    }
  }
  mergeCache.set(key, { missingSince: Date.now() });
  return null;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function buildItem(db: FactoryDb, items: BacklogItem[], id: string, root = config.root): ItemDetail | null {
  const it = items.find((i) => i.id === id);
  if (!it) return null;
  const status = itemStatus(db, it, config.maxAttempts);
  const jobs = db.jobsForItem(id);
  const counted = new Set(countedFailures(db, id).map((j) => j.id));
  const evs = jobs.length
    ? (db.db.prepare(`select * from events where job_id in (${jobs.map(() => '?').join(',')}) and kind in ('calibration', 'phase', 'agent_result') order by id`).all(...jobs.map((j) => j.id)) as unknown as EventRow[])
    : [];
  const cals = (job: number) => evs.filter((e) => e.job_id === job && e.kind === 'calibration').map(parse);
  const strengthened = (job: number): ItemAttempt['strengthened'] => {
    const ph = evs.find((e) => e.job_id === job && e.kind === 'phase' && parse(e).phase === 'strengthening');
    if (!ph) return 'no';
    return evs.some((e) => e.job_id === job && e.kind === 'calibration' && e.id > ph.id) ? 'measured' : 'tried';
  };
  const cost = (job: number): number | null => {
    const rs = evs.filter((e) => e.job_id === job && e.kind === 'agent_result').map(parse);
    return rs.length ? rs.reduce((n, r) => n + (Number(r.cost_usd) || 0), 0) : null;
  };

  const attempts: ItemAttempt[] = jobs.map((j) => {
    const c = cals(j.id);
    const last = c.at(-1);
    return {
      job: j.id,
      attempt: j.attempt,
      status: j.status,
      counts: counted.has(j.id),
      startedAt: j.started_at,
      endedAt: j.ended_at,
      costUsd: cost(j.id),
      reached: STEP[j.phase] ?? j.phase,
      checks: last ? { killed: last.killed, total: last.total, score: last.score } : null,
      strengthened: strengthened(j.id),
      summary: j.summary,
      failure: j.failure,
      failingLines: j.status === 'merged' ? [] : failingLines(j.failure),
    };
  }).reverse();

  const mergedJob = jobs.find((j) => j.status === 'merged');
  let built: ItemDetail['built'] = null;
  if (mergedJob?.commit_sha) {
    const a = attempts.find((x) => x.job === mergedJob.id)!;
    built = { sha: mergedJob.commit_sha, at: mergedJob.ended_at, elsewhere: false, summary: mergedJob.summary, files: changedFiles(root, mergedJob.commit_sha), checks: a.checks };
  } else if (status === 'done') {
    const m = mergeOnMain(root, id);
    if (m) built = { sha: m.sha, at: m.at, elsewhere: true, summary: null, files: changedFiles(root, m.sha), checks: null };
  }

  const failedCount = jobs.filter((j) => j.status === 'failed').length;
  const lastFail = attempts.find((a) => a.counts);
  let headline: string;
  switch (status) {
    case 'done':
      headline = mergedJob
        ? `Merged into main ${failedCount ? `after ${plural(failedCount, 'failed build')}` : 'on the first try'}.`
        : 'Merged into main by another machine.';
      break;
    case 'running': {
      const r = jobs.find((j) => j.status === 'running')!;
      headline = `Being built now: try ${r.attempt}, at the ${STEP[r.phase] ?? r.phase} step.`;
      break;
    }
    case 'stuck':
      headline = counted.size >= config.maxAttempts
        ? `Stuck: ${plural(counted.size, 'build')} failed (the limit is ${config.maxAttempts}). The last one stopped at ${lastFail?.reached ?? 'an unknown step'}. Fix the cause, then run npm run retry -- ${id}.`
        : (() => {
            const builds = countedBuilds(db, id).length;
            return `Stuck: ${plural(builds, 'build')} failed in all (the limit is ${config.maxBuilds}), counting ${builds - counted.size} that an engine rollback stopped counting as attempts. Fix the cause, then run npm run retry -- ${id}.`;
          })();
      break;
    case 'parked':
      headline = `Parked: ${db.getState(`parked:${id}`)}. Strengthen its hidden checks, then run npm run retry -- ${id}.`;
      break;
    case 'blocked':
      headline = 'Blocked: it has no hidden checks yet, so the factory won\'t build it.';
      break;
    default: {
      const ahead = items.filter((i) => i !== it && items.indexOf(i) < items.indexOf(it) && itemStatus(db, i, config.maxAttempts) === 'pending').length;
      headline = `Waiting to be built: ${ahead ? `${plural(ahead, 'item')} ahead of it` : 'next in line'}${counted.size ? `, ${plural(counted.size, 'failed build')} so far` : ''}.`;
    }
  }

  return {
    id: it.id,
    title: it.title,
    source: it.source,
    requested: it.source === 'human' && it.examinerChecks,
    status,
    headline,
    goal: section(it.body, 'Goal'),
    why: section(it.body, 'Why'),
    effect: section(it.body, 'Observable effect'),
    body: it.body,
    hiddenChecks: it.holdout.length,
    built,
    attempts,
  };
}

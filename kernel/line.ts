// One snapshot of "the factory line" for the watch page: where the current work
// is, what each item went through, what needs a person, and today's numbers.
// Pure read of the database and backlog; never writes.
import fs from 'node:fs';
import { config } from './config.ts';
import type { EventRow, FactoryDb, JobRow } from './db.ts';
import { countedBuilds, itemStatus, type BacklogItem, type ItemStatus } from './backlog.ts';
import { shouldPropose } from './selfbacklog.ts';
import { spentToday } from './agent.ts';
import { queuedRequests } from './requests.ts';

export const STATIONS = [
  { key: 'backlog', label: 'Backlog', who: '' },
  { key: 'propose', label: 'Propose', who: 'proposer' },
  { key: 'examine', label: 'Hidden checks', who: 'examiner' },
  { key: 'build', label: 'Build', who: 'builder' },
  { key: 'gates', label: 'Gates', who: 'kernel' },
  { key: 'calibrate', label: 'Plant bugs', who: 'kernel' },
  { key: 'merge', label: 'Merge', who: 'kernel' },
] as const;
export type StationKey = (typeof STATIONS)[number]['key'];

const PHASE_STATION: Record<string, StationKey> = {
  proposing: 'propose',
  examining: 'examine',
  setup: 'build',
  building: 'build',
  committing: 'build',
  verifying: 'gates',
  reverifying: 'gates',
  calibrating: 'calibrate',
  strengthening: 'calibrate',
  merging: 'merge',
};

export const GATES = ['scope', 'tests', 'holdout', 'regression'] as const;

export interface LineItem {
  id: string;
  title: string;
  source: 'human' | 'factory';
  status: ItemStatus;
  attempts: number; // failed attempts
  checks: number | null; // latest share of planted bugs caught
  endedAt: StationKey | null; // where a stuck/parked item stopped
  note: string | null; // why it stopped
  path: string[]; // what it went through, in order
}

export interface Line {
  now: number;
  factory: {
    state: 'running' | 'paused' | 'stopped' | 'halted';
    phase: string;
    since: number | null;
    pausedUntil: number | null;
    reason: string | null;
  };
  usage: { windows: { name: string; pct: number; resetsAt: number | null }[]; extra: string } | null;
  spend: { spent: number; cap: number } | null; // today's API-key spend (API-key mode, or anything billed today)
  current: null | {
    kind: 'job' | 'proposal';
    station: StationKey;
    who: string;
    item: string | null;
    title: string;
    attempt: number | null;
    stationSince: number;
    startedAt: number;
    activity: { what: string; at: number } | null;
    doing: string | null;
    gates: Record<string, 'pass' | 'fail' | 'running' | 'waiting'>;
    calibration: { killed: number; total: number; score: number } | null;
    examRound: number | null;
  };
  items: LineItem[];
  hopper: { id: string; title: string; source: string }[];
  queued: { title: string; at: number }[]; // requests from npm run add, waiting for hidden checks
  shipped: { id: string; title: string; at: number; minutes: number; path: string[] }[];
  needsYou: { level: 'stop' | 'warn' | 'info'; text: string }[];
  counters: { mergedToday: number; startedToday: number; failedToday: number; firstTry: number | null; medianMinutes: number | null; merged: number };
  feed: { ts: number; job: number | null; text: string; tone: 'ok' | 'bad' | 'warn' | 'dim' | '' }[];
}

const parse = (e: EventRow): Record<string, any> => {
  try {
    return JSON.parse(e.data);
  } catch {
    return {};
  }
};

function midnight(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function eventsOf(db: FactoryDb, kinds: string[], limit = 5000): EventRow[] {
  const q = `select * from events where kind in (${kinds.map(() => '?').join(',')}) order by id desc limit ?`;
  return (db.db.prepare(q).all(...kinds, limit) as unknown as EventRow[]).reverse();
}

function endStation(failure: string | null): StationKey {
  const f = failure ?? '';
  if (/^parked:|hidden checks passed once/.test(f)) return 'calibrate';
  if (/^gate "|^after rebasing/.test(f)) return 'gates';
  if (/rebase|fast-forward/.test(f)) return 'merge';
  return 'build';
}

export function describeEvent(kind: string, d: Record<string, any>): { text: string; tone: Line['feed'][number]['tone'] } | null {
  switch (kind) {
    case 'job_start': return { text: `started item ${d.item} "${d.title}" (try ${d.attempt})`, tone: '' };
    case 'tool': return { text: `${d.role ?? 'builder'}: ${d.name} ${d.target ?? ''}`.trim(), tone: 'dim' };
    case 'say': return { text: `“${String(d.text).split('\n')[0].slice(0, 140)}”`, tone: 'dim' };
    case 'gate': return { text: `gate ${d.gate} ${d.ok ? 'passed' : 'FAILED'}`, tone: d.ok ? 'ok' : 'bad' };
    case 'calibration': return { text: `hidden checks caught ${d.killed}/${d.total} planted bugs (${Math.round(d.score * 100)}%)`, tone: d.score >= config.minKillRate ? 'ok' : 'warn' };
    case 'job_end': return { text: `job ${d.status}${d.failure ? ': ' + String(d.failure).split('\n')[0].slice(0, 120) : ''}`, tone: d.status === 'merged' ? 'ok' : d.status === 'failed' ? 'bad' : 'warn' };
    case 'merge': return { text: `merged ${String(d.sha).slice(0, 8)} into main`, tone: 'ok' };
    case 'proposal':
      return d.outcome === 'proposed'
        ? { text: `proposer: ${d.id} "${d.title}"`, tone: '' }
        : d.outcome === 'skip'
          ? { text: 'proposer found nothing worth doing right now', tone: 'dim' }
          : { text: `proposal ${d.outcome}${d.title ? ` "${d.title}"` : ''}: ${d.reason ?? (d.errors ?? []).join('; ')}`, tone: 'warn' };
    case 'exam': return { text: d.ok ? `examiner: ${d.tests} hidden checks accepted (all fail on main)` : `examiner round ${d.round} rejected: ${String(d.reason).split('\n')[0].slice(0, 100)}`, tone: d.ok ? 'ok' : 'warn' };
    case 'request':
      return d.outcome === 'queued'
        ? { text: `you asked for "${d.title}" (npm run add)`, tone: '' }
        : d.outcome === 'examining'
          ? { text: `your request: ${d.id} "${d.title}"`, tone: '' }
          : d.outcome === 'error'
            ? { text: `your request "${d.title}" hit an error and stays queued: ${d.reason}`, tone: 'warn' }
            : { text: `your request${d.title ? ` "${d.title}"` : ''} was dropped: ${d.reason}`, tone: 'warn' };
    case 'item_added': return { text: `added backlog ${d.id} "${d.title}"`, tone: 'ok' };
    case 'item_parked': return { text: `parked ${d.item}: ${d.reason}`, tone: 'warn' };
    case 'pause': return { text: `paused until ${new Date(d.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ${d.reason}`, tone: 'warn' };
    case 'hard_stop': return { text: `STOPPED: ${d.reason}`, tone: 'bad' };
    case 'agent_result': return { text: `${d.role ?? 'builder'} session ${d.outcome} · ${d.turns} turns`, tone: d.outcome === 'done' ? 'dim' : 'warn' };
    case 'api_retry': return { text: `API retry ${d.attempt}${d.error ? ` (${d.error})` : ''}`, tone: 'warn' };
    case 'factory_start': return { text: 'factory started', tone: '' };
    case 'factory_stop': return { text: `factory stopped: ${d.reason}`, tone: 'warn' };
    default: return null;
  }
}

export function buildLine(db: FactoryDb, items: BacklogItem[], opts: { now?: number; stopFile?: string; requestsDir?: string } = {}): Line {
  const now = opts.now ?? Date.now();
  const today = midnight(now);
  const jobs = db.jobs();
  const state = (k: string) => db.getState(k);

  // ── factory ──
  const hb = Number(state('heartbeat') ?? 0);
  const alive = hb > 0 && now - hb < 20_000;
  const pausedUntil = Number(state('paused_until') ?? 0) || null;
  const stopFile = opts.stopFile ?? config.stopFile;
  const stop = fs.existsSync(stopFile) ? fs.readFileSync(stopFile, 'utf8').trim().replace(/^\S+\s/, '') : null;
  const lastStart = eventsOf(db, ['factory_start'], 1)[0];
  const phase = state('phase') ?? 'stopped';
  const factory: Line['factory'] = {
    state: alive ? (pausedUntil && pausedUntil > now ? 'paused' : 'running') : stop ? 'halted' : 'stopped',
    phase: alive ? phase : 'stopped',
    since: alive && lastStart ? lastStart.ts : null,
    pausedUntil: pausedUntil && pausedUntil > now ? pausedUntil : null,
    reason: alive ? (pausedUntil && pausedUntil > now ? state('paused_reason') ?? null : null) : stop,
  };

  // ── usage ──
  let usage: Line['usage'] = null;
  try {
    const u = JSON.parse(state('usage') ?? 'null');
    if (u) {
      usage = {
        windows: Object.entries(u.unifiedWindows ?? {}).map(([name, w]: [string, any]) => ({ name, pct: Math.round((w.utilization ?? 0) * 100), resetsAt: w.resetsAt ? w.resetsAt * 1000 : null })),
        extra: u.isUsingOverage ? 'in use' : ['rejected', 'disabled'].includes(u.overageStatus) ? 'off' : String(u.overageStatus ?? 'unknown'),
      };
    }
  } catch {}

  const spent = spentToday(db, now);
  const spend: Line['spend'] = config.apiKeyHelper || spent > 0 ? { spent, cap: config.maxUsdPerDay } : null;

  // ── per-item history ──
  const history = eventsOf(db, ['proposal', 'exam', 'item_added', 'calibration', 'job_end', 'item_parked']);
  const byItem = new Map<string, { kind: string; d: Record<string, any>; job: number | null }[]>();
  const jobItem = new Map(jobs.map((j) => [j.id, j.item_id]));
  for (const e of history) {
    const d = parse(e);
    const id = d.item ?? d.id ?? (e.job_id !== null ? jobItem.get(e.job_id) : undefined);
    if (!id) continue;
    if (!byItem.has(id)) byItem.set(id, []);
    byItem.get(id)!.push({ kind: e.kind, d, job: e.job_id });
  }

  const pathOf = (item: BacklogItem): string[] => {
    const p: string[] = [];
    const hist = byItem.get(item.id) ?? [];
    if (item.examinerChecks) {
      p.push(item.source === 'factory' ? 'proposed' : 'requested by you');
      const exams = hist.filter((h) => h.kind === 'exam' && h.d.round !== 'strengthen');
      const ok = exams.find((h) => h.d.ok);
      if (ok) p.push(`${ok.d.tests} hidden checks${exams.length > 1 ? ` (round ${exams.length})` : ''}`);
    } else p.push('written by you');
    for (const j of jobs.filter((x) => x.item_id === item.id)) {
      if (j.status === 'merged') p.push(j.attempt > 1 ? `built (try ${j.attempt})` : 'built', 'gates ✓');
      else if (j.status === 'failed') p.push(`try ${j.attempt} failed at ${endStation(j.failure)}`);
      else if (j.status === 'limited') p.push('usage limit');
      else if (j.status === 'running') p.push(`in progress (try ${j.attempt})`);
      else if (j.status === 'aborted' && /^parked/.test(j.failure ?? '')) p.push('built', 'gates ✓');
      const cals = hist.filter((h) => h.kind === 'calibration' && h.job === j.id);
      if (cals.length > 1) p.push('checks strengthened');
      const cal = cals.at(-1);
      if (cal) p.push(`${Math.round(cal.d.score * 100)}% bugs caught`);
      if (j.status === 'merged') p.push('merged');
      if (j.status === 'aborted' && /^parked/.test(j.failure ?? '')) p.push('parked');
    }
    return p;
  };

  const lineItems: LineItem[] = items.map((it) => {
    const st = itemStatus(db, it, config.maxAttempts);
    const its = jobs.filter((j) => j.item_id === it.id);
    const cal = (byItem.get(it.id) ?? []).filter((h) => h.kind === 'calibration').at(-1);
    const last = its.at(-1);
    const parked = state(`parked:${it.id}`) ?? null;
    return {
      id: it.id,
      title: it.title,
      source: it.source,
      status: st,
      attempts: its.filter((j) => j.status === 'failed' && j.id > Number(state(`retry_after:${it.id}`) ?? 0)).length,
      checks: cal ? cal.d.score : null,
      endedAt: st === 'stuck' ? endStation(last?.failure ?? null) : st === 'parked' ? 'calibrate' : null,
      note: st === 'parked' ? parked : st === 'stuck' ? (last?.failure ?? '').split('\n')[0] : st === 'blocked' ? 'no hidden checks in holdout/' : null,
      path: pathOf(it),
    };
  });

  // ── current work ──
  let current: Line['current'] = null;
  const running = alive ? jobs.filter((j) => j.status === 'running').at(-1) : undefined;
  let act: { what: string; at: number } | null = null;
  try {
    act = JSON.parse(state('activity') ?? 'null');
  } catch {}
  // Quiet time counts only while an agent session runs: from its agent_init, or its last output after that.
  // Before a session starts (setup, gates) there is nothing to be quiet; activity from earlier sessions is ignored.
  const fresh = (a: typeof act, init: EventRow | undefined) => (!init ? null : a && a.at >= init.ts ? a : { what: 'no output yet', at: init.ts });
  if (running) {
    const evs = db.recentEvents(400, running.id).reverse();
    const lastPhase = evs.filter((e) => e.kind === 'phase').at(-1);
    const station = PHASE_STATION[running.phase] ?? 'build';
    const gates: Record<string, 'pass' | 'fail' | 'running' | 'waiting'> = Object.fromEntries(GATES.map((g) => [g, 'waiting']));
    const verifyStart = evs.filter((e) => e.kind === 'phase' && /verifying/.test(parse(e).phase)).at(-1);
    if (verifyStart) {
      for (const e of evs.filter((x) => x.kind === 'gate' && x.id > verifyStart.id)) {
        const d = parse(e);
        gates[d.gate] = d.ok ? 'pass' : 'fail';
      }
      if (station === 'gates') {
        const next = GATES.find((g) => gates[g] === 'waiting');
        if (next) gates[next] = 'running';
      }
    }
    const cal = evs.filter((e) => e.kind === 'calibration').at(-1);
    const lastTool = evs.filter((e) => e.kind === 'tool').at(-1);
    const item = items.find((i) => i.id === running.item_id);
    current = {
      kind: 'job',
      station,
      who: STATIONS.find((s) => s.key === station)!.who + (running.phase === 'strengthening' ? ' + examiner' : ''),
      item: running.item_id,
      title: item?.title ?? running.item_id,
      attempt: running.attempt,
      stationSince: lastPhase?.ts ?? running.started_at,
      startedAt: running.started_at,
      activity: station === 'build' || running.phase === 'strengthening'
        ? fresh(act, evs.filter((e) => e.kind === 'agent_init' && e.ts >= (lastPhase?.ts ?? running.started_at)).at(-1))
        : null,
      doing: running.phase === 'strengthening' ? 'examiner strengthening the hidden checks' : station === 'build' && lastTool ? `${parse(lastTool).name} ${parse(lastTool).target ?? ''}`.trim() : null,
      gates,
      calibration: cal ? { killed: parse(cal).killed, total: parse(cal).total, score: parse(cal).score } : null,
      examRound: null,
    };
  } else if (alive && (phase === 'proposing' || phase === 'examining')) {
    const recent = eventsOf(db, ['proposal', 'request', 'exam', 'phase', 'factory_start', 'job_end'], 40);
    // The item being examined: the proposer's, or one you queued with npm run add.
    const lastProposal = recent.filter((e) => (e.kind === 'proposal' && parse(e).outcome === 'proposed') || (e.kind === 'request' && parse(e).outcome === 'examining')).at(-1);
    const sinceEv = recent.at(-1);
    const examining = phase === 'examining' && lastProposal;
    const tools = eventsOf(db, ['tool'], 1)[0];
    current = {
      kind: 'proposal',
      station: examining ? 'examine' : 'propose',
      who: examining ? 'examiner' : 'proposer',
      item: examining ? parse(lastProposal!).id : null,
      title: examining ? parse(lastProposal!).title : 'choosing the next item',
      attempt: null,
      stationSince: (examining ? lastProposal!.ts : sinceEv?.ts) ?? now,
      startedAt: (examining ? lastProposal!.ts : sinceEv?.ts) ?? now,
      activity: fresh(act, eventsOf(db, ['agent_init'], 1).filter((e) => e.job_id === null && e.ts >= ((examining ? lastProposal!.ts : sinceEv?.ts) ?? 0))[0]),
      doing: tools ? `${parse(tools).name} ${parse(tools).target ?? ''}`.trim() : null,
      gates: {},
      calibration: null,
      examRound: examining ? recent.filter((e) => e.kind === 'exam' && e.id > lastProposal!.id).length + 1 : null,
    };
  }

  // ── panels ──
  const hopper = lineItems.filter((i) => i.status === 'pending').map((i) => ({ id: i.id, title: i.title, source: i.source }));
  const mergedJobs = jobs.filter((j) => j.status === 'merged');
  const shipped = mergedJobs
    .filter((j) => (j.ended_at ?? 0) >= today)
    .reverse()
    .map((j) => {
      const li = lineItems.find((i) => i.id === j.item_id);
      const first = jobs.find((x) => x.item_id === j.item_id)!;
      return { id: j.item_id, title: li?.title ?? j.item_id, at: j.ended_at!, minutes: Math.round(((j.ended_at ?? now) - first.started_at) / 6000) / 10, path: li?.path ?? [] };
    });

  const needsYou: Line['needsYou'] = [];
  if (factory.state === 'halted') needsYou.push({ level: 'stop', text: `Factory stopped: ${stop}. Delete .factory/STOP to start it again.` });
  else if (factory.state === 'stopped') needsYou.push({ level: 'info', text: 'Factory is not running. Start it with npm run factory.' });
  if (factory.state === 'paused') needsYou.push({ level: 'info', text: `Paused until ${new Date(factory.pausedUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ${factory.reason}` });
  for (const i of lineItems) {
    if (i.status === 'stuck') needsYou.push({ level: 'warn', text: `${i.id} "${i.title}" is stuck after ${i.attempts >= config.maxAttempts ? `${i.attempts} tries` : `${countedBuilds(db, i.id).length} builds`}: ${i.note}` });
    if (i.status === 'parked') needsYou.push({ level: 'warn', text: `${i.id} "${i.title}" is parked: ${i.note}` });
    if (i.status === 'blocked') needsYou.push({ level: 'warn', text: `${i.id} "${i.title}" has no hidden checks, so it won't be built.` });
  }
  const can = shouldPropose(db);
  if (!can.ok && /^halted/.test(can.reason)) needsYou.push({ level: 'warn', text: `Proposals ${can.reason}` });
  if (current?.activity && now - current.activity.at > 5 * 60_000) {
    needsYou.push({ level: 'warn', text: `The ${current.who} has been quiet for ${Math.round((now - current.activity.at) / 60_000)} min (flagged after 5).` });
  }

  const startedToday = jobs.filter((j) => j.started_at >= today);
  const mergedItems = new Map<string, JobRow>();
  for (const j of mergedJobs) mergedItems.set(j.item_id, j);
  const durations = [...mergedItems.values()]
    .map((j) => ((j.ended_at ?? 0) - jobs.find((x) => x.item_id === j.item_id)!.started_at) / 60_000)
    .sort((a, b) => a - b);
  const counters: Line['counters'] = {
    mergedToday: shipped.length,
    startedToday: startedToday.length,
    failedToday: startedToday.filter((j) => j.status === 'failed').length,
    firstTry: mergedItems.size ? [...mergedItems.values()].filter((j) => j.attempt === 1).length / mergedItems.size : null,
    medianMinutes: durations.length ? Math.round(durations[Math.floor((durations.length - 1) / 2)] * 10) / 10 : null,
    merged: mergedItems.size,
  };

  const feed: Line['feed'] = [];
  const feedKinds = ['job_start', 'tool', 'say', 'gate', 'calibration', 'job_end', 'merge', 'proposal', 'request', 'exam', 'item_added', 'item_parked', 'pause', 'hard_stop', 'agent_result', 'api_retry', 'factory_start', 'factory_stop'];
  for (const e of eventsOf(db, feedKinds, 40)) {
    const t = describeEvent(e.kind, parse(e));
    if (t) feed.push({ ts: e.ts, job: e.job_id, ...t });
  }
  feed.reverse();

  const queued = queuedRequests(opts.requestsDir).flatMap((q) => (q.req ? [{ title: q.req.title, at: q.req.queuedAt }] : []));
  return { now, factory, usage, spend, current, items: lineItems, hopper, queued, shipped, needsYou, counters, feed };
}

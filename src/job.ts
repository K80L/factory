// Explains one job: its row, phase timeline, gates, sessions, tools, calibration runs and failure.
// Usage: node src/job.ts --db <path> [--json] <job-id>
import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import type { EventRow, JobRow } from '../kernel/db.ts';
import { classifyFailure } from './failures.ts';

const USAGE = 'usage: node src/job.ts --db <path> [--json] <job-id>';
const UNSUCCESSFUL = new Set(['failed', 'limited', 'errored', 'aborted']);

export interface Explanation {
  job: {
    id: number;
    item: string;
    attempt: number;
    status: string;
    branch: string | null;
    started_at: number;
    ended_at: number | null;
    minutes: number | null;
    cost_usd: number;
    turns: number;
    commit_sha: string | null;
  };
  failure: string | null;
  cause: string | null;
  phases: { phase: string; ts: number; ms: number | null }[];
  gates: { gate: string; ok: boolean; ms: number | null; after: string | null; detail: string }[];
  sessions: { role: string; outcome: string | null; turns: number; cost_usd: number }[];
  tools: { name: string; calls: number }[];
  calibrations: { score: number; killed: number; total: number }[];
  retries: number;
}

type Data = Record<string, unknown>;

function parseData(text: unknown): Data {
  if (typeof text !== 'string') return {};
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {};
  } catch {
    return {};
  }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

export function explainJob(job: JobRow, events: EventRow[]): Explanation {
  const sorted = [...events].sort((a, b) => a.id - b.id);
  const ended = job.ended_at ?? null;
  const failure = job.failure ?? null;
  const phases: Explanation['phases'] = [];
  const gates: Explanation['gates'] = [];
  const sessions: Explanation['sessions'] = [];
  const calibrations: Explanation['calibrations'] = [];
  const toolCounts = new Map<string, number>();
  let retries = 0;

  for (const e of sorted) {
    const d = parseData(e.data);
    switch (e.kind) {
      case 'phase':
        phases.push({ phase: str(d.phase, '?'), ts: e.ts, ms: null });
        break;
      case 'gate': {
        const detail = typeof d.detail === 'string' ? d.detail.split('\n')[0].slice(0, 200) : '';
        gates.push({
          gate: str(d.gate, '?'),
          ok: d.ok === true,
          ms: finite(d.ms) ? d.ms : null,
          after: typeof d.after === 'string' ? d.after : null,
          detail,
        });
        break;
      }
      case 'agent_result':
        sessions.push({
          role: typeof d.role === 'string' && d.role !== '' ? d.role : 'builder',
          outcome: typeof d.outcome === 'string' ? d.outcome : null,
          turns: finite(d.turns) ? d.turns : 0,
          cost_usd: finite(d.cost_usd) ? d.cost_usd : 0,
        });
        break;
      case 'tool': {
        const name = typeof d.name === 'string' && d.name !== '' ? d.name : 'unknown';
        toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1);
        break;
      }
      case 'calibration': {
        const killed = finite(d.killed) ? d.killed : 0;
        const total = finite(d.total) ? d.total : 0;
        const score = finite(d.score) ? d.score : total > 0 ? killed / total : 0;
        calibrations.push({ score, killed, total });
        break;
      }
      case 'api_retry':
        retries++;
        break;
    }
  }

  for (let i = 0; i < phases.length; i++) {
    const next = phases[i + 1];
    phases[i].ms = next ? next.ts - phases[i].ts : ended !== null ? ended - phases[i].ts : null;
  }

  const tools = [...toolCounts].map(([name, calls]) => ({ name, calls }));
  tools.sort((a, b) => b.calls - a.calls || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return {
    job: {
      id: job.id,
      item: job.item_id,
      attempt: job.attempt,
      status: job.status,
      branch: job.branch ?? null,
      started_at: job.started_at,
      ended_at: ended,
      minutes: ended === null ? null : Math.round(((ended - job.started_at) / 60000) * 10) / 10,
      cost_usd: job.cost_usd,
      turns: job.turns,
      commit_sha: job.commit_sha ?? null,
    },
    failure,
    cause: UNSUCCESSFUL.has(job.status) ? classifyFailure(job.status, failure) : null,
    phases,
    gates,
    sessions,
    tools,
    calibrations,
    retries,
  };
}

function utc(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function renderText(x: Explanation): string {
  const j = x.job;
  const lines = [
    `# Job ${j.id} (item ${j.item}, attempt ${j.attempt}): ${j.status}`,
    `Started: ${utc(j.started_at)}  Minutes: ${j.minutes === null ? '-' : j.minutes.toFixed(1)}  Cost: $${j.cost_usd.toFixed(2)}  Turns: ${j.turns}`,
    `Cause: ${x.cause ?? '-'}`,
  ];
  if (x.failure !== null) lines.push('', '## Failure', ...x.failure.split('\n').slice(0, 20));

  lines.push('', '## Phases');
  if (!x.phases.length) lines.push('(none)');
  for (const p of x.phases) lines.push(`- ${p.phase} ${p.ms === null ? '-' : `${(p.ms / 1000).toFixed(1)}s`}`);

  lines.push('', '## Gates');
  if (!x.gates.length) lines.push('(none)');
  for (const g of x.gates) {
    let line = `- ${g.gate} ${g.ok ? 'PASS' : 'FAIL'}`;
    if (g.after !== null) line += ` (after ${g.after})`;
    if (!g.ok && g.detail !== '') line += `: ${g.detail}`;
    lines.push(line);
  }

  lines.push('', '## Sessions');
  if (!x.sessions.length) lines.push('(none)');
  for (const s of x.sessions) lines.push(`- ${s.role} ${s.outcome ?? '-'} turns=${s.turns} cost=$${s.cost_usd.toFixed(2)}`);

  lines.push('', '## Tools');
  if (!x.tools.length) lines.push('(none)');
  for (const t of x.tools) lines.push(`- ${t.name} ${t.calls}`);

  if (x.calibrations.length) {
    lines.push('', '## Calibration');
    for (const c of x.calibrations) lines.push(`- ${c.killed}/${c.total} (${Math.round(c.score * 100)}%)`);
  }

  if (x.retries > 0) lines.push('', `API retries: ${x.retries}`);
  return `${lines.join('\n')}\n`;
}

export function parseArgs(args: string[]): { db: string; json: boolean; id: number } {
  let db: string | undefined;
  let json = false;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--db') {
      const v = args[++i];
      if (v === undefined || v.startsWith('--')) throw new Error('--db needs a value');
      db = v;
    } else if (a.startsWith('--')) throw new Error(`unknown flag: ${a}`);
    else positionals.push(a);
  }
  if (db === undefined) throw new Error('--db is required');
  if (positionals.length === 0) throw new Error('a job id is required');
  if (positionals.length > 1) throw new Error('exactly one job id is allowed');
  if (!/^[1-9]\d*$/.test(positionals[0])) throw new Error(`bad job id: ${positionals[0]}`);
  if (!fs.statSync(db, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${db}`);
  return { db, json, id: Number(positionals[0]) };
}

function main(args: string[]): number {
  let opts: ReturnType<typeof parseArgs>;
  try {
    opts = parseArgs(args);
  } catch (err) {
    process.stderr.write(`job: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  const db = new FactoryDb(opts.db, { readOnly: true });
  let out: string;
  try {
    const job = db.job(opts.id);
    if (!job) {
      process.stderr.write(`job: no job with id ${opts.id}\n`);
      return 1;
    }
    const events = db.recentEvents(Number.MAX_SAFE_INTEGER, opts.id).reverse();
    const x = explainJob(job, events);
    out = opts.json ? `${JSON.stringify(x)}\n` : renderText(x);
  } finally {
    db.close();
  }
  process.stdout.write(out);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

// Proposal funnel: what happens to the factory's self-proposed backlog items before any build.
// Usage: node src/proposals.ts --db <path> [--since <date>] [--json]
import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import type { EventRow } from '../kernel/db.ts';
import { parseSince } from './report.ts';

const USAGE = 'usage: node src/proposals.ts --db <path> [--since <date>] [--project <name>] [--json]';

export type ProposalOutcome = 'accepted' | 'rejected' | 'invalid' | 'skip' | 'pending';

export interface ExamRound {
  round: number;
  ok: boolean;
  tests: number | null;
  fail: number | null;
  reason: string | null;
}

export interface Proposal {
  ts: number;
  outcome: ProposalOutcome;
  id: string | null;
  title: string | null;
  rounds: number;
  reason: string | null;
  exams: ExamRound[];
}

export interface ProposalSummary {
  total: number;
  outcomes: Record<ProposalOutcome, number>;
  examRounds: { total: number; ok: number; failed: number };
  firstRound: { passed: number; of: number };
  strengthen: { runs: number; ok: number };
  proposals: Proposal[];
}

type Data = Record<string, unknown>;

function parseData(text: string): Data {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

/** Groups proposal, exam and item_added events into proposals. Pure. */
export function summarizeProposals(events: EventRow[], since?: number, project?: string): ProposalSummary {
  const from = since ?? -Infinity;
  const sorted = [...events].sort((a, b) => a.id - b.id);
  const all: Proposal[] = [];
  let open: Proposal | null = null; // an open `proposed` proposal
  const strengthen = { runs: 0, ok: 0 };

  for (const e of sorted) {
    if (e.kind !== 'proposal' && e.kind !== 'exam' && e.kind !== 'item_added') continue;
    const d = parseData(e.data);
    if (project !== undefined && (typeof d.project === 'string' ? d.project : 'factory') !== project) continue;
    if (e.kind === 'proposal') {
      const outcome = d.outcome;
      if (outcome === 'skip' || outcome === 'invalid' || outcome === 'proposed') {
        open = null;
        const p: Proposal = { ts: e.ts, outcome: 'pending', id: null, title: null, rounds: 0, reason: null, exams: [] };
        if (outcome === 'skip') {
          p.outcome = 'skip';
          p.reason = str(d.rationale);
        } else if (outcome === 'invalid') {
          p.outcome = 'invalid';
          p.title = str(d.title);
          p.reason = Array.isArray(d.errors) ? d.errors.map((x) => String(x)).join('; ') : null;
        } else {
          p.id = idOf(d.id);
          p.title = str(d.title);
          if (p.id !== null) open = p;
        }
        all.push(p);
      } else if (outcome === 'rejected' && open && idOf(d.id) === open.id) {
        open.outcome = 'rejected';
        open.reason = str(d.reason);
      }
    } else if (e.kind === 'exam') {
      if (d.round === 'strengthen') {
        if (e.ts >= from) {
          strengthen.runs++;
          if (d.ok === true) strengthen.ok++;
        }
      } else if (typeof d.round === 'number' && open && idOf(d.id) === open.id) {
        open.exams.push({ round: d.round, ok: d.ok === true, tests: num(d.tests), fail: num(d.fail), reason: str(d.reason) });
        open.rounds = open.exams.length;
      }
    } else if (open && idOf(d.id) === open.id) {
      open.outcome = 'accepted';
      open.reason = null;
    }
  }

  const proposals = all.filter((p) => p.ts >= from);
  const outcomes: Record<ProposalOutcome, number> = { accepted: 0, rejected: 0, invalid: 0, skip: 0, pending: 0 };
  const examRounds = { total: 0, ok: 0, failed: 0 };
  const firstRound = { passed: 0, of: 0 };
  for (const p of proposals) {
    outcomes[p.outcome]++;
    for (const x of p.exams) {
      examRounds.total++;
      if (x.ok) examRounds.ok++;
      else examRounds.failed++;
    }
    if (p.exams.length) {
      firstRound.of++;
      if (p.exams[0].ok) firstRound.passed++;
    }
  }
  return { total: proposals.length, outcomes, examRounds, firstRound, strengthen, proposals };
}

/** Makes a value safe for one markdown table cell. */
export function cell(v: string | number | null): string {
  if (v === null) return '-';
  const s = String(v).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

const row = (cells: (string | number | null)[]): string => `| ${cells.map(cell).join(' | ')} |`;
const minute = (ts: number): string => `${new Date(ts).toISOString().slice(0, 16)}Z`;

export function renderText(s: ProposalSummary, project?: string): string {
  const o = s.outcomes;
  const lines = [
    `Proposals: ${s.total} (accepted ${o.accepted}, rejected ${o.rejected}, invalid ${o.invalid}, skip ${o.skip}, pending ${o.pending})`,
    `Exam rounds: ${s.examRounds.total} (ok ${s.examRounds.ok}, failed ${s.examRounds.failed}); first round passed: ${s.firstRound.passed} of ${s.firstRound.of}`,
    `Strengthen runs: ${s.strengthen.runs} (ok ${s.strengthen.ok})`,
    '',
    '| time | outcome | id | title | rounds | reason |',
    '|---|---|---|---|---|---|',
    ...s.proposals.map((p) => row([minute(p.ts), p.outcome, p.id, p.title, p.rounds, p.reason])),
  ];
  if (project !== undefined) lines.splice(1, 0, `Project: ${project}`);
  const failed = s.proposals.flatMap((p) => p.exams.filter((x) => !x.ok).map((x) => row([p.id, x.round, x.tests, x.fail, x.reason])));
  if (failed.length) {
    lines.push('', '## Failed exam rounds', '| id | round | tests | fail | reason |', '|---|---|---|---|---|', ...failed);
  }
  return `${lines.join('\n')}\n`;
}

export function parseArgs(args: string[]): { db: string; since?: number; json: boolean; project?: string } {
  let db: string | undefined;
  let since: number | undefined;
  let json = false;
  let project: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag !== '--db' && flag !== '--since' && flag !== '--project') throw new Error(`unknown argument: ${flag}`);
    const value = args[++i];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--db') db = value;
    else if (flag === '--project') project = value;
    else since = parseSince(value);
  }
  if (db === undefined) throw new Error('--db is required');
  return { db, since, json, project };
}

export function main(args: string[]): number {
  let out: string;
  try {
    const { db: file, since, json, project } = parseArgs(args);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${file}`);
    const db = new FactoryDb(file, { readOnly: true });
    try {
      const hasEvents = db.db.prepare("select 1 from sqlite_master where type = 'table' and name = 'events'").get() !== undefined;
      const events = hasEvents
        ? (db.db
            .prepare("select id, ts, job_id, kind, data from events where kind in ('proposal', 'exam', 'item_added') order by id")
            .all() as unknown as EventRow[])
        : [];
      const summary = summarizeProposals(events, since, project);
      out = json ? `${JSON.stringify(project === undefined ? summary : { ...summary, project })}\n` : renderText(summary, project);
    } finally {
      db.close();
    }
  } catch (err) {
    process.stderr.write(`proposals: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  process.stdout.write(out);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

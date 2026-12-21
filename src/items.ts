// Item status: which backlog items are stuck and why.
// Usage: node src/items.ts --db <path> --backlog <dir> [--holdout <dir>] [--max-attempts <n>] [--status <s>] [--project <name>] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { FactoryDb } from '../kernel/db.ts';
import type { JobRow } from '../kernel/db.ts';
import { parseItem } from '../kernel/backlog.ts';
import type { BacklogItem, ItemStatus } from '../kernel/backlog.ts';

const USAGE =
  'usage: node src/items.ts --db <path> --backlog <dir> [--holdout <dir>] [--max-attempts <n>] [--status <s>] [--project <name>] [--json]';

export const STATUSES: ItemStatus[] = ['done', 'running', 'pending', 'blocked', 'stuck', 'parked'];

export interface ItemReport {
  id: string;
  title: string;
  source: 'human' | 'factory';
  priority: number;
  status: ItemStatus;
  jobs: number;
  failed: number;
  attempts_left: number;
  last: { job: number; status: string; failure: string | null } | null;
  parked_reason: string | null;
  reason: string;
}

export interface InvalidFile {
  file: string;
  error: string;
}

export interface Result {
  project?: string;
  max_attempts: number;
  counts: Record<ItemStatus, number>;
  items: ItemReport[];
  invalid: InvalidFile[];
}

export interface Options {
  holdoutDir?: string;
  maxAttempts: number;
  status?: ItemStatus;
  project?: string;
}

export interface Source {
  jobsForItem(id: string): JobRow[];
  getState(key: string): string | undefined;
}

const firstLine = (s: string): string => s.split('\n')[0].replace(/\r$/, '');

/** Reads the backlog dir; returns valid items (in kernel order) and invalid files. */
export function readBacklog(
  backlogDir: string,
  holdoutDir: string | undefined,
): { items: { item: BacklogItem; hasChecks: boolean }[]; invalid: InvalidFile[] } {
  const holdouts =
    holdoutDir !== undefined && fs.existsSync(holdoutDir) && fs.statSync(holdoutDir).isDirectory()
      ? fs.readdirSync(holdoutDir)
      : [];
  const items: { item: BacklogItem; hasChecks: boolean }[] = [];
  const invalid: InvalidFile[] = [];
  for (const name of fs.readdirSync(backlogDir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('_')) continue;
    const file = path.join(backlogDir, name);
    if (!fs.statSync(file).isFile()) continue;
    let item: BacklogItem;
    try {
      item = parseItem(file, fs.readFileSync(file, 'utf8'));
    } catch (e) {
      invalid.push({ file: name, error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const hasChecks =
      holdoutDir === undefined ||
      holdouts.some((h) => h.endsWith('.test.ts') && (h.startsWith(`${item.id}-`) || h.startsWith(`${item.id}.`)));
    items.push({ item, hasChecks });
  }
  items.sort((a, b) => a.item.priority - b.item.priority || a.item.id.localeCompare(b.item.id));
  invalid.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { items, invalid };
}

/** Builds the report for one item, following kernel itemStatus rules. */
export function describeItem(db: Source, item: BacklogItem, hasChecks: boolean, maxAttempts: number, project?: string): ItemReport {
  const prefix = project ? `${project}:` : '';
  const jobs = db.jobsForItem(`${prefix}${item.id}`);
  const failed = jobs.filter((j) => j.status === 'failed').length;
  const parked = db.getState(`parked:${prefix}${item.id}`);
  const parkedReason = parked === undefined ? null : parked;
  let status: ItemStatus;
  if (jobs.some((j) => j.status === 'merged')) status = 'done';
  else if (jobs.some((j) => j.status === 'running')) status = 'running';
  else if (parked) status = 'parked';
  else if (failed >= maxAttempts) status = 'stuck';
  else if (!hasChecks) status = 'blocked';
  else status = 'pending';

  let lastJob: JobRow | undefined;
  for (const j of jobs) if (!lastJob || j.id > lastJob.id) lastJob = j;
  const last = lastJob ? { job: lastJob.id, status: lastJob.status as string, failure: lastJob.failure ?? null } : null;

  let reason = '';
  if (status === 'parked') reason = parkedReason ?? '';
  else if (status === 'stuck' || status === 'running' || status === 'pending') {
    if (last && typeof last.failure === 'string' && last.failure !== '') reason = firstLine(last.failure);
  } else if (status === 'blocked') reason = 'no hidden checks';

  return {
    id: item.id,
    title: item.title,
    source: item.source,
    priority: item.priority,
    status,
    jobs: jobs.length,
    failed,
    attempts_left: status === 'done' ? 0 : Math.max(0, maxAttempts - failed),
    last,
    parked_reason: parkedReason,
    reason,
  };
}

export function buildReport(db: Source, backlogDir: string, opts: Options): Result {
  const { items, invalid } = readBacklog(backlogDir, opts.holdoutDir);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<ItemStatus, number>;
  const reports: ItemReport[] = [];
  for (const { item, hasChecks } of items) {
    const r = describeItem(db, item, hasChecks, opts.maxAttempts, opts.project);
    counts[r.status]++;
    if (!opts.status || r.status === opts.status) reports.push(r);
  }
  const result: Result = { max_attempts: opts.maxAttempts, counts, items: reports, invalid };
  if (opts.project) result.project = opts.project;
  return result;
}

const cell = (s: string): string => s.replace(/\|/g, '/');

function cut(s: string): string {
  const chars = Array.from(s);
  return chars.length > 100 ? chars.slice(0, 99).join('') + '…' : s;
}

export function formatText(r: Result): string {
  const c = r.counts;
  const total = STATUSES.reduce((n, s) => n + c[s], 0);
  const lines = [
    ...(r.project ? [`Project: ${r.project}`] : []),
    `Items: ${total} (done ${c.done}, running ${c.running}, pending ${c.pending}, blocked ${c.blocked}, stuck ${c.stuck}, parked ${c.parked})`,
    '',
    '| id | status | failed | jobs | title | reason |',
    '|---|---|---|---|---|---|',
  ];
  for (const i of r.items) {
    lines.push(`| ${i.id} | ${i.status} | ${i.failed} | ${i.jobs} | ${cell(i.title)} | ${cut(cell(i.reason))} |`);
  }
  if (r.invalid.length) {
    lines.push('');
    for (const inv of r.invalid) lines.push(`Invalid: ${inv.file}: ${firstLine(inv.error)}`);
  }
  return lines.join('\n') + '\n';
}

interface Args {
  db: string;
  backlog: string;
  holdout?: string;
  maxAttempts: number;
  status?: ItemStatus;
  project?: string;
  json: boolean;
}

/** Parses argv; returns an error message string on bad input. */
export function parseArgs(argv: string[]): Args | string {
  let db: string | undefined;
  let backlog: string | undefined;
  let holdout: string | undefined;
  let maxAttempts = 3;
  let status: ItemStatus | undefined;
  let project: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') {
      json = true;
      continue;
    }
    if (a === '--db' || a === '--backlog' || a === '--holdout' || a === '--max-attempts' || a === '--status' || a === '--project') {
      const v = argv[i + 1];
      if (v === undefined || (a === '--project' && v === '') || v.startsWith('--')) return `${a} needs a value`;
      i++;
      if (a === '--db') db = v;
      else if (a === '--backlog') backlog = v;
      else if (a === '--holdout') holdout = v;
      else if (a === '--project') project = v;
      else if (a === '--max-attempts') {
        if (!/^\d+$/.test(v) || Number(v) < 1) return `--max-attempts must be a positive integer, got "${v}"`;
        maxAttempts = Number(v);
      } else {
        if (!(STATUSES as string[]).includes(v)) return `--status must be one of ${STATUSES.join(', ')}, got "${v}"`;
        status = v as ItemStatus;
      }
      continue;
    }
    return `unknown argument: ${a}`;
  }
  if (db === undefined) return '--db is required';
  if (backlog === undefined) return '--backlog is required';
  return { db, backlog, holdout, maxAttempts, status, json, ...(project === undefined ? {} : { project }) };
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  if (typeof args === 'string') {
    process.stderr.write(`${args}\n${USAGE}\n`);
    return 2;
  }
  if (!fs.existsSync(args.db) || !fs.statSync(args.db).isFile()) {
    process.stderr.write(`db file not found: ${args.db}\n`);
    return 2;
  }
  if (!fs.existsSync(args.backlog) || !fs.statSync(args.backlog).isDirectory()) {
    process.stderr.write(`backlog dir not found: ${args.backlog}\n`);
    return 2;
  }
  const db = new FactoryDb(args.db, { readOnly: true });
  let result: Result;
  try {
    result = buildReport(db, args.backlog, {
      holdoutDir: args.holdout,
      maxAttempts: args.maxAttempts,
      status: args.status,
      project: args.project,
    });
  } finally {
    db.close();
  }
  process.stdout.write(args.json ? JSON.stringify(result) + '\n' : formatText(result));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

// Markdown summary of what the factory has done.
// Usage: node src/report.ts --db <path> [--since <date>]
import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import type { JobRow } from '../kernel/db.ts';

const USAGE = 'usage: node src/report.ts --db <path> [--since <date>] [--project <name>]';
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})(?:(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2})?)?$/;

/** Parses an ISO date or date-time to ms since epoch. UTC unless an offset is given. */
export function parseSince(text: string): number {
  const m = ISO_DATE.exec(text);
  if (m) {
    const [, day, time = 'T00:00', zone = 'Z'] = m;
    const midnight = Date.parse(`${day}T00:00Z`);
    const ms = Date.parse(`${day}${time}${zone}`);
    // The round trip rejects days that don't exist, such as 2026-02-30.
    if (!Number.isNaN(ms) && !Number.isNaN(midnight) && new Date(midnight).toISOString().startsWith(day)) return ms;
  }
  throw new Error(`invalid --since date: ${text}`);
}

export function parseArgs(args: string[]): { db: string; since?: number; project?: string } {
  let db: string | undefined;
  let since: number | undefined;
  let project: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--db' && flag !== '--since' && flag !== '--project') throw new Error(`unknown argument: ${flag}`);
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--db') db = value;
    else if (flag === '--project') project = value;
    else since = parseSince(value);
  }
  if (db === undefined) throw new Error('--db is required');
  return { db, since, project };
}

const dollars = (n: number): string => `$${n.toFixed(2)}`;

function tableRow(j: JobRow): string {
  const started = `${new Date(j.started_at).toISOString().slice(0, 16)}Z`;
  const minutes = j.ended_at === null ? '-' : ((j.ended_at - j.started_at) / 60_000).toFixed(1);
  return `| ${j.id} | ${j.item_id} | ${j.attempt} | ${j.status} | ${started} | ${minutes} | ${dollars(j.cost_usd)} |`;
}

const projectOf = (j: JobRow): string => (j.item_id.includes(':') ? j.item_id.slice(0, j.item_id.indexOf(':')) : 'factory');

/** Renders the report for jobs already in id order. */
export function renderReport(allJobs: JobRow[], project?: string): string {
  const jobs = project === undefined ? allJobs : allJobs.filter((j) => projectOf(j) === project);
  const names = [...new Set(jobs.map(projectOf))].sort((a, b) => {
    if (a === 'factory') return -1;
    if (b === 'factory') return 1;
    return a < b ? -1 : 1;
  });
  const byProject =
    project === undefined && names.length >= 2
      ? [
          '## By project',
          ...names.map((n) => {
            const mine = jobs.filter((j) => projectOf(j) === n);
            const merged = mine.filter((j) => j.status === 'merged');
            return `- ${n}: ${mine.length} jobs, ${merged.length} merged, ${new Set(merged.map((j) => j.item_id)).size} items done`;
          }),
        ]
      : [];
  const count = (...statuses: string[]): number => jobs.filter((j) => statuses.includes(j.status)).length;
  const done = [...new Set(jobs.filter((j) => j.status === 'merged').map((j) => j.item_id))].sort();
  const cost = jobs.reduce((sum, j) => sum + j.cost_usd, 0);
  const lines = [
    '# Factory report',
    `Jobs: ${jobs.length} (merged ${count('merged')}, failed ${count('failed')}, interrupted ${count('limited', 'errored', 'aborted')})`,
    `API-equivalent cost: ${dollars(cost)}`,
    `Items done: ${done.join(', ') || 'none'}`,
    ...byProject,
    '',
    '| job | item | attempt | status | started | minutes | cost |',
    '|---|---|---|---|---|---|---|',
    ...jobs.map(tableRow),
  ];
  return `${lines.join('\n')}\n`;
}

function main(args: string[]): number {
  try {
    const { db: file, since = -Infinity, project } = parseArgs(args);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${file}`);
    const db = new FactoryDb(file, { readOnly: true });
    try {
      process.stdout.write(renderReport(db.jobs().filter((j) => j.started_at >= since), project));
    } finally {
      db.close();
    }
    return 0;
  } catch (err) {
    process.stderr.write(`report: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

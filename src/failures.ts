// Groups unsuccessful jobs by cause.
// Usage: node src/failures.ts --db <path> [--since <date>] [--json]
import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import { parseSince } from './report.ts';

const USAGE = 'usage: node src/failures.ts --db <path> [--since <date>] [--json]';
const COUNTED = new Set(['failed', 'limited', 'errored', 'aborted']);

const PREFIXES: [prefix: string, cause: string][] = [
  ['billing guard', 'billing'],
  ['parked:', 'parked'],
  ['factory stopped mid-job', 'restart'],
  ['factory error:', 'factory-error'],
  ['could not fast-forward main', 'merge-blocked'],
  ['could not rebase onto main', 'rebase-conflict'],
];
const REVERIFY = /^after rebasing onto main, gate "([^"]*)" failed/;
const GATE = /^gate "([^"]*)" failed/;
const TIMEOUT = /^session exceeded \d+ min/;

/** Returns the cause key for an unsuccessful job. */
export function classifyFailure(status: string, failure: string | null): string {
  if (status === 'limited') return 'usage-limit';
  const f = (failure ?? '').trimStart();
  for (const [prefix, cause] of PREFIXES) if (f.startsWith(prefix)) return cause;
  let m = REVERIFY.exec(f);
  if (m) return `reverify:${m[1]}`;
  m = GATE.exec(f);
  if (m) return `gate:${m[1]}`;
  if (f.startsWith('the builder finished without changing any files')) return 'no-changes';
  if (f.startsWith('hidden checks passed once and then failed')) return 'flaky-checks';
  if (TIMEOUT.test(f)) return 'timeout';
  if (status === 'errored') return 'agent-error';
  return 'other';
}

export interface FailureJob {
  id: number;
  item_id: string;
  status: string;
  started_at: number;
  failure: string | null;
}

export interface Cause {
  cause: string;
  jobs: number;
  attempts: number;
  items: string[];
  lastJob: number;
  jobIds: number[];
  example: string;
}

export interface Summary {
  total: number;
  unsuccessful: number;
  causes: Cause[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function firstLine(text: string | null): string {
  if (text === null) return '';
  return text.split('\n')[0].replace(/\r$/, '').slice(0, 200);
}

/** Summarises jobs already filtered to the time window. */
export function summarize(jobs: FailureJob[]): Summary {
  const groups = new Map<string, FailureJob[]>();
  let unsuccessful = 0;
  for (const j of jobs) {
    if (!COUNTED.has(j.status)) continue;
    unsuccessful++;
    const key = classifyFailure(j.status, j.failure);
    const list = groups.get(key) ?? [];
    list.push(j);
    groups.set(key, list);
  }
  const causes: Cause[] = [...groups].map(([cause, list]) => {
    const sorted = [...list].sort((a, b) => a.id - b.id);
    const last = sorted[sorted.length - 1];
    return {
      cause,
      jobs: sorted.length,
      attempts: sorted.filter((j) => j.status === 'failed').length,
      items: [...new Set(sorted.map((j) => j.item_id))].sort(cmp),
      lastJob: last.id,
      jobIds: sorted.map((j) => j.id),
      example: firstLine(last.failure),
    };
  });
  causes.sort((a, b) => b.jobs - a.jobs || cmp(a.cause, b.cause));
  return { total: jobs.length, unsuccessful, causes };
}

export function renderText(s: Summary): string {
  const lines = ['# Failure causes', `Unsuccessful jobs: ${s.unsuccessful} of ${s.total}`, ''];
  if (s.unsuccessful === 0) {
    lines.push('No unsuccessful jobs.');
  } else {
    lines.push('| cause | jobs | counts as attempt | items | last job |', '|---|---|---|---|---|');
    for (const c of s.causes) lines.push(`| ${c.cause} | ${c.jobs} | ${c.attempts} | ${c.items.join(', ')} | ${c.lastJob} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function parseArgs(args: string[]): { db: string; since?: number; json: boolean } {
  let db: string | undefined;
  let since: number | undefined;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag !== '--db' && flag !== '--since') throw new Error(`unknown argument: ${flag}`);
    const value = args[++i];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--db') db = value;
    else since = parseSince(value);
  }
  if (db === undefined) throw new Error('--db is required');
  return { db, since, json };
}

function main(args: string[]): number {
  let out: string;
  try {
    const { db: file, since = -Infinity, json } = parseArgs(args);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${file}`);
    const db = new FactoryDb(file, { readOnly: true });
    try {
      const jobs: FailureJob[] = db
        .jobs()
        .filter((j) => j.started_at >= since)
        .map((j) => ({ id: j.id, item_id: j.item_id, status: j.status, started_at: j.started_at, failure: j.failure ?? null }));
      const summary = summarize(jobs);
      out = json ? `${JSON.stringify(summary)}\n` : renderText(summary);
    } finally {
      db.close();
    }
  } catch (err) {
    process.stderr.write(`failures: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  process.stdout.write(out);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

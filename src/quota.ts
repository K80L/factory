// Quota burn: how many percentage points of each plan usage window went to each role and item.
// node src/quota.ts --db <path> [--window <name>] [--since <date>] [--project <name>] [--json]

import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import { projectOf } from './project-of.ts';

const USAGE = 'usage: node src/quota.ts --db <path> [--window <name>] [--since <date>] [--project <name>] [--json]';

export interface QuotaRow {
  role: string;
  item: string | null;
  points: number;
  readings: number;
}

export interface QuotaWindow {
  window: string;
  readings: number;
  resets: number;
  first: number;
  last: number;
  max: number;
  total_points: number;
  rows: QuotaRow[];
}

export interface QuotaReport {
  windows: QuotaWindow[];
  pauses: number;
  skipped: number;
}

interface Reading {
  id: number;
  ts: number;
  role: string;
  item: string | null;
  utilization: number;
  resetsAt: unknown;
}

const round1 = (x: number): number => Math.round(x * 10) / 10;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function hasTable(db: FactoryDb, name: string): boolean {
  return db.db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name) !== undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function bucketKey(role: string, item: string | null): string {
  return JSON.stringify([role, item]);
}

export function quotaReport(db: FactoryDb, opts: { window?: string; since?: number; project?: string } = {}): QuotaReport {
  if (!hasTable(db, 'events')) return { windows: [], pauses: 0, skipped: 0 };
  const since = opts.since ?? Number.MIN_SAFE_INTEGER;

  const jobItems = new Map<number, string>();
  if (hasTable(db, 'jobs')) {
    const rows = db.db.prepare('select id, item_id from jobs').all() as unknown as { id: number; item_id: string }[];
    for (const r of rows) jobItems.set(Number(r.id), String(r.item_id));
  }

  const pausesRow = db.db
    .prepare("select count(*) as n from events where kind = 'pause' and ts >= ?")
    .get(since) as { n: number };
  const pauses = Number(pausesRow.n);

  const events = db.db
    .prepare("select id, ts, job_id, data from events where kind = 'rate_limit' and ts >= ? order by ts, id")
    .all(since) as unknown as { id: number; ts: number; job_id: number | null; data: string }[];

  let skipped = 0;
  const byWindow = new Map<string, Reading[]>();
  for (const ev of events) {
    if (opts.project !== undefined) {
      const owner = ev.job_id === null ? undefined : jobItems.get(Number(ev.job_id));
      if ((owner === undefined ? 'factory' : projectOf(owner)) !== opts.project) continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(String(ev.data));
    } catch {
      skipped++;
      continue;
    }
    if (!isObject(data)) {
      skipped++;
      continue;
    }
    const jobId = ev.job_id === null ? null : Number(ev.job_id);
    const roleField = typeof data.role === 'string' ? data.role : undefined;
    const role = roleField ?? (jobId !== null ? 'builder' : 'unknown');
    const item = jobId !== null ? (jobItems.get(jobId) ?? '?') : null;
    const windows = data.unifiedWindows;
    if (!isObject(windows)) continue;
    for (const [name, w] of Object.entries(windows)) {
      if (opts.window !== undefined && name !== opts.window) continue;
      if (!isObject(w)) continue;
      const u = w.utilization;
      if (typeof u !== 'number' || !Number.isFinite(u)) continue;
      let list = byWindow.get(name);
      if (!list) byWindow.set(name, (list = []));
      list.push({ id: Number(ev.id), ts: Number(ev.ts), role, item, utilization: u, resetsAt: w.resetsAt });
    }
  }

  const windows: QuotaWindow[] = [];
  for (const name of [...byWindow.keys()].sort(cmp)) {
    const list = byWindow.get(name)!;
    list.sort((a, b) => a.ts - b.ts || a.id - b.id);
    const buckets = new Map<string, { role: string; item: string | null; raw: number; readings: number }>();
    let resets = 0;
    let total = 0;
    let max = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      let delta = 0;
      if (i > 0) {
        const prev = list[i - 1];
        if (cur.resetsAt === prev.resetsAt) delta = Math.max(0, cur.utilization - prev.utilization);
        else resets++;
      }
      const points = delta * 100;
      total += points;
      max = Math.max(max, cur.utilization);
      const key = bucketKey(cur.role, cur.item);
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { role: cur.role, item: cur.item, raw: 0, readings: 0 }));
      b.raw += points;
      b.readings++;
    }
    const rows: QuotaRow[] = [...buckets.values()]
      .map((b) => ({ role: b.role, item: b.item, points: round1(b.raw), readings: b.readings }))
      .sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        const r = cmp(a.role, b.role);
        if (r) return r;
        if (a.item === b.item) return 0;
        if (a.item === null) return 1;
        if (b.item === null) return -1;
        return cmp(a.item, b.item);
      });
    windows.push({
      window: name,
      readings: list.length,
      resets,
      first: list[0].utilization,
      last: list[list.length - 1].utilization,
      max,
      total_points: round1(total),
      rows,
    });
  }

  return { windows, pauses, skipped };
}

export function renderText(r: QuotaReport, project?: string): string {
  if (r.windows.length === 0) {
    return `No rate_limit readings (pauses: ${r.pauses}, skipped: ${r.skipped})\n`;
  }
  const lines: string[] = ['# Quota burn'];
  if (project !== undefined) lines.push(`Project: ${project}`);
  for (const w of r.windows) {
    const pct = (x: number): string => `${Math.round(x * 100)}%`;
    lines.push(
      '',
      `## ${w.window}`,
      `readings ${w.readings}, resets ${w.resets}, first ${pct(w.first)}, last ${pct(w.last)}, max ${pct(w.max)}`,
      '',
      '| role | item | points | readings |',
      '|---|---|---|---|',
      ...w.rows.map((row) => `| ${row.role} | ${row.item ?? '-'} | ${row.points.toFixed(1)} | ${row.readings} |`),
      '',
      `total ${w.total_points.toFixed(1)}`,
    );
  }
  lines.push('', `pauses ${r.pauses}, skipped ${r.skipped}`);
  return `${lines.join('\n')}\n`;
}

export function parseArgs(args: string[]): { db: string; window?: string; since?: number; json: boolean; project?: string } {
  let db: string | undefined;
  let window: string | undefined;
  let since: number | undefined;
  let json = false;
  let project: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag !== '--db' && flag !== '--since' && flag !== '--window' && flag !== '--project') throw new Error(`unknown argument: ${flag}`);
    const value = args[++i];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--db') db = value;
    else if (flag === '--window') window = value;
    else if (flag === '--project') project = value;
    else {
      const ms = Date.parse(value);
      if (Number.isNaN(ms)) throw new Error(`invalid --since date: ${value}`);
      since = ms;
    }
  }
  if (db === undefined) throw new Error('--db is required');
  return { db, window, since, json, project };
}

export function main(args: string[]): number {
  let out: string;
  try {
    const { db: file, window, since, json, project } = parseArgs(args);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${file}`);
    const db = new FactoryDb(file, { readOnly: true });
    try {
      const report = quotaReport(db, { window, since, project });
      out = json ? `${JSON.stringify(project === undefined ? report : { ...report, project })}\n` : renderText(report, project);
    } finally {
      db.close();
    }
  } catch (err) {
    process.stderr.write(`quota: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  process.stdout.write(out);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

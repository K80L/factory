// Calibration report: per-run kill rates and which planted bugs the hidden checks miss.
// node src/calibration.ts --db <path> [--since <date>] [--min <rate>] [--project <name>] [--json]

import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import { parseSince } from './report.ts';
import { projectOf } from './project-of.ts';

const USAGE = 'usage: node src/calibration.ts --db <path> [--since <date>] [--min <rate>] [--project <name>] [--json]';

export type SurvivorKind = 'operator' | 'string' | 'boolean' | 'number' | 'unparsed';

export interface Survivor { file: string; line: number; from: string; to: string; kind: SurvivorKind; code: string }

export interface CalibrationRow { id: number; ts: number; job_id: number | null; data: string }

export interface Run {
  id: number;
  job: number | null;
  item: string;
  source: string;
  round: number;
  score: number;
  killed: number;
  total: number;
  baselineOk: boolean;
  below: boolean;
  survivors: number;
}

export interface Report {
  min: number;
  runs: Run[];
  summary: { runs: number; below: number; meanScore: number; killed: number; total: number };
  byKind: { kind: SurvivorKind; survivors: number }[];
  byFile: { file: string; survivors: number; items: string[] }[];
}

// Format of describeMutant in kernel/mutate.ts.
const SURVIVOR = /^(.+?):(\d+)  (.+?) → (.+?)   in: (.*)$/;

function kindOf(from: string): SurvivorKind {
  if (from === 'true' || from === 'false') return 'boolean';
  if (/^\d+$/.test(from)) return 'number';
  if (from.startsWith("'") || from.startsWith('"') || from.startsWith('`')) return 'string';
  return 'operator';
}

export function parseSurvivor(s: string): Survivor {
  const m = SURVIVOR.exec(s);
  if (!m) return { file: '?', line: 0, from: '', to: '', kind: 'unparsed', code: s };
  return { file: m[1], line: Number(m[2]), from: m[3], to: m[4], kind: kindOf(m[3]), code: m[5] };
}

function parseData(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' && v !== '' ? v : fallback);
const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Summarizes calibration events already in id order. Applies no time filter. */
export function summarizeCalibration(rows: CalibrationRow[], min: number): Report {
  const runs: Run[] = [];
  const rounds = new Map<number, number>();
  const kinds = new Map<SurvivorKind, number>();
  const files = new Map<string, { survivors: number; items: Set<string> }>();
  let scoreSum = 0;
  let killedSum = 0;
  let totalSum = 0;
  let belowCount = 0;

  for (const row of rows) {
    const data = parseData(row.data);
    const item = str(data.item, '?');
    const source = str(data.source, 'unknown');
    const killed = isNum(data.killed) ? data.killed : 0;
    const total = isNum(data.total) ? data.total : 0;
    const score = isNum(data.score) ? data.score : total > 0 ? killed / total : 0;
    const baselineOk = data.baselineOk !== false;
    const survivors = Array.isArray(data.survivors) ? data.survivors.filter((s): s is string => typeof s === 'string') : [];
    let round = 1;
    if (row.job_id !== null) {
      round = (rounds.get(row.job_id) ?? 0) + 1;
      rounds.set(row.job_id, round);
    }
    const below = score < min;
    if (below) belowCount++;
    scoreSum += score;
    killedSum += killed;
    totalSum += total;
    runs.push({
      id: row.id, job: row.job_id, item, source, round, score: round4(score),
      killed, total, baselineOk, below, survivors: survivors.length,
    });

    for (const text of survivors) {
      const s = parseSurvivor(text);
      kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
      if (s.kind === 'unparsed') continue;
      let f = files.get(s.file);
      if (!f) files.set(s.file, (f = { survivors: 0, items: new Set() }));
      f.survivors++;
      f.items.add(item);
    }
  }

  const byKind = [...kinds]
    .map(([kind, survivors]) => ({ kind, survivors }))
    .sort((a, b) => b.survivors - a.survivors || cmp(a.kind, b.kind));
  const byFile = [...files]
    .map(([file, f]) => ({ file, survivors: f.survivors, items: [...f.items].sort(cmp) }))
    .sort((a, b) => b.survivors - a.survivors || cmp(a.file, b.file));

  return {
    min,
    runs,
    summary: {
      runs: runs.length,
      below: belowCount,
      meanScore: runs.length > 0 ? round4(scoreSum / runs.length) : 0,
      killed: killedSum,
      total: totalSum,
    },
    byKind,
    byFile,
  };
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

function table(heading: string, columns: string[], rows: (string | number)[][]): string[] {
  return [
    '',
    heading,
    `| ${columns.join(' | ')} |`,
    `|${columns.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ];
}

export function filterCalibrationByProject(rows: CalibrationRow[], project?: string): CalibrationRow[] {
  if (project === undefined) return rows.slice();
  return rows.filter((row) => projectOf(str(parseData(row.data).item, 'factory')) === project);
}

export function renderText(r: Report, project?: string): string {
  const s = r.summary;
  const lines = [
    project === undefined ? '# Calibration' : `# Calibration (project: ${project})`,
    `Runs: ${s.runs}, below ${String(r.min)}: ${s.below}, mean score: ${pct(s.meanScore)}, caught ${s.killed}/${s.total}`,
    ...table('## Runs', ['event', 'job', 'item', 'source', 'round', 'score', 'caught', 'baseline', 'below'],
      r.runs.map((x) => [x.id, x.job ?? '-', x.item, x.source, x.round, pct(x.score), `${x.killed}/${x.total}`,
        x.baselineOk ? 'ok' : 'FAILED', x.below ? 'yes' : 'no'])),
    ...table('## Survivors by kind', ['kind', 'survivors'], r.byKind.map((k) => [k.kind, k.survivors])),
    ...table('## Survivors by file', ['file', 'survivors', 'items'],
      r.byFile.map((f) => [f.file, f.survivors, f.items.join(', ')])),
  ];
  return `${lines.join('\n')}\n`;
}

export function parseArgs(args: string[]): { db: string; since?: number; min: number; json: boolean; project?: string } {
  let db: string | undefined;
  let since: number | undefined;
  let min = 0.7;
  let json = false;
  let project: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag !== '--db' && flag !== '--since' && flag !== '--min' && flag !== '--project') throw new Error(`unknown argument: ${flag}`);
    const value = args[++i];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--db') db = value;
    else if (flag === '--project') project = value;
    else if (flag === '--since') {
      const ms = parseSince(value);
      if (Number.isNaN(ms)) throw new Error(`invalid --since date: ${value}`);
      since = ms;
    } else {
      const n = value.trim() === '' ? NaN : Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`--min must be a number from 0 to 1: ${value}`);
      min = n;
    }
  }
  if (db === undefined) throw new Error('--db is required');
  return { db, since, min, json, project };
}

function readCalibration(db: FactoryDb, since: number): CalibrationRow[] {
  // A blank file is a valid, empty SQLite database without the factory schema.
  const hasEvents = db.db.prepare("select 1 from sqlite_master where type = 'table' and name = 'events'").get() !== undefined;
  if (!hasEvents) return [];
  const rows = db.db
    .prepare("select id, ts, job_id, data from events where kind = 'calibration' and ts >= ? order by id")
    .all(since) as unknown as CalibrationRow[];
  return rows.map((r) => ({
    id: Number(r.id),
    ts: Number(r.ts),
    job_id: r.job_id === null ? null : Number(r.job_id),
    data: String(r.data),
  }));
}

function main(args: string[]): number {
  let out: string;
  try {
    const { db: file, since, min, json, project } = parseArgs(args);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${file}`);
    const db = new FactoryDb(file, { readOnly: true });
    try {
      const report = summarizeCalibration(
        filterCalibrationByProject(readCalibration(db, since ?? Number.MIN_SAFE_INTEGER), project), min);
      out = json ? `${JSON.stringify(project === undefined ? report : { ...report, project })}\n` : renderText(report, project);
    } finally {
      db.close();
    }
  } catch (err) {
    process.stderr.write(`calibration: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  process.stdout.write(out);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

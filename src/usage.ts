// Usage breakdown: sessions, turns and API-equivalent cost by role, item and tool.
// node src/usage.ts --db <path> [--since <date>] [--project <name>] [--json]

import fs from 'node:fs';
import { FactoryDb } from '../kernel/db.ts';
import { parseSince } from './report.ts';
import { projectOf } from './project-of.ts';

export { projectOf };

const USAGE = 'usage: node src/usage.ts --db <path> [--since <date>] [--project <name>] [--json]';

export interface UsageEvent {
  ts: number;
  job_id: number | null;
  data: string;
}

export interface RoleUsage { role: string; sessions: number; turns: number; cost_usd: number; maxTurns: number }
export interface ItemUsage { item: string; sessions: number; turns: number; cost_usd: number; toolCalls: number }
export interface ToolUsage { name: string; calls: number }

export interface ProjectUsage { project: string; sessions: number; turns: number; cost_usd: number }

export interface UsageSummary {
  sessions: number;
  turns: number;
  cost_usd: number;
  byRole: RoleUsage[];
  byItem: ItemUsage[];
  byTool: ToolUsage[];
  projects?: ProjectUsage[];
}

function parseData(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function itemOf(jobId: number | null, jobItems: Map<number, string>): string | undefined {
  if (jobId === null) return undefined;
  return jobItems.get(jobId) ?? '?';
}

export function summarizeUsage(sessions: UsageEvent[], tools: UsageEvent[], jobItems: Map<number, string>, project?: string): UsageSummary {
  if (project !== undefined) {
    const mine = (ev: UsageEvent): boolean =>
      (ev.job_id === null ? 'factory' : projectOf(jobItems.get(ev.job_id) ?? '?')) === project;
    sessions = sessions.filter(mine);
    tools = tools.filter(mine);
  }
  let turns = 0;
  let cost = 0;
  const roles = new Map<string, RoleUsage>();
  const items = new Map<string, ItemUsage>();
  const getItem = (item: string): ItemUsage => {
    let entry = items.get(item);
    if (!entry) items.set(item, (entry = { item, sessions: 0, turns: 0, cost_usd: 0, toolCalls: 0 }));
    return entry;
  };

  for (const ev of sessions) {
    const data = parseData(ev.data);
    const role = str(data.role) ?? (ev.job_id !== null ? 'builder' : 'unknown');
    const t = num(data.turns);
    const c = num(data.cost_usd);
    turns += t;
    cost += c;
    let r = roles.get(role);
    if (!r) roles.set(role, (r = { role, sessions: 0, turns: 0, cost_usd: 0, maxTurns: 0 }));
    r.sessions++;
    r.turns += t;
    r.cost_usd += c;
    r.maxTurns = Math.max(r.maxTurns, t);
    const item = itemOf(ev.job_id, jobItems);
    if (item !== undefined) {
      const i = getItem(item);
      i.sessions++;
      i.turns += t;
      i.cost_usd += c;
    }
  }

  const projectMap = new Map<string, ProjectUsage>();
  for (const ev of sessions) {
    const data = parseData(ev.data);
    const name = ev.job_id === null ? 'factory' : projectOf(jobItems.get(ev.job_id) ?? '?');
    let p = projectMap.get(name);
    if (!p) projectMap.set(name, (p = { project: name, sessions: 0, turns: 0, cost_usd: 0 }));
    p.sessions++;
    p.turns += num(data.turns);
    p.cost_usd += num(data.cost_usd);
  }
  const projects = [...projectMap.values()]
    .map((p) => ({ ...p, cost_usd: round4(p.cost_usd) }))
    .sort((a, b) => cmp(a.project, b.project));

  const toolCounts = new Map<string, number>();
  for (const ev of tools) {
    const name = str(parseData(ev.data).name) ?? 'unknown';
    toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1);
    const item = itemOf(ev.job_id, jobItems);
    if (item !== undefined) getItem(item).toolCalls++;
  }

  const byRole = [...roles.values()]
    .map((r) => ({ ...r, cost_usd: round4(r.cost_usd) }))
    .sort((a, b) => b.cost_usd - a.cost_usd || cmp(a.role, b.role));
  const byItem = [...items.values()]
    .map((i) => ({ ...i, cost_usd: round4(i.cost_usd) }))
    .sort((a, b) => b.cost_usd - a.cost_usd || cmp(a.item, b.item));
  const byTool = [...toolCounts]
    .map(([name, calls]) => ({ name, calls }))
    .sort((a, b) => b.calls - a.calls || cmp(a.name, b.name));

  const result: UsageSummary = { sessions: sessions.length, turns, cost_usd: round4(cost), byRole, byItem, byTool };
  if (project === undefined) result.projects = projects;
  return result;
}

const dollars = (n: number): string => `$${n.toFixed(2)}`;

function table(heading: string, columns: string[], rows: (string | number)[][]): string[] {
  return [
    '',
    heading,
    `| ${columns.join(' | ')} |`,
    `|${columns.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ];
}

export function renderText(s: UsageSummary, project?: string): string {
  const lines = [
    '# Usage',
    ...(project === undefined ? [] : [`Project: ${project}`]),
    `Sessions: ${s.sessions}, turns: ${s.turns}, cost: ${dollars(s.cost_usd)}`,
    ...table('## By role', ['role', 'sessions', 'turns', 'max turns', 'cost'],
      s.byRole.map((r) => [r.role, r.sessions, r.turns, r.maxTurns, dollars(r.cost_usd)])),
    ...table('## By item', ['item', 'sessions', 'turns', 'tool calls', 'cost'],
      s.byItem.map((i) => [i.item, i.sessions, i.turns, i.toolCalls, dollars(i.cost_usd)])),
    ...table('## By tool', ['tool', 'calls'], s.byTool.map((t) => [t.name, t.calls])),
    ...(s.projects !== undefined && s.projects.some((p) => p.project !== 'factory')
      ? table('## By project', ['project', 'sessions', 'turns', 'cost_usd'],
        s.projects.map((p) => [p.project, p.sessions, p.turns, p.cost_usd]))
      : []),
  ];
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

function hasTable(db: FactoryDb, name: string): boolean {
  return db.db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name) !== undefined;
}

function readEvents(db: FactoryDb, kind: string, since: number): UsageEvent[] {
  // A blank file is a valid, empty SQLite database without the factory schema.
  if (!hasTable(db, 'events')) return [];
  const rows = db.db
    .prepare('select ts, job_id, data from events where kind = ? and ts >= ? order by id')
    .all(kind, since) as unknown as UsageEvent[];
  return rows.map((r) => ({ ts: Number(r.ts), job_id: r.job_id === null ? null : Number(r.job_id), data: String(r.data) }));
}

function main(args: string[]): number {
  let out: string;
  try {
    const { db: file, since, json, project } = parseArgs(args);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${file}`);
    const db = new FactoryDb(file, { readOnly: true });
    try {
      const from = since ?? Number.MIN_SAFE_INTEGER;
      const jobItems = new Map((hasTable(db, 'jobs') ? db.jobs() : []).map((j) => [j.id, j.item_id] as [number, string]));
      const summary = summarizeUsage(readEvents(db, 'agent_result', from), readEvents(db, 'tool', from), jobItems, project);
      out = json ? `${JSON.stringify(project === undefined ? summary : { ...summary, project })}\n` : renderText(summary, project);
    } finally {
      db.close();
    }
  } catch (err) {
    process.stderr.write(`usage: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  process.stdout.write(out);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

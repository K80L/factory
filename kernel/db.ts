// The factory's event log and job table (SQLite, built into Node).
// This schema is a public contract: the dashboard and reports read it.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export type JobStatus = 'running' | 'merged' | 'failed' | 'limited' | 'errored' | 'aborted';

export interface JobRow {
  id: number;
  item_id: string;
  attempt: number;
  status: JobStatus;
  phase: string;
  branch: string | null;
  started_at: number; // ms since epoch
  ended_at: number | null;
  cost_usd: number; // API-equivalent estimate; not billed on a subscription
  turns: number;
  input_tokens: number;
  output_tokens: number;
  summary: string | null;
  failure: string | null;
  commit_sha: string | null;
}

export interface EventRow {
  id: number;
  ts: number; // ms since epoch
  job_id: number | null;
  kind: string;
  data: string; // JSON
}

const SCHEMA = `
create table if not exists events(
  id integer primary key,
  ts integer not null,
  job_id integer,
  kind text not null,
  data text not null default '{}'
);
create index if not exists events_job on events(job_id);
create table if not exists jobs(
  id integer primary key,
  item_id text not null,
  attempt integer not null,
  status text not null,
  phase text not null,
  branch text,
  started_at integer not null,
  ended_at integer,
  cost_usd real not null default 0,
  turns integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  summary text,
  failure text,
  commit_sha text
);
create table if not exists state(key text primary key, value text not null);
`;

const JOB_FIELDS = new Set([
  'status', 'phase', 'branch', 'ended_at', 'cost_usd', 'turns', 'input_tokens',
  'output_tokens', 'summary', 'failure', 'commit_sha',
]);

export class FactoryDb {
  db: DatabaseSync;

  constructor(file: string, opts: { readOnly?: boolean } = {}) {
    if (!opts.readOnly) fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file, { readOnly: opts.readOnly ?? false });
    this.db.exec('pragma busy_timeout = 5000');
    if (!opts.readOnly) {
      this.db.exec('pragma journal_mode = wal');
      this.db.exec(SCHEMA);
    }
  }

  event(kind: string, data: unknown = {}, jobId: number | null = null): number {
    const r = this.db
      .prepare('insert into events(ts, job_id, kind, data) values (?, ?, ?, ?)')
      .run(Date.now(), jobId, kind, JSON.stringify(data ?? {}));
    return Number(r.lastInsertRowid);
  }

  createJob(itemId: string, attempt: number, branch: string | null = null): number {
    const r = this.db
      .prepare("insert into jobs(item_id, attempt, status, phase, branch, started_at) values (?, ?, 'running', 'setup', ?, ?)")
      .run(itemId, attempt, branch, Date.now());
    return Number(r.lastInsertRowid);
  }

  updateJob(id: number, fields: Partial<JobRow>): void {
    const keys = Object.keys(fields).filter((k) => JOB_FIELDS.has(k));
    if (!keys.length) return;
    const sql = `update jobs set ${keys.map((k) => `${k} = ?`).join(', ')} where id = ?`;
    const values = keys.map((k) => (fields as Record<string, unknown>)[k] ?? null);
    this.db.prepare(sql).run(...(values as (string | number | null)[]), id);
  }

  job(id: number): JobRow | undefined {
    return this.db.prepare('select * from jobs where id = ?').get(id) as JobRow | undefined;
  }

  jobs(): JobRow[] {
    return this.db.prepare('select * from jobs order by id').all() as unknown as JobRow[];
  }

  jobsForItem(itemId: string): JobRow[] {
    return this.db.prepare('select * from jobs where item_id = ? order by id').all(itemId) as unknown as JobRow[];
  }

  recentEvents(limit = 50, jobId?: number, kind?: string, item?: string): EventRow[] {
    if (kind !== undefined && jobId !== undefined) {
      return this.db
        .prepare(`select * from events where job_id = ? and kind = ? ${item !== undefined ? "and json_extract(data, '$.item') = ?" : ''} order by id desc limit ?`)
        .all(...((item !== undefined ? [jobId, kind, item, limit] : [jobId, kind, limit]) as (string | number)[])) as unknown as EventRow[];
    }
    if (kind !== undefined) {
      return this.db
        .prepare(`select * from events where kind = ? ${item !== undefined ? "and json_extract(data, '$.item') = ?" : ''} order by id desc limit ?`)
        .all(...((item !== undefined ? [kind, item, limit] : [kind, limit]) as (string | number)[])) as unknown as EventRow[];
    }
    if (jobId !== undefined) {
      return this.db
        .prepare('select * from events where job_id = ? order by id desc limit ?')
        .all(jobId, limit) as unknown as EventRow[];
    }
    return this.db.prepare('select * from events order by id desc limit ?').all(limit) as unknown as EventRow[];
  }

  /** API-equivalent cost of every session (builders, proposers, examiners). */
  sumSessionCost(): number {
    const r = this.db.prepare("select coalesce(sum(json_extract(data, '$.cost_usd')), 0) as c from events where kind = 'agent_result'").get() as { c: number };
    return Number(r.c);
  }

  /**
   * Events of a kind since a time. `project`: undefined counts every project,
   * null only the factory's own (events without a project field), a name only
   * that project's.
   */
  countEvents(kind: string, sinceMs: number, project?: string | null): number {
    if (project === undefined) {
      const r = this.db.prepare('select count(*) as n from events where kind = ? and ts >= ?').get(kind, sinceMs) as { n: number };
      return Number(r.n);
    }
    const r = (
      project === null
        ? this.db.prepare("select count(*) as n from events where kind = ? and ts >= ? and json_extract(data, '$.project') is null").get(kind, sinceMs)
        : this.db.prepare("select count(*) as n from events where kind = ? and ts >= ? and json_extract(data, '$.project') = ?").get(kind, sinceMs, project)
    ) as { n: number };
    return Number(r.n);
  }

  /** Consistent copy of the database (for agents to read without touching the live file). */
  snapshot(file: string): void {
    if (/['\n]/.test(file)) throw new Error('bad snapshot path');
    this.db.exec(`vacuum into '${file}'`);
  }

  getState(key: string): string | undefined {
    const r = this.db.prepare('select value from state where key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }

  setState(key: string, value: string | number | null): void {
    if (value === null) {
      this.db.prepare('delete from state where key = ?').run(key);
      return;
    }
    this.db
      .prepare('insert into state(key, value) values (?, ?) on conflict(key) do update set value = excluded.value')
      .run(key, String(value));
  }

  close(): void {
    this.db.close();
  }
}

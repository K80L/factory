// Builds the /api/state snapshot from the factory database (read-only).
import { FactoryDb } from '../../kernel/db.ts';
import type { EventRow, JobRow } from '../../kernel/db.ts';

export const MAX_JOBS = 50;
export const MAX_EVENTS = 100;
export const RUNNING_WINDOW_MS = 20_000;
/** Hard ceiling for the serialized response (the contract allows < 200 KB). */
export const MAX_BYTES = 190_000;

export interface FactoryInfo {
  running: boolean;
  phase: string | null;
  heartbeat: number | null;
  paused_until: number | null;
  paused_reason: string | null;
}

export interface DashboardEvent {
  id: number;
  ts: number;
  job_id: number | null;
  kind: string;
  data: Record<string, unknown>;
}

export interface DashboardState {
  factory: FactoryInfo;
  usage: unknown;
  jobs: JobRow[];
  events: DashboardEvent[];
}

/** A state value as a number, or null when missing or not numeric. */
function numberOrNull(v: string | undefined): number | null {
  if (v === undefined || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseData(text: string): Record<string, unknown> {
  const v = parseJson(text);
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  if (v === null && text.trim() !== 'null') return { raw: text };
  return { value: v };
}

/** Runs a query; a database without the factory tables yet reads as empty. */
function rows<T>(fn: () => T[]): T[] {
  try {
    return fn();
  } catch (e) {
    if (/no such table/i.test((e as Error).message)) return [];
    throw e;
  }
}

function state(db: FactoryDb, key: string): string | undefined {
  try {
    return db.getState(key);
  } catch (e) {
    if (/no such table/i.test((e as Error).message)) return undefined;
    throw e;
  }
}

/** Copy of a JSON value with long strings, arrays and objects cut down. */
export function shrink(value: unknown, maxStr: number, depth = 0, capItems = true): unknown {
  if (typeof value === 'string') return value.length > maxStr ? `${value.slice(0, maxStr)}…` : value;
  if (value === null || typeof value !== 'object') return value;
  const maxItems = capItems ? Math.max(3, Math.floor(maxStr / 10)) : Infinity;
  const squeezed = maxStr < 600;
  if (depth >= 6 && squeezed) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) return value.slice(0, maxItems).map((v) => shrink(v, maxStr, depth + 1, capItems));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).slice(0, maxItems)) out[squeezed ? k.slice(0, 100) : k] = shrink(v, maxStr, depth + 1, capItems);
  return out;
}

function trimJob(j: JobRow, maxStr: number): JobRow {
  const out = { ...j } as Record<string, unknown>;
  for (const [k, v] of Object.entries(out)) if (typeof v === 'string') out[k] = shrink(v, Math.max(maxStr, 64));
  return out as unknown as JobRow;
}

/** Reads one snapshot. `now` is injectable for tests. */
export function readState(db: FactoryDb, now = Date.now()): DashboardState {
  const heartbeat = numberOrNull(state(db, 'heartbeat'));
  const factory: FactoryInfo = {
    running: heartbeat !== null && now - heartbeat <= RUNNING_WINDOW_MS,
    phase: state(db, 'phase') ?? null,
    heartbeat,
    paused_until: numberOrNull(state(db, 'paused_until')),
    paused_reason: state(db, 'paused_reason') ?? null,
  };
  const jobs = rows(() => db.db.prepare('select * from jobs order by id desc limit ?').all(MAX_JOBS) as unknown as JobRow[]);
  const events = rows(() => db.recentEvents(MAX_EVENTS)).map((e: EventRow) => ({
    id: e.id,
    ts: e.ts,
    job_id: e.job_id,
    kind: e.kind,
    data: parseData(e.data),
  }));
  return { factory, usage: parseJson(state(db, 'usage')), jobs, events };
}

/**
 * Serializes a snapshot to at most `maxBytes`, cutting long text first and
 * then dropping the oldest events and jobs until it fits.
 */
export function serializeState(s: DashboardState, maxBytes = MAX_BYTES): string {
  let events = s.events;
  let jobs = s.jobs;
  for (const maxStr of [600, 240, 80, 24]) {
    const body = JSON.stringify({
      factory: s.factory,
      usage: shrink(s.usage, maxStr, 0, false),
      jobs: jobs.map((j) => trimJob(j, maxStr)),
      events: events.map((e) => ({ ...e, data: shrink(e.data, maxStr) })),
    });
    if (Buffer.byteLength(body) <= maxBytes) return body;
  }
  // Still too big (e.g. a tiny budget): drop the oldest rows.
  while (events.length || jobs.length) {
    if (events.length >= jobs.length) events = events.slice(0, Math.floor(events.length / 2));
    else jobs = jobs.slice(0, Math.floor(jobs.length / 2));
    const body = JSON.stringify({
      factory: s.factory,
      usage: shrink(s.usage, 24, 0, false),
      jobs: jobs.map((j) => trimJob(j, 24)),
      events: events.map((e) => ({ ...e, data: shrink(e.data, 24) })),
    });
    if (Buffer.byteLength(body) <= maxBytes) return body;
  }
  return JSON.stringify({ factory: s.factory, usage: null, jobs: [], events: [] });
}

/** Opens the database read-only for one snapshot and closes it again. */
export function snapshot(dbPath: string, now = Date.now()): string {
  const db = new FactoryDb(dbPath, { readOnly: true });
  try {
    return serializeState(readState(db, now));
  } finally {
    db.close();
  }
}

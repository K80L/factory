// Backlog items are markdown files in backlog/ with a small front-matter block:
//
//   ---
//   id: 001
//   title: Live dashboard
//   priority: 1          (lower runs first; default 100)
//   checks: examiner     (optional: the examiner wrote its hidden checks; set by npm run add)
//   ---
//   ## Goal ... ## Contract ...
//
// Every item needs hidden acceptance checks in holdout/<id>-*.test.ts,
// otherwise it is "blocked" and never picked up.
import fs from 'node:fs';
import path from 'node:path';
import type { FactoryDb, JobRow } from './db.ts';
import { config } from './config.ts';

export interface BacklogItem {
  id: string;
  title: string;
  priority: number;
  slug: string;
  file: string;
  body: string;
  source: 'human' | 'factory';
  /** Its hidden checks were written by the examiner (a factory item, or one you requested with npm run add), so they must catch enough planted bugs. */
  examinerChecks: boolean;
  holdout: string[]; // absolute paths of hidden checks
}

export type ItemStatus = 'pending' | 'running' | 'done' | 'stuck' | 'blocked' | 'parked';

export function parseItem(file: string, text: string): BacklogItem {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: missing front matter`);
  const meta: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  if (!meta.id || !meta.title) throw new Error(`${file}: front matter needs id and title`);
  const base = path.basename(file, '.md');
  return {
    id: meta.id,
    title: meta.title,
    priority: meta.priority ? Number(meta.priority) : 100,
    slug: base.replace(/^\d+-/, '').replace(/[^a-z0-9-]/gi, '-').toLowerCase() || meta.id,
    file,
    body: m[2].trim(),
    source: meta.source === 'factory' ? 'factory' : 'human',
    examinerChecks: meta.source === 'factory' || meta.checks === 'examiner',
    holdout: [],
  };
}

export function loadBacklog(backlogDir: string, holdoutDir: string): BacklogItem[] {
  if (!fs.existsSync(backlogDir)) return [];
  const holdouts = fs.existsSync(holdoutDir) ? fs.readdirSync(holdoutDir) : [];
  const items: BacklogItem[] = [];
  for (const name of fs.readdirSync(backlogDir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('_')) continue;
    const file = path.join(backlogDir, name);
    const item = parseItem(file, fs.readFileSync(file, 'utf8'));
    item.holdout = holdouts
      .filter((h) => h.endsWith('.test.ts') && (h.startsWith(`${item.id}-`) || h.startsWith(`${item.id}.`)))
      .map((h) => path.join(holdoutDir, h));
    items.push(item);
  }
  return items.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}

/**
 * Builds since the item's last retry that ended in a failure, including the ones an engine
 * rollback relabeled as not counting: those still cost a build, so they count toward the cap.
 */
export function countedBuilds(db: FactoryDb, key: string): JobRow[] {
  const after = Number(db.getState(`retry_after:${key}`) ?? 0);
  return db.jobsForItem(key).filter((j) => j.id > after && (j.status === 'failed' || (j.status === 'aborted' && /^engine rolled back/.test(j.failure ?? ''))));
}

/** Failed jobs that count as attempts: those after the item's last retry (state `retry_after:<key>`, see retry.ts). */
export function countedFailures(db: FactoryDb, key: string): JobRow[] {
  const after = Number(db.getState(`retry_after:${key}`) ?? 0);
  return db.jobsForItem(key).filter((j) => j.status === 'failed' && j.id > after);
}

/** `key` is the id the item's jobs are recorded under (see itemKey in project.ts). */
export function itemStatus(db: FactoryDb, item: BacklogItem, maxAttempts: number, key = item.id): ItemStatus {
  const jobs = db.jobsForItem(key);
  // merged:<key>: its merge is on main, maybe from another machine (see noteMerges in run.ts).
  if (db.getState(`merged:${key}`) || jobs.some((j) => j.status === 'merged')) return 'done';
  if (jobs.some((j) => j.status === 'running')) return 'running';
  if (db.getState(`parked:${key}`)) return 'parked';
  if (countedFailures(db, key).length >= maxAttempts) return 'stuck';
  if (countedBuilds(db, key).length >= config.maxBuilds) return 'stuck';
  if (!item.holdout.length) return 'blocked';
  return 'pending';
}

export function nextItemId(items: BacklogItem[]): string {
  const max = items.reduce((m, i) => (/^\d+$/.test(i.id) ? Math.max(m, Number(i.id)) : m), 0);
  return String(max + 1).padStart(3, '0');
}

export function pickNext(db: FactoryDb, items: BacklogItem[], maxAttempts: number, keyOf: (i: BacklogItem) => string = (i) => i.id): BacklogItem | undefined {
  return items.find((i) => itemStatus(db, i, maxAttempts, keyOf(i)) === 'pending');
}

// Items the owner asked for with `npm run add`, waiting for the running factory.
//
//   npm run add -- "<request>"  → a drafting session writes the item; you approve it
//   .factory/requests/<n>.json  → queued here
//   the factory's loop          → examiner writes hidden checks, red check, item committed
//
// Only the factory's loop writes the backlog and the hidden checks, so `npm run add`
// never races it. A request it can't turn into an item moves to requests/rejected/.
// One that hits an error stays queued: an error is usually the API or git, not the
// request, and the factory hard-stops after a few errors in a row anyway. To cancel a
// queued request, delete its file before the factory takes it.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import type { Proposal } from './selfbacklog.ts';

export interface QueuedRequest {
  request: string; // what the owner typed
  title: string;
  goal: string;
  contract: string;
  rationale: string;
  queuedAt: number;
  id?: string; // the item id, set on the factory's first try, so retries keep it
}

/** Remember the item id a request was given. */
export function setRequestId(file: string, id: string): void {
  const req = JSON.parse(fs.readFileSync(file, 'utf8')) as QueuedRequest;
  if (req.id === id) return;
  req.id = id;
  fs.writeFileSync(file + '.tmp', JSON.stringify(req, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}

export const requestsDir = (): string => path.join(path.dirname(config.dbPath), 'requests');

export function queueRequest(request: string, draft: Proposal, now = Date.now()): string {
  const dir = requestsDir();
  fs.mkdirSync(dir, { recursive: true });
  const q: QueuedRequest = { request, title: draft.title.trim(), goal: draft.goal, contract: draft.contract, rationale: draft.rationale, queuedAt: now };
  // Written whole, then renamed, so the factory never reads half a file.
  const file = path.join(dir, `${now}-${process.pid}.json`);
  fs.writeFileSync(file + '.tmp', JSON.stringify(q, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
  return file;
}

/** Queued requests, oldest first. Read-only: a file that doesn't parse has req null. */
export function queuedRequests(dir = requestsDir()): { file: string; req: QueuedRequest | null }[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^\d+-\d+\.json$/.test(n)).sort().map((name) => {
    const file = path.join(dir, name);
    try {
      const req = JSON.parse(fs.readFileSync(file, 'utf8')) as QueuedRequest;
      if (['request', 'title', 'goal', 'contract', 'rationale'].every((k) => typeof (req as any)[k] === 'string')) return { file, req };
    } catch {}
    return { file, req: null };
  });
}

export function rejectRequest(file: string, reason: string): void {
  const dir = path.join(path.dirname(file), 'rejected');
  fs.mkdirSync(dir, { recursive: true });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  fs.writeFileSync(path.join(dir, path.basename(file)), JSON.stringify({ ...body, rejected: reason, rejectedAt: Date.now() }, null, 2) + '\n');
  fs.rmSync(file, { force: true });
}

export function finishRequest(file: string): void {
  fs.rmSync(file, { force: true });
}

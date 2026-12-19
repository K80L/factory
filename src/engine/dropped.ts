// Proposals that never reached the backlog: rejected, invalid, or cut off
// (proposed, then never examined or added). Pure functions, no I/O.
// The engine adds the result to the factory's proposer prompt.
import type { EventRow } from '../../kernel/db.ts';

type Label = 'unfinished' | 'rejected' | 'invalid' | 'accepted';

interface Entry {
  label: Label;
  id: string | null;
  title: string | null;
  reason: string | null;
}

export const DROPPED_HEADING = '# Proposals that never reached the backlog';

function parseData(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const v = JSON.parse(raw);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function idOf(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function cleanReason(s: string): string {
  const c = clean(s);
  return c.length > 200 ? `${c.slice(0, 200)}…` : c;
}

/** Walks proposal and item_added events (factory only) into entries, in creation order. */
export function proposalEntries(events: EventRow[], project?: string): Entry[] {
  const sorted = [...events].sort((a, b) => a.id - b.id);
  const entries: Entry[] = [];
  let open: Entry | null = null;
  for (const e of sorted) {
    const data = parseData(e.data);
    if (project === undefined ? typeof data.project === 'string' : data.project !== project) continue;
    if (e.kind === 'proposal') {
      const outcome = data.outcome;
      if (outcome === 'proposed') {
        const id = idOf(data.id);
        if (id === null) {
          open = null;
        } else {
          open = { label: 'unfinished', id, title: str(data.title), reason: null };
          entries.push(open);
        }
      } else if (outcome === 'invalid') {
        const reason = Array.isArray(data.errors) ? data.errors.map((x) => String(x)).join('; ') : null;
        entries.push({ label: 'invalid', id: null, title: str(data.title), reason });
        open = null;
      } else if (outcome === 'skip') {
        open = null;
      } else if (outcome === 'rejected') {
        const id = idOf(data.id);
        if (open && id !== null && id === open.id) {
          open.label = 'rejected';
          open.reason = str(data.reason);
          open = null;
        }
      }
    } else if (e.kind === 'item_added') {
      const id = idOf(data.id);
      if (open && id !== null && id === open.id) {
        open.label = 'accepted';
        open = null;
      }
    }
  }
  return entries.filter((x) => x.label !== 'accepted');
}

export function droppedProposals(events: EventRow[], backlogIds: string[], projectOrLimit?: string | number, limitOrProject?: number | string): string {
  // The third argument is the project (string) or, as before, the limit (number).
  const project = typeof projectOrLimit === 'string' ? projectOrLimit : typeof limitOrProject === 'string' ? limitOrProject : undefined;
  const limit = typeof projectOrLimit === 'number' ? projectOrLimit : typeof limitOrProject === 'number' ? limitOrProject : 10;
  const inBacklog = new Set(backlogIds);
  const listed = proposalEntries(events, project).filter((x) => x.id === null || !inBacklog.has(x.id));
  if (listed.length === 0) return '';
  const n = Math.max(0, Math.floor(limit));
  const lines = [
    DROPPED_HEADING,
    'These proposals were rejected, invalid, or cut off before they were examined or added. Don\'t propose them again, or something close to them, unless you can say why they ended and how yours avoids it.',
    `Total: ${listed.length}`,
  ];
  for (const x of listed.slice().reverse().slice(0, n)) {
    const title = x.title === null ? '-' : clean(x.title);
    const reason = x.label === 'unfinished' || x.reason === null ? '-' : cleanReason(x.reason);
    lines.push(`- ${x.label} | ${x.id ?? '-'} | ${title} | ${reason}`);
  }
  return lines.join('\n');
}

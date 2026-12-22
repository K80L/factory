// Later items whose titles repeat a stuck or parked item.
function tokens(title: string): Set<string> {
  return new Set(title.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3));
}

function similar(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter) >= 0.5;
}

export function repeatedTitles(items: { id: string; title: string; status: string }[]): string {
  try {
    if (!Array.isArray(items)) return '';
    const list: { id: string; status: string; tok: Set<string> }[] = [];
    for (const it of items) {
      if (!it || typeof it !== 'object' || typeof it.title !== 'string' || typeof it.status !== 'string') continue;
      list.push({ id: String(it.id), status: it.status, tok: tokens(it.title) });
    }
    const repeats: { stuck: string; later: string; status: string }[] = [];
    for (const s of list) {
      if (s.status !== 'stuck' && s.status !== 'parked') continue;
      for (const l of list) {
        if (l.id > s.id && similar(s.tok, l.tok)) repeats.push({ stuck: s.id, later: l.id, status: s.status });
      }
    }
    if (repeats.length === 0) return '';
    repeats.sort((a, b) => (a.stuck < b.stuck ? -1 : a.stuck > b.stuck ? 1 : a.later < b.later ? -1 : a.later > b.later ? 1 : 0));
    return [
      '# Items that repeated a stuck item',
      ...repeats.map((r) => `- ${r.later} repeats ${r.stuck} (${r.status})`),
      'Do not propose another variant of these. Propose something on a different subject, or say what made the stuck one fail and how yours avoids it.',
    ].join('\n');
  } catch {
    return '';
  }
}

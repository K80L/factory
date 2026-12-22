// Which src/ files earlier items touched, and how those items ended.
const FILE_REF = /src\/[A-Za-z0-9_./-]+\.ts/g;

export function hotFiles(items: { id: string; status: string; text: string }[]): string {
  try {
    const stuck = new Map<string, Set<string>>();
    const done = new Map<string, Set<string>>();
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object' || typeof item.status !== 'string' || typeof item.text !== 'string') continue;
      const isDone = item.status === 'done';
      if (!isDone && item.status !== 'stuck' && item.status !== 'parked') continue;
      const target = isDone ? done : stuck;
      for (const m of item.text.matchAll(FILE_REF)) {
        const file = m[0].replace(/[.,]$/, '');
        if (!target.has(file)) target.set(file, new Set());
        target.get(file)!.add(String(item.id));
      }
    }
    const hot = [...stuck.entries()].filter(([, ids]) => ids.size >= 2);
    if (hot.length === 0) return '';
    hot.sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const lines = ['# Files where earlier items got stuck'];
    for (const [file, ids] of hot) {
      const d = [...(done.get(file) ?? [])].sort();
      const doneText = d.length === 0 ? '0 done' : `${d.length} done (${d.join(', ')})`;
      lines.push(`- ${file}: ${ids.size} stuck or parked (${[...ids].sort().join(', ')}), ${doneText}`);
    }
    lines.push('Before proposing an item on one of these files, prefer to touch a different file, or propose a smaller change that fits in one contract clause.');
    return lines.join('\n');
  } catch {
    return '';
  }
}

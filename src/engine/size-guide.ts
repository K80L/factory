// How big finished contracts were compared with stuck or parked ones.
const BULLET = /^(- |\d+\. )/;

function contractSize(text: string): number | null {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trimEnd() === '## Contract');
  if (start < 0) return null;
  let size = 0;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) break;
    if (BULLET.test(lines[i].trimStart())) size++;
  }
  return size;
}

function median(sizes: number[]): number {
  const s = [...sizes].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : Math.floor((s[mid - 1] + s[mid]) / 2);
}

export function contractSizeGuide(items: { id: string; status: string; text: string }[]): string {
  const done: number[] = [];
  const trouble: { id: string; size: number }[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object' || typeof item.status !== 'string' || typeof item.text !== 'string') continue;
    const isDone = item.status === 'done';
    if (!isDone && item.status !== 'stuck' && item.status !== 'parked') continue;
    const size = contractSize(item.text);
    if (size === null) continue;
    if (isDone) done.push(size);
    else trouble.push({ id: String(item.id), size });
  }
  if (done.length === 0 || trouble.length === 0) return '';
  let worst = trouble[0];
  for (const t of trouble) if (t.size > worst.size || (t.size === worst.size && t.id < worst.id)) worst = t;
  const doneMedian = median(done);
  return [
    '# How big a contract can be',
    `- done: ${done.length} items, median ${doneMedian} contract bullets`,
    `- stuck or parked: ${trouble.length} items, median ${median(trouble.map((t) => t.size))} contract bullets`,
    `- biggest stuck or parked: ${worst.id} (${worst.size} bullets)`,
    `Keep new contracts at or below the done median plus 5 bullets (median + 5, so at most ${doneMedian + 5} bullets), and split anything bigger into two items.`,
  ].join('\n');
}

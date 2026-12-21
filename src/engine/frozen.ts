// What finished items froze: lines of done items' text that promise something stays unchanged.
const TRIGGER = /unchanged|byte for byte|byte-for-byte|character for character|exactly as today|as today|do not edit|must stay/i;
const PATH_LIKE = /[\w./-]+\.(ts|md|json)|(^|[^\w./-])(src|test|docs)\//;
const CUT = 240;

export function frozenClaims(items: { id: string; text: string }[], limit = 10): string {
  const seen = new Set<string>();
  const bullets: string[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (bullets.length >= limit) break;
    if (!item || typeof item.text !== 'string') continue;
    for (const raw of item.text.split('\n')) {
      if (bullets.length >= limit) break;
      const line = raw.trim();
      if (!line || !TRIGGER.test(line) || !PATH_LIKE.test(line)) continue;
      if (seen.has(line)) continue;
      seen.add(line);
      const claim = line.length > CUT ? `${line.slice(0, CUT)}…` : line;
      bullets.push(`- ${item.id}: ${claim}`);
    }
  }
  if (bullets.length === 0) return '';
  return [
    '# What finished items froze',
    'The hidden checks of these items run again after every job, and an item that contradicts one of them will fail at the regression gate.',
    ...bullets,
  ].join('\n');
}

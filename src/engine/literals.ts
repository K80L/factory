// Exact literals from an item's contract, listed in the builder prompt.
export const LITERALS_HEADING = '# Contract literals';
const MAX_LITERALS = 25;
const MAX_LENGTH = 80;

/** Backtick-quoted literals of the Contract section (whole text if none). Never throws. */
export function contractLiterals(itemText: string): string[] {
  if (typeof itemText !== 'string' || itemText === '') return [];
  try {
    const lines = itemText.split('\n');
    let start = lines.findIndex((l) => l.startsWith('## Contract'));
    let end = lines.length;
    if (start >= 0) {
      for (let i = start + 1; i < lines.length; i++) {
        if (lines[i].startsWith('## ') && !lines[i].startsWith('## Contract')) {
          end = i;
          break;
        }
      }
    } else {
      start = 0;
    }
    const out: string[] = [];
    const seen = new Set<string>();
    let fenced = false;
    for (const line of lines.slice(start, end)) {
      if (line.trimStart().startsWith('```')) {
        fenced = !fenced;
        continue;
      }
      if (fenced) continue;
      for (const m of line.matchAll(/`([^`]*)`/g)) {
        const lit = m[1].trim().replaceAll('—', '-');
        if (lit === '' || lit.length > MAX_LENGTH) continue;
        if (!/[\p{L}\p{N}]/u.test(lit)) continue;
        if (lit.length <= 3 && /^\p{Ll}+$/u.test(lit)) continue;
        if (seen.has(lit)) continue;
        seen.add(lit);
        out.push(lit);
        if (out.length >= MAX_LITERALS) return out;
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** The prompt section for the literals, or '' when there are none. */
export function literalsBlock(itemText: string): string {
  const lits = contractLiterals(itemText);
  if (lits.length === 0) return '';
  return [
    LITERALS_HEADING,
    ...lits.map((l) => `- \`${l}\``),
    '',
    'Use each literal exactly as written, and assert it in at least one test.',
  ].join('\n');
}

/** Puts the block right after the item text of a builder prompt. */
export function withLiterals(prompt: string, item: { id: string; title: string; body: string }): string {
  const block = literalsBlock(item?.body);
  if (!block) return prompt;
  const head = `# Backlog item ${item.id}: ${item.title}\n\n${item.body}`;
  const at = prompt.indexOf(head);
  if (at < 0) return prompt;
  const end = at + head.length;
  return `${prompt.slice(0, end)}\n\n${block}${prompt.slice(end)}`;
}

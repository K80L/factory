// Maps failing test names from a previous failure to the contract bullets they most likely test.
export const CLAUSES_HEADING = '# Contract clauses behind the failing tests';

const MAX_LINES = 6;
const MAX_LINE = 300;

function tokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.toLowerCase().match(/[a-z0-9]+/g) ?? []) if (m.length >= 3) out.add(m);
  return out;
}

function failingNames(failure: string): string[] {
  const names: string[] = [];
  for (const line of failure.split('\n')) {
    const m = /^\s*(?:✖ |not ok )(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].replace(/ \(\d+(?:\.\d+)?ms\)\s*$/, '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function failingClauses(itemBody: string, previousFailure?: string | null): string {
  if (typeof previousFailure !== 'string' || !previousFailure.trim()) return '';
  const names = failingNames(previousFailure);
  if (!names.length) return '';
  const bullets = String(itemBody ?? '')
    .split('\n')
    .map((l) => l.trimStart())
    .filter((l) => l.startsWith('- ') || l.startsWith('* '))
    .map((l) => l.slice(2).trim())
    .map((text) => ({ text, tokens: tokens(text) }));
  const lines: string[] = [];
  for (const name of names) {
    const nt = tokens(name);
    let best = -1;
    let bestScore = 0;
    bullets.forEach((b, i) => {
      let score = 0;
      for (const t of nt) if (b.tokens.has(t)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (bestScore < 2) continue;
    lines.push(`- ${name} -> ${bullets[best].text}`.slice(0, MAX_LINE));
    if (lines.length === MAX_LINES) break;
  }
  if (!lines.length) return '';
  return `${CLAUSES_HEADING}\n${lines.join('\n')}`;
}

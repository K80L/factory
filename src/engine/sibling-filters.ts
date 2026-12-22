// Points the builder at src/ tools that already implement a --project filter.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const SIBLING_HEADING = '# Existing --project filters';

/** Block listing src/ tools with a working --project filter, or '' . Never throws. */
export function siblingFilterBlock(itemText: string, root: string): string {
  if (typeof itemText !== 'string' || !itemText.includes('--project')) return '';
  const dir = path.join(root, 'src');
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.test.ts'))
      .map((e) => e.name)
      .sort();
  } catch {
    return '';
  }
  const bullets: string[] = [];
  for (const name of names) {
    let text: string;
    try {
      text = readFileSync(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    if (!text.includes('--project')) continue;
    bullets.push(`- src/${name}${text.includes('project-of.ts') ? ' (uses src/project-of.ts)' : ''}`);
  }
  if (bullets.length === 0) return '';
  return `${SIBLING_HEADING}\n${bullets.join('\n')}\nRead these files and follow how they parse the flag, report a missing value, and label the output.`;
}

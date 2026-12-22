// Names of tests that failed on two or more earlier failed jobs of one item.
// repeatedFailures is pure; loadRepeatedFailures reads the DB (never throws).
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_BULLETS = 8;
const MAX_BULLET = 200;

function namesIn(text: string): string[] {
  const names: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimStart();
    let rest: string;
    if (line.startsWith('✖ ')) rest = line.slice(2);
    else if (line.startsWith('not ok ')) rest = line.slice(7);
    else if (/^FAIL +/.test(line)) rest = line.replace(/^FAIL +/, '').replace(/ \d+(?:\.\d+)?ms$/, '');
    else if (line.startsWith('× ') || line.startsWith('✗ ')) rest = line.slice(2).replace(/ (?:\(\d+(?:\.\d+)?ms\)|\d+(?:\.\d+)?ms)$/, '');
    else continue;
    const name = rest.trim().replace(/ \(\d+(?:\.\d+)?ms\)$/, '').trim().replaceAll('—', '-');
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

export function repeatedFailures(failures: string[]): string {
  const counts = new Map<string, number>();
  for (const text of failures) {
    for (const name of namesIn(text)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const order = [...counts.keys()];
  const kept = order.filter((n) => counts.get(n)! >= 2);
  kept.sort((a, b) => counts.get(b)! - counts.get(a)! || order.indexOf(a) - order.indexOf(b));
  if (kept.length === 0) return '';
  const lines = kept.slice(0, MAX_BULLETS).map((n) => `- ${n} (${counts.get(n)} attempts)`.slice(0, MAX_BULLET));
  if (kept.length > MAX_BULLETS) lines.push(`- ... and ${kept.length - MAX_BULLETS} more`);
  return `# Tests that keep failing\nThese tests failed on ${failures.length} earlier attempts at this item. Changing details around the same approach did not fix them. Re-read the contract lines these tests check and change how you read them before you write code.\n${lines.join('\n')}`;
}

/** Failure texts of the item's failed jobs, in job id order. Any problem gives none. */
export function loadRepeatedFailures(itemId: string, env: Record<string, string | undefined> = process.env): string[] {
  const dbFile = env.FACTORY_DB;
  if (!dbFile) return [];
  try {
    const root = env.FACTORY_ROOT;
    const file = root ? path.join(root, 'kernel', 'db.ts') : path.join(import.meta.dirname, '..', '..', 'kernel', 'db.ts');
    const { FactoryDb } = createRequire(pathToFileURL(file).href)(file);
    const db = new FactoryDb(dbFile, { readOnly: true });
    try {
      return db
        .jobsForItem(itemId)
        .filter((j: any) => j.status === 'failed' && j.failure != null)
        .map((j: any) => j.failure as string);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** Puts the repeated-failure block before the "# Rules" heading that follows the item text, or at the end. */
export function withRepeatedBlock(prompt: string, block: string, body: unknown): string {
  if (!block) return prompt;
  const from = typeof body === 'string' ? Math.max(0, prompt.indexOf(body) + body.length) : 0;
  const at = prompt.indexOf('\n# Rules\n', from);
  if (at < 0) return `${prompt}\n\n${block}`;
  return `${prompt.slice(0, at)}\n${block}\n${prompt.slice(at)}`;
}

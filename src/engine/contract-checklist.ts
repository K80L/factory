// Numbered checklist of an item's Contract entries, listed in the builder prompt.
const MAX_ENTRIES = 20;
const MAX_ENTRY = 300;
const MAX_TOTAL = 3000;
export const CHECKLIST_SENTENCE =
  'Before you finish, make sure every numbered line above is covered by at least one test that runs the real code, including error paths, boundaries and exit codes.';

const indentOf = (l: string): number => l.length - l.trimStart().length;
const LIST = /^(?:[-*] |\d+\. )/;

export function contractChecklist(itemBody: string): string {
  const lines = String(itemBody).split('\n');
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^#{1,6}\s+Contract\b/i.test(lines[i].trim())) {
      start = i;
      level = lines[i].trim().match(/^#+/)![0].length;
      break;
    }
  }
  if (start < 0) return '';
  const entries: string[] = [];
  let fenced = false;
  let cur: { text: string; indent: number } | null = null;
  const flush = () => {
    if (cur) entries.push(cur.text);
    cur = null;
  };
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const h = t.match(/^(#{1,6})\s/);
    if (h) {
      if (h[1].length <= level) break;
      flush();
      continue;
    }
    if (t === '') continue;
    if (LIST.test(t)) {
      flush();
      cur = { text: t.replace(/^(?:[-*] |\d+\. )/, ''), indent: indentOf(line) };
    } else if (cur && indentOf(line) > cur.indent) {
      cur.text += ` ${t}`;
    } else {
      flush();
    }
  }
  flush();
  if (entries.length === 0) return '';
  const clean = entries.map((e) => e.replace(/\s+/g, ' ').trim().slice(0, MAX_ENTRY).replaceAll('—', '-'));
  const out = ['# Contract checklist', ...clean.slice(0, MAX_ENTRIES).map((e, i) => `${i + 1}. ${e}`)];
  if (clean.length > MAX_ENTRIES) out.push(`- ... and ${clean.length - MAX_ENTRIES} more`);
  return out.join('\n').slice(0, MAX_TOTAL);
}

/** Puts the checklist and its sentence after the item body, before "# Rules". */
export function withContractChecklist(prompt: string, item: { id?: unknown; body?: unknown } | undefined): string {
  const list = contractChecklist(typeof item?.body === 'string' ? item.body : '');
  if (!list) return prompt;
  const from = typeof item?.body === 'string' ? Math.max(0, prompt.indexOf(item.body) + item.body.length) : 0;
  const at = prompt.indexOf('\n# Rules\n', from);
  if (at < 0) return prompt;
  return `${prompt.slice(0, at)}\n${list}\n\n${CHECKLIST_SENTENCE}\n${prompt.slice(at)}`;
}

// Summary of planted bugs that earlier hidden checks missed, for the examiner prompt.
// Pure functions, no I/O. The survivor format is parsed here (same as parseSurvivor in
// src/calibration.ts, which test/engine-lessons.test.ts checks) because the engine runs
// from a copy of src/ with no kernel/, and calibration.ts imports the kernel statically.
import type { CalibrationRow } from '../calibration.ts';

// Format of describeMutant in kernel/mutate.ts.
const SURVIVOR = /^(.+?):(\d+)  (.+?) → (.+?)   in: (.*)$/;
const TYPE_ONLY = ['type ', 'export type ', 'interface ', 'export interface ', 'import '];

interface Parsed { file: string; line: number; from: string; to: string; kind: string; code: string }

function kindOf(from: string): string {
  if (from === 'true' || from === 'false') return 'boolean';
  if (/^\d+$/.test(from)) return 'number';
  if (from.startsWith("'") || from.startsWith('"') || from.startsWith('`')) return 'string';
  return 'operator';
}

function parse(s: string): Parsed | undefined {
  const m = SURVIVOR.exec(s);
  if (!m) return undefined; // kind 'unparsed'
  return { file: m[1], line: Number(m[2]), from: m[3], to: m[4], kind: kindOf(m[3]), code: m[5] };
}

function survivorsOf(row: CalibrationRow): { item: string; list: Parsed[] } {
  let data: any;
  try {
    data = JSON.parse(row.data);
  } catch {
    return { item: '?', list: [] };
  }
  if (data === null || typeof data !== 'object' || !Array.isArray(data.survivors)) return { item: '?', list: [] };
  const list: Parsed[] = [];
  for (const s of data.survivors) {
    if (typeof s !== 'string') continue;
    const p = parse(s);
    if (!p) continue;
    const code = p.code.trimStart();
    if (TYPE_ONLY.some((t) => code.startsWith(t))) continue;
    list.push(p);
  }
  return { item: typeof data.item === 'string' ? data.item : '?', list };
}

export function survivorLessons(rows: CalibrationRow[], limit = 8): string {
  const counts = new Map<string, number>();
  const examples: string[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const { item, list } = survivorsOf(rows[i]);
    for (const p of list) {
      counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
      if (examples.length < limit) {
        const code = p.code.trim();
        const shown = code.length > 160 ? `${code.slice(0, 160)}…` : code;
        examples.push(`- ${item} ${p.file}:${p.line} \`${p.from}\` → \`${p.to}\` in: ${shown}`);
      }
    }
  }
  if (counts.size === 0) return '';
  const kinds = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  return [
    '# Bugs earlier checks missed',
    'Planted bugs like these got past the hidden checks written for earlier items, mostly at boundaries (flipped operators, changed numbers and booleans).',
    'Where this item has similar code, write checks that would fail on such a change: test both sides of each boundary and exact values.',
    `Kinds: ${kinds}`,
    ...examples,
  ].join('\n');
}

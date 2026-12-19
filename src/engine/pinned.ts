// Builder-prompt block: names engine functions whose exact output earlier tests pin.
export interface TestFile {
  name: string;
  text: string;
}

export const PINNED_HEADING = '# Existing tests pin engine prompt output';
const MAX_LINES = 40;

const IMPORT_RE = /^[ \t]*import\s+([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gm;

function baseName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

/** The engine module a specifier points at, or '' when it is not one. */
function engineModule(spec: string, fileName: string): string {
  const m = /(?:^|\/)([\w.-]+)\.ts$/.exec(spec);
  if (!m) return '';
  if (spec.includes('/engine/')) return m[1];
  if (spec === `./${m[1]}.ts` && baseName(fileName).startsWith('engine')) return m[1];
  return '';
}

function namedImports(clause: string): string[] {
  const open = clause.indexOf('{');
  const close = clause.indexOf('}');
  if (open < 0 || close < open) return [];
  const names: string[] = [];
  for (const part of clause.slice(open + 1, close).split(',')) {
    const p = part.trim();
    if (!p || /^type\s/.test(p)) continue;
    names.push(p.split(/\s+as\s+/)[0].trim());
  }
  return names;
}

export function pinnedExports(testFiles: TestFile[]): { module: string; names: string[] }[] {
  const byModule = new Map<string, Set<string>>();
  for (const f of testFiles) {
    if (!f.name.endsWith('.test.ts')) continue;
    for (const m of f.text.matchAll(IMPORT_RE)) {
      if (/^type[\s{]/.test(m[1])) continue;
      const mod = engineModule(m[2], f.name);
      if (!mod) continue;
      const names = namedImports(m[1]);
      if (names.length === 0) continue;
      const set = byModule.get(mod) ?? new Set<string>();
      for (const n of names) set.add(n);
      byModule.set(mod, set);
    }
  }
  return [...byModule.keys()].sort().map((module) => ({ module, names: [...byModule.get(module)!].sort() }));
}

export function engineChangeNotes(itemText: string, testFiles: TestFile[]): string {
  if (!itemText.includes('src/engine')) return '';
  const pinned = pinnedExports(testFiles);
  const head = [PINNED_HEADING, '', "Finished items' tests compare the exact output of engine prompt functions."];
  const tail = [
    '',
    'Leave their output unchanged for every existing input.',
    'Put new prompt content in a new module, and attach it in `answer()` in `src/engine/main.ts` only when it is non-empty.',
    'Run the whole test suite before you finish.',
  ];
  const room = MAX_LINES - head.length - tail.length;
  const lines = pinned.slice(0, room).map((p) => `- ${p.module}.ts: ${p.names.join(', ')}`);
  const out = [...head, ...lines, ...tail];
  return out.join('\n').trim();
}

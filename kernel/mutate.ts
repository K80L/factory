// Mutation testing: plant small bugs in the builder's code and count how many
// the hidden checks catch. Mechanical (no model involved), so nothing in the
// factory can talk its way past it.
//
// Mutations are applied only to code: never inside comments, template literals
// or import lines. Operators must have spaces around them, which skips generics
// and arrow functions.

export interface Mutant {
  file: string; // repo-relative
  offset: number;
  line: number;
  from: string;
  to: string;
  op: string;
}

const OPERATORS: [string, string][] = [
  [' === ', ' !== '], [' !== ', ' === '], [' == ', ' != '], [' != ', ' == '],
  [' <= ', ' < '], [' >= ', ' > '], [' < ', ' <= '], [' > ', ' >= '],
  [' && ', ' || '], [' || ', ' && '], [' ?? ', ' || '],
  [' + ', ' - '], [' - ', ' + '], [' * ', ' / '], [' / ', ' * '],
];

const isIdent = (c: string | undefined) => !!c && /[A-Za-z0-9_$]/.test(c);

/** Lines whose string literals must not change (module specifiers). */
function importLines(src: string): Set<number> {
  const set = new Set<number>();
  src.split('\n').forEach((l, i) => {
    if (/^\s*(import|export)\b.*\bfrom\b|^\s*import\s+['"]|\bimport\(|\brequire\(/.test(l)) set.add(i + 1);
  });
  return set;
}

export function findMutants(file: string, src: string): Mutant[] {
  const out: Mutant[] = [];
  const skip = importLines(src);
  let line = 1;
  let i = 0;
  // Stack of template-literal brace depths: inside `${ ... }` we are in code again.
  const tpl: number[] = [];
  let depth = 0;
  const add = (offset: number, from: string, to: string, op: string) => {
    if (!skip.has(line)) out.push({ file, offset, line, from, to, op });
  };

  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    // Comments
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    // Template literal: skip its text, resume code inside ${ }
    if (c === '`') {
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '\n') line++;
        if (src[i] === '`') { i++; break; }
        if (src[i] === '$' && src[i + 1] === '{') {
          i += 2;
          tpl.push(depth);
          depth++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === '{') { depth++; i++; continue; }
    if (c === '}') {
      depth--;
      if (tpl.length && tpl[tpl.length - 1] === depth) {
        // End of ${ }: back inside the template text.
        tpl.pop();
        i++;
        while (i < src.length) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '\n') line++;
          if (src[i] === '`') { i++; break; }
          if (src[i] === '$' && src[i + 1] === '{') {
            i += 2;
            tpl.push(depth);
            depth++;
            break;
          }
          i++;
        }
        continue;
      }
      i++;
      continue;
    }
    // Regex literal: skip it. A '/' starts one when the previous code token can't end an expression.
    if (c === '/' && next !== '/' && next !== '*') {
      let k = i - 1;
      while (k >= 0 && (src[k] === ' ' || src[k] === '\t')) k--;
      const prev = k >= 0 ? src[k] : '';
      const word = /[A-Za-z_$]+$/.exec(src.slice(Math.max(0, k - 10), k + 1))?.[0] ?? '';
      if (prev === '' || prev === '\n' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || ['return', 'typeof', 'case', 'in', 'of'].includes(word)) {
        let j = i + 1;
        let inClass = false;
        while (j < src.length && src[j] !== '\n') {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) break;
          j++;
        }
        i = j + 1;
        while (i < src.length && /[a-z]/.test(src[i])) i++; // flags
        continue;
      }
    }
    // String literal: one mutant that changes its content.
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      const lit = src.slice(i, j + 1);
      if (lit.length > 2 && lit.length <= 82 && !/^.\s*$/.test(lit.slice(0, -1))) {
        add(i, lit, lit.slice(0, -1) + '_' + c, 'string');
      }
      i = j + 1;
      continue;
    }
    // Operators
    let matched = false;
    for (const [from, to] of OPERATORS) {
      if (src.startsWith(from, i - 1) && src[i - 1] === ' ') {
        // from includes the leading space at i-1
        add(i - 1, from, to, 'operator');
        i += from.length - 1;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    // true / false
    if (!isIdent(src[i - 1]) && (src.startsWith('true', i) || src.startsWith('false', i))) {
      const w = src.startsWith('true', i) ? 'true' : 'false';
      if (!isIdent(src[i + w.length])) {
        add(i, w, w === 'true' ? 'false' : 'true', 'boolean');
        i += w.length;
        continue;
      }
    }
    // Integer literals
    if (/[0-9]/.test(c) && !isIdent(src[i - 1]) && src[i - 1] !== '.') {
      let j = i;
      while (j < src.length && /[0-9_]/.test(src[j])) j++;
      if (src[j] !== '.' && !isIdent(src[j]) && src[j] !== 'n') {
        const n = Number(src.slice(i, j).replace(/_/g, ''));
        if (Number.isSafeInteger(n)) add(i, src.slice(i, j), String(n + 1), 'number');
      }
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

export function applyMutant(src: string, m: Mutant): string {
  if (src.slice(m.offset, m.offset + m.from.length) !== m.from) throw new Error(`mutant does not match ${m.file}:${m.line}`);
  return src.slice(0, m.offset) + m.to + src.slice(m.offset + m.from.length);
}

/** Deterministic sample of at most n mutants. */
export function sample<T>(items: T[], n: number, seed: number): T[] {
  let s = seed >>> 0 || 1;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

export function describeMutant(m: Mutant, src: string): string {
  const lineText = src.split('\n')[m.line - 1]?.trim() ?? '';
  return `${m.file}:${m.line}  ${m.from.trim()} → ${m.to.trim()}   in: ${lineText.slice(0, 120)}`;
}

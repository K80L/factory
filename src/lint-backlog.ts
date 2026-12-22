// Lints backlog item files (backlog/NNN-*.md) against a fixed set of rules.
// Usage: node src/lint-backlog.ts [--json] <path>...
// Never writes any file.
import fs from 'node:fs';
import path from 'node:path';

export interface Finding {
  file: string;
  line: number;
  severity: 'error' | 'warning';
  rule: string;
}

const USAGE = 'usage: node src/lint-backlog.ts [--json] <path>...';
const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const KEY_VALUE = /^(\w+):\s*(.*)$/;

export const VAGUE_PHRASES = [
  'etc',
  'and so on',
  'appropriate',
  'appropriately',
  'as needed',
  'if possible',
  'reasonable',
  'reasonably',
  'properly',
  'user-friendly',
  'robust',
  'gracefully',
  'nicely',
  'as appropriate',
];

const VAGUE_RES: [phrase: string, re: RegExp][] = VAGUE_PHRASES.map((p) => [
  p,
  new RegExp(`(?<![A-Za-z0-9])${p.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}(?![A-Za-z0-9])`, 'i'),
]);

const MESSAGES: Record<string, string> = {
  'front-matter': 'file does not start with a --- front-matter block',
  'missing-id': 'front matter has no id',
  'missing-title': 'front matter has no title',
  'id-filename': 'file name does not start with "<id>-"',
  'duplicate-id': 'another item has the same id',
  'duplicate-title': 'another item has the same title',
  'missing-goal': 'no "## Goal" section',
  'missing-contract': 'no "## Contract" section',
  'contract-short': 'Contract section is shorter than 150 characters',
  'contract-long': 'contract has more than 7 clauses',
  'contract-many-files': 'Contract names 4 or more distinct source files under src/',
  'no-src-path': 'Contract does not name a file under src/',
  'no-exit-code': 'Contract describes a command but no exit code',
};

interface Parsed {
  file: string;
  id: string;
  title: string;
}

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lintOne(file: string, rawText: string, out: Finding[]): Parsed | null {
  const add = (line: number, severity: Finding['severity'], rule: string) => out.push({ file, line, severity, rule });
  // A trailing \r on a line is ignored.
  const text = rawText
    .split('\n')
    .map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
    .join('\n');
  const m = FRONT_MATTER.exec(text);
  if (!m) {
    add(1, 'error', 'front-matter');
    return null;
  }
  const meta = new Map<string, string>();
  for (const raw of m[1].split('\n')) {
    const kv = KEY_VALUE.exec(raw.trim());
    if (kv) meta.set(kv[1], kv[2].trim());
  }
  const id = meta.get('id') ?? '';
  const title = meta.get('title') ?? '';
  if (!id) add(1, 'error', 'missing-id');
  if (!title) add(1, 'error', 'missing-title');
  if (id && !path.basename(file).startsWith(`${id}-`)) add(1, 'error', 'id-filename');

  const body = m[2];
  const offset = text.slice(0, text.length - body.length).split('\n').length - 1;
  const lines = body.split('\n');
  const isHeading = (l: string) => l.startsWith('## ');
  const findSection = (name: string): { line: number; body: string[] } | null => {
    const start = lines.findIndex((l) => l.trimEnd() === `## ${name}`);
    if (start < 0) return null;
    let end = start + 1;
    while (end < lines.length && !isHeading(lines[end])) end++;
    return { line: offset + start + 1, body: lines.slice(start + 1, end) };
  };

  if (!findSection('Goal')) add(1, 'error', 'missing-goal');
  const contract = findSection('Contract');
  if (!contract) {
    add(1, 'error', 'missing-contract');
  } else {
    const joined = contract.body.join('\n');
    if (joined.trim().length < 150) add(contract.line, 'error', 'contract-short');
    if (!joined.includes('src/')) add(contract.line, 'error', 'no-src-path');
    if (joined.includes('node src/') && !/exit/i.test(joined)) add(contract.line, 'warning', 'no-exit-code');
    let fenced = false;
    let clauses = 0;
    const srcPaths = new Set<string>();
    contract.body.forEach((l, i) => {
      if (l.trim().startsWith('```')) {
        fenced = !fenced;
        return;
      }
      if (fenced) return;
      for (const sm of l.matchAll(/src\/[A-Za-z0-9_./-]+\.ts/g)) {
        if (!l.slice(0, sm.index).endsWith('test/')) srcPaths.add(sm[0]);
      }
      if (/^(\d+\. |- |\* )/.test(l)) clauses++;
      for (const [phrase, re] of VAGUE_RES) if (re.test(l)) add(contract.line + 1 + i, 'warning', `vague:${phrase}`);
    });
    if (clauses > 7) add(contract.line, 'warning', 'contract-long');
    if (srcPaths.size >= 4) add(contract.line, 'warning', 'contract-many-files');
  }
  return { file, id, title: normalizeTitle(title) };
}

function addDuplicates(parsed: Parsed[], key: 'id' | 'title', rule: string, out: Finding[]): void {
  const groups = new Map<string, Parsed[]>();
  for (const p of parsed) {
    if (!p[key]) continue;
    const g = groups.get(p[key]);
    if (g) g.push(p);
    else groups.set(p[key], [p]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    let first = 0;
    for (let i = 1; i < g.length; i++) if (compare(g[i].file, g[first].file) < 0) first = i;
    g.forEach((p, i) => {
      if (i !== first) out.push({ file: p.file, line: 1, severity: 'error', rule });
    });
  }
}

/** Lints backlog item texts. Pure: no filesystem access. */
export function lintBacklog(files: { path: string; text: string }[]): Finding[] {
  const out: Finding[] = [];
  const parsed: Parsed[] = [];
  for (const f of files) {
    const p = lintOne(f.path, f.text, out);
    if (p) parsed.push(p);
  }
  addDuplicates(parsed, 'id', 'duplicate-id', out);
  addDuplicates(parsed, 'title', 'duplicate-title', out);
  return out.sort((a, b) => compare(a.file, b.file) || a.line - b.line || compare(a.rule, b.rule));
}

function message(rule: string): string {
  if (rule.startsWith('vague:')) return `vague wording "${rule.slice(6)}" in Contract`;
  return MESSAGES[rule] ?? rule;
}

function collect(args: string[]): { json: boolean; files: string[] } {
  let json = false;
  const paths: string[] = [];
  for (const a of args) {
    if (a === '--json') json = true;
    else if (a.startsWith('--')) throw new Error(`unknown flag: ${a}`);
    else paths.push(a);
  }
  if (paths.length === 0) throw new Error('no paths given');
  const files: string[] = [];
  for (const p of paths) {
    const st = fs.statSync(p, { throwIfNoEntry: false });
    if (!st) throw new Error(`path not found: ${p}`);
    if (st.isDirectory()) {
      const names = fs
        .readdirSync(p)
        .filter((n) => n.endsWith('.md') && !n.startsWith('_'))
        .sort(compare);
      for (const n of names) {
        const full = path.join(p, n);
        if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) files.push(full);
      }
    } else {
      files.push(p);
    }
  }
  return { json, files };
}

function main(args: string[]): number {
  let input: { path: string; text: string }[];
  let json: boolean;
  try {
    const c = collect(args);
    json = c.json;
    input = c.files.map((f) => ({ path: f, text: fs.readFileSync(f, 'utf8') }));
  } catch (err) {
    process.stderr.write(`lint-backlog: ${(err as Error).message}\n${USAGE}\n`);
    return 2;
  }
  const findings = lintBacklog(input);
  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.length - errors;
  if (json) {
    const clean = findings.map(({ file, line, severity, rule }) => ({ file, line, severity, rule }));
    process.stdout.write(`${JSON.stringify({ findings: clean, errors, warnings })}\n`);
  } else {
    let s = '';
    for (const f of findings) s += `${f.file}:${f.line}: ${f.severity} ${f.rule}: ${message(f.rule)}\n`;
    s += `${errors} errors, ${warnings} warnings\n`;
    process.stdout.write(s);
  }
  return errors > 0 ? 1 : 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

// Compact, deterministic map of a repository for builders on unfamiliar projects.
import * as fs from 'node:fs';
import * as path from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next']);
const GUIDANCE = ['README.md', 'CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md'];
const MAX_ENTRIES = 40;

function skipped(name: string): boolean {
  return SKIP.has(name) || name.startsWith('.home');
}

function readDir(abs: string): fs.Dirent[] {
  try {
    return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => !skipped(e.name));
  } catch {
    return [];
  }
}

function subdirs(abs: string): string[] {
  return readDir(abs).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

function findPackages(root: string, rel: string, depth: number, out: string[]): void {
  const abs = rel === '.' ? root : path.join(root, rel);
  if (fs.existsSync(path.join(abs, 'package.json'))) out.push(rel);
  if (depth >= 3) return;
  for (const d of subdirs(abs)) findPackages(root, rel === '.' ? d : `${rel}/${d}`, depth + 1, out);
}

function packageLine(abs: string, rel: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(abs, 'package.json'), 'utf8'));
    const name = typeof pkg.name === 'string' && pkg.name ? pkg.name : '(unnamed)';
    const keys = pkg.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts) : [];
    return `- ${rel}: ${name} | scripts: ${keys.length ? keys.join(', ') : 'none'}`;
  } catch {
    return `- ${rel}: (invalid package.json)`;
  }
}

function layout(abs: string): string[] {
  const names = readDir(abs).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
  const lines = names.slice(0, MAX_ENTRIES).map((n) => `  ${n}`);
  if (names.length > MAX_ENTRIES) lines.push(`  ... ${names.length - MAX_ENTRIES} more`);
  return lines;
}

function countTests(abs: string): number {
  let n = 0;
  for (const e of readDir(abs)) {
    if (e.isDirectory()) n += countTests(path.join(abs, e.name));
    else if (e.isFile() && /\.(test|spec)\./.test(e.name)) n++;
  }
  return n;
}

export function repoMap(dir: string, opts: { maxChars?: number } = {}): string {
  const maxChars = opts.maxChars ?? 4000;
  const root = path.resolve(dir);
  const pkgs: string[] = [];
  findPackages(root, '.', 0, pkgs);
  pkgs.sort();
  const abs = (rel: string) => (rel === '.' ? root : path.join(root, rel));

  const lines: string[] = [`# Map of ${path.basename(root)}`, '', '## Packages'];
  if (pkgs.length) for (const p of pkgs) lines.push(packageLine(abs(p), p));
  else lines.push('- none');

  lines.push('', '## Layout');
  for (const rel of pkgs.includes('.') ? pkgs : ['.', ...pkgs]) {
    lines.push(`- ${rel}/`, ...layout(abs(rel)));
  }

  lines.push('', '## Tests');
  const testLines: string[] = [];
  for (const rel of pkgs.length ? pkgs : subdirs(root)) {
    const n = countTests(abs(rel));
    if (n > 0) testLines.push(`- ${rel}: ${n}`);
  }
  lines.push(...(testLines.length ? testLines : ['- none']));

  lines.push('', '## Guidance files');
  const guide: string[] = [];
  for (const rel of pkgs.includes('.') ? pkgs : ['.', ...pkgs]) {
    for (const g of GUIDANCE) {
      if (fs.existsSync(path.join(abs(rel), g))) guide.push(rel === '.' ? g : `${rel}/${g}`);
    }
  }
  guide.sort();
  lines.push(...(guide.length ? guide.map((g) => `- ${g}`) : ['- none']));

  const text = lines.join('\n');
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const nl = cut.lastIndexOf('\n');
  return `${nl >= 0 ? `${cut.slice(0, nl)}\n` : ''}... truncated`;
}

function main(): void {
  const arg = process.argv[2];
  let ok = false;
  try {
    ok = !!arg && fs.statSync(arg).isDirectory();
  } catch {
    ok = false;
  }
  if (!arg || !ok) {
    process.stderr.write(`usage: node src/repo-map.ts <dir> (not a directory: ${arg ?? ''})\n`);
    process.exit(1);
  }
  process.stdout.write(`${repoMap(arg)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) main();

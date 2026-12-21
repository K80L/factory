import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from './proc.ts';

/** Untracked files in a checkout (not counting ignored ones). */
export async function untrackedFiles(dir: string): Promise<string[]> {
  const out = await git(['-c', `core.excludesFile=${path.join(import.meta.dirname, 'ignore')}`, 'ls-files', '--others', '--exclude-standard', '-z'], dir);
  return out.split('\0').filter(Boolean);
}

/** Patterns the factory never commits in any project (dependencies, build output). */
export const FACTORY_IGNORE = path.join(import.meta.dirname, 'ignore');

export async function git(args: string[], cwd: string, allowFail = false): Promise<string> {
  const r = await run('git', args, { cwd });
  if (r.code !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  return r.stdout.trim();
}

const IDENTITY = ['-c', 'user.name=factory', '-c', 'user.email=factory@localhost'];

export async function headSha(cwd: string, ref = 'HEAD'): Promise<string> {
  return git(['rev-parse', ref], cwd);
}

export async function createWorktree(root: string, dir: string, branch: string, base = 'main'): Promise<void> {
  await git(['worktree', 'add', '-q', '-b', branch, dir, base], root);
}

/** A throwaway checkout of base with no branch (for planners and examiners). */
export async function createDetachedWorktree(root: string, dir: string, base = 'main'): Promise<void> {
  await git(['worktree', 'add', '-q', '--detach', dir, base], root);
}

export async function removeDetachedWorktree(root: string, dir: string): Promise<void> {
  await git(['worktree', 'remove', '--force', dir], root, true);
  await git(['worktree', 'prune'], root, true);
}

/** Commit exactly one file on main in the root checkout, leaving anything else staged alone. */
export async function commitFileOnMain(root: string, rel: string, message: string): Promise<void> {
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], root);
  if (branch !== 'main') throw new Error(`root checkout is on "${branch}", not main`);
  await git(['add', '--', rel], root);
  await git([...IDENTITY, 'commit', '-q', '--no-verify', '-m', message, '--', rel], root);
}

/** Remove the worktree. Keeps the branch under keepAs (for inspection) or deletes it. */
export async function removeWorktree(root: string, dir: string, branch: string, keepAs?: string): Promise<void> {
  await git(['worktree', 'remove', '--force', dir], root, true);
  if (keepAs) await git(['branch', '-M', branch, keepAs], root, true);
  else await git(['branch', '-D', branch], root, true);
  await git(['worktree', 'prune'], root, true);
}

/** Stage and commit everything. Returns false when there was nothing to commit. */
export async function commitAll(dir: string, message: string, skip: string[] = []): Promise<boolean> {
  let excludes = FACTORY_IGNORE;
  let tmp: string | undefined;
  if (skip.length) {
    // Exact, anchored paths (e.g. files the setup command created) on top of the usual patterns.
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-ignore-'));
    excludes = path.join(tmp, 'ignore');
    const esc = (f: string) => '/' + f.replace(/[\\*?[\]!# ]/g, (c) => `\\${c}`);
    fs.writeFileSync(excludes, fs.readFileSync(FACTORY_IGNORE, 'utf8') + '\n' + skip.map(esc).join('\n') + '\n');
  }
  try {
    await git(['-c', `core.excludesFile=${excludes}`, 'add', '-A'], dir);
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
  const status = await git(['status', '--porcelain'], dir);
  if (!status) return false;
  await git([...IDENTITY, 'commit', '-q', '--no-verify', '-m', message], dir);
  return true;
}

export async function changedFiles(dir: string, base = 'main'): Promise<string[]> {
  const out = await git(['diff', '--name-only', `${base}...HEAD`], dir);
  return out ? out.split('\n') : [];
}

/**
 * The lines each file has on HEAD that the job added or changed since `base`
 * (from `git diff -U0`): line numbers in the new version, 1-based.
 */
export async function changedLines(dir: string, base = 'main'): Promise<Map<string, Set<number>>> {
  // A fixed output format, whatever the user's or the repo's git config says: prefixes,
  // external diff tools, textconv and binary attributes, merged hunks, quoted paths, colors.
  const out = await git(
    [
      '-c', 'core.quotePath=false', 'diff', '-U0', '--inter-hunk-context=0', '--no-color', '--no-renames',
      '--no-ext-diff', '--no-textconv', '--text', '--src-prefix=a/', '--dst-prefix=b/', `${base}...HEAD`,
    ],
    dir,
  );
  return parseChangedLines(out);
}

/** Git's C-style quoting: \" \\ \a \b \t \n \v \f \r and \ooo octal bytes (UTF-8). */
function unquote(q: string): string {
  const bytes: number[] = [];
  const named: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let i = 0; i < q.length; i++) {
    const c = q[i];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(q.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else if (q[i + 1] in named) {
      bytes.push(named[q[i + 1]]);
      i += 1;
    } else bytes.push(92);
  }
  return Buffer.from(bytes).toString('utf8');
}

/** A `+++` header's path: "b/<path>", with a tab after paths that contain spaces, quoted when git must. */
function headerPath(raw: string): string | null {
  let p = raw.replace(/\t$/, '');
  if (p === '/dev/null') return null;
  if (p.startsWith('"') && p.endsWith('"')) p = unquote(p.slice(1, -1));
  return p.startsWith('b/') ? p.slice(2) : p;
}

export function parseChangedLines(diff: string): Map<string, Set<number>> {
  const lines = new Map<string, Set<number>>();
  let file: string | null = null;
  // File headers only count between "diff --git" and a file's first hunk, so an
  // added line that happens to read "++ b/x" can't be taken for a header.
  let inHeader = false;
  // Inside a hunk: the next line number in the new version. Only "+" lines are changed;
  // context lines (if git included any) move the counter without counting.
  let next = 0;
  let inHunk = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) {
      file = null;
      inHeader = true;
      inHunk = false;
      continue;
    }
    if (inHeader && l.startsWith('+++ ')) {
      file = headerPath(l.slice(4));
      if (file && !lines.has(file)) lines.set(file, new Set());
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      inHeader = false;
      inHunk = true;
      next = Number(h[1]);
      continue;
    }
    if (!inHunk || !file) continue;
    if (l.startsWith('+')) lines.get(file)!.add(next++);
    else if (l.startsWith(' ')) next++;
    // "-" lines and "\ No newline at end of file" don't exist in the new version.
  }
  return lines;
}

/** Changed files with their status letter (A added, M modified, D deleted, R renamed...). */
export async function changedFileStatus(dir: string, base = 'main'): Promise<{ status: string; file: string }[]> {
  const out = await git(['diff', '--name-status', '--no-renames', `${base}...HEAD`], dir);
  return out ? out.split('\n').map((l) => { const [status, ...rest] = l.split('\t'); return { status: status[0], file: rest.join('\t') }; }) : [];
}

/** Rebase the worktree's branch onto base. Returns false (and aborts) on conflict. */
export async function rebaseOnto(dir: string, base = 'main'): Promise<boolean> {
  const r = await run('git', [...IDENTITY, 'rebase', '-q', base], { cwd: dir });
  if (r.code === 0) return true;
  await git(['rebase', '--abort'], dir, true);
  return false;
}

/**
 * Fast-forward main to the job branch. Works whether or not main is checked out
 * in the root checkout. Fails without changing anything if a fast-forward is not
 * possible or would overwrite uncommitted changes in the root checkout.
 */
export async function fastForwardMain(root: string, branch: string, main = 'main'): Promise<{ ok: boolean; error?: string }> {
  const current = await git(['rev-parse', '--abbrev-ref', 'HEAD'], root);
  const r =
    current === main
      ? await run('git', ['merge', '-q', '--ff-only', branch], { cwd: root })
      : await run('git', ['fetch', '-q', '.', `${branch}:${main}`], { cwd: root });
  if (r.code === 0) return { ok: true };
  return { ok: false, error: (r.stderr || r.stdout).trim() };
}

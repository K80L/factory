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

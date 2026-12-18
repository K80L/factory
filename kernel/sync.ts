// Keeping machines in step through GitHub (or any "origin" remote).
//
// Run the factory on one machine at a time. Before each round it pulls (fast-
// forward only) the factory repo, the private repo (hidden checks, projects)
// and every project with "push": true; after a merge or new hidden checks it
// pushes. If a local branch and origin have both moved, it does nothing
// clever: it reports "diverged" and the loop pauses, so a person can sort it
// out (usually: two machines ran the factory at once).
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.ts';
import { run } from './proc.ts';

export type SyncState = 'none' | 'same' | 'pulled' | 'pushed' | 'diverged' | 'error';
export interface SyncResult {
  state: SyncState;
  detail: string;
}

const IDENTITY = ['-c', 'user.name=factory', '-c', 'user.email=factory@localhost'];

async function hasOrigin(dir: string): Promise<boolean> {
  return (await git(['remote', 'get-url', 'origin'], dir, true)) !== '';
}

/** Brings `branch` in line with origin: fetch, then fast-forward or push. Never merges or forces. */
export async function syncBranch(dir: string, branch: string, opts: { push?: boolean; rebase?: boolean } = {}): Promise<SyncResult> {
  if (!fs.existsSync(path.join(dir, '.git')) || !(await hasOrigin(dir))) return { state: 'none', detail: 'no origin remote' };
  const f = await run('git', ['fetch', '-q', 'origin', branch], { cwd: dir, timeoutMs: 60_000 });
  const remoteExists = f.code === 0;
  if (!remoteExists && !/couldn't find remote ref|not found/i.test(f.stderr)) {
    return { state: 'error', detail: `fetch failed: ${f.stderr.trim().slice(0, 300)}` };
  }
  const local = await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], dir, true);
  if (!local) return { state: 'error', detail: `no local branch ${branch}` };
  const remote = remoteExists ? await git(['rev-parse', 'FETCH_HEAD'], dir) : '';
  if (remote === local) return { state: 'same', detail: 'up to date' };

  const isAncestor = async (a: string, b: string) => (await run('git', ['merge-base', '--is-ancestor', a, b], { cwd: dir })).code === 0;
  if (remote && (await isAncestor(local, remote))) {
    // Behind: fast-forward. In a checkout that has the branch out, merge so the files follow.
    const current = await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir, true);
    const r = current === branch
      ? await run('git', ['merge', '-q', '--ff-only', remote], { cwd: dir })
      : await run('git', ['update-ref', `refs/heads/${branch}`, remote, local], { cwd: dir });
    return r.code === 0
      ? { state: 'pulled', detail: `fast-forwarded ${branch} to ${remote.slice(0, 8)}` }
      : { state: 'error', detail: `could not fast-forward ${branch} (uncommitted changes in the way?): ${(r.stderr || r.stdout).trim().slice(0, 300)}` };
  }
  if (!remote || (await isAncestor(remote, local))) {
    if (!opts.push) return { state: 'same', detail: 'ahead of origin; pushing is off' };
    const p = await run('git', ['push', '-q', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], { cwd: dir, timeoutMs: 120_000 });
    return p.code === 0
      ? { state: 'pushed', detail: `pushed ${branch} (${local.slice(0, 8)})` }
      : { state: 'error', detail: `push failed: ${p.stderr.trim().slice(0, 300)}` };
  }
  if (opts.rebase && (await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir, true)) === branch) {
    // Machines write separate files here (their own projects and claims), so replaying
    // ours on top of theirs is safe; a real conflict still stops.
    const rb = await run('git', [...IDENTITY, 'rebase', '-q', remote], { cwd: dir });
    if (rb.code !== 0) {
      await run('git', ['rebase', '--abort'], { cwd: dir });
      return { state: 'diverged', detail: `${branch} and origin/${branch} conflict: ${(rb.stderr || rb.stdout).trim().slice(0, 300)}` };
    }
    if (!opts.push) return { state: 'pulled', detail: `rebased ${branch} onto origin` };
    const p = await run('git', ['push', '-q', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], { cwd: dir, timeoutMs: 120_000 });
    return p.code === 0
      ? { state: 'pushed', detail: `rebased onto origin and pushed ${branch}` }
      : { state: 'error', detail: `push failed: ${p.stderr.trim().slice(0, 300)}` };
  }
  return { state: 'diverged', detail: `${branch} and origin/${branch} have both moved (another machine ran the factory?). Reconcile them by hand, then restart.` };
}

/** Commits everything in the private repo (hidden checks, project files). Returns true if it committed. */
export async function commitPrivate(dir: string, message: string): Promise<boolean> {
  if (!fs.existsSync(path.join(dir, '.git'))) return false;
  await git(['add', '-A'], dir);
  if (!(await git(['status', '--porcelain'], dir))) return false;
  await git([...IDENTITY, 'commit', '-q', '--no-verify', '-m', message], dir);
  return true;
}

/** The private repo's current branch (it may not be called main). */
export async function currentBranch(dir: string): Promise<string | null> {
  if (!fs.existsSync(path.join(dir, '.git'))) return null;
  const b = await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir, true);
  return b && b !== 'HEAD' ? b : null;
}

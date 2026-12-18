// `npm run factory <url>`: work only on that repository.
//
// The URL is matched against the factory's own origin, then against each
// registered project (its project.json "url", or the origin of its checkout).
// A registered project without a checkout on this machine is cloned into
// config.reposDir. A repository the factory doesn't know yet is cloned there
// and registered with `project add` (one survey session), then worked on.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { git } from './git.ts';
import { add } from './project-cli.ts';
import { NAME_RE, projectDir, readProjectFile, resolveRoot, writeProjectFile, type ProjectFile } from './project.ts';

/** What a run works on: the factory itself, or one registered project. */
export type Target = { self: true } | { self: false; name: string };

/**
 * The repository a git URL points at, comparable across spellings:
 * https://host/o/r(.git), ssh://user@host[:port]/o/r, user@host:o/r, or a
 * local path / file:// URL. Undefined if it isn't one of those.
 */
export function repoKey(url: string): string | undefined {
  const u = url.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  let m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(u);
  if (!m) m = /^[^@/\s-][^@/\s]*@([^:/\s]+):\/?(.+)$/.exec(u);
  if (m) return `${m[1].toLowerCase()}/${m[2].toLowerCase()}`;
  const local = u.startsWith('file://') ? u.slice('file://'.length) : u;
  if (!path.isAbsolute(local)) return undefined;
  const real = fs.existsSync(local) ? fs.realpathSync(local) : fs.existsSync(`${local}.git`) ? fs.realpathSync(`${local}.git`) : local;
  return `file:${real.replace(/\.git$/, '')}`;
}

/** An http(s) URL with a user, password or token in it (https://token@host/..., https://u:p@host/...). */
export function hasCredentials(url: string): boolean {
  return /^https?:\/\/[^/]*@/i.test(url.trim());
}

async function originKey(root: string): Promise<string | undefined> {
  if (!fs.existsSync(path.join(root, '.git'))) return undefined;
  const o = await git(['remote', 'get-url', 'origin'], root, true);
  return o ? repoKey(o) : undefined;
}

function clone(url: string, dest: string, branch: string | undefined, log: (s: string) => void): void {
  log(`cloning ${url} into ${path.relative(config.root, dest)}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = spawnSync('git', ['clone', '-q', ...(branch ? ['-b', branch] : []), '--', url, dest], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, // fail instead of waiting for a password
  });
  if (r.status !== 0) throw new Error(`git clone ${url} failed`);
}

export async function resolveTarget(url: string, log: (s: string) => void): Promise<Target> {
  if (hasCredentials(url)) throw new Error('the URL has a password or token in it; use an SSH URL or a git credential helper instead');
  const key = repoKey(url);
  if (!key) throw new Error(`not a git repository URL: ${url}`);
  if (key === (await originKey(config.root))) return { self: true };

  // Registered projects, including ones whose checkout isn't on this machine.
  const unknown: string[] = [];
  const names = fs.existsSync(config.projectsDir) ? fs.readdirSync(config.projectsDir).filter((n) => NAME_RE.test(n)).sort() : [];
  for (const name of names) {
    let f: ProjectFile;
    let root: string;
    try {
      f = readProjectFile(name);
      root = resolveRoot(name, f.root);
      if (f.name !== name) continue;
    } catch {
      continue; // a broken project.json; the loop reports it
    }
    const checkout = fs.existsSync(path.join(root, '.git'));
    const origin = await originKey(root);
    if ((f.url && repoKey(f.url) === key) || origin === key) {
      if (!f.url) writeProjectFile({ ...f, url }); // so other machines can find and clone it
      if (!checkout) clone(f.url ?? url, path.join(config.reposDir, name), f.main, log);
      return { self: false, name };
    }
    if (!f.url && !checkout) unknown.push(name);
  }
  // A project registered before URLs were recorded can't be matched without its checkout.
  if (unknown.length) {
    throw new Error(`can't tell whether ${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} this repository: no checkout here and no "url" in project.json. Add "url" to ${unknown.length > 1 ? 'their' : 'its'} project.json, or run once on a machine that has the checkout.`);
  }

  // A new repository: clone it (unless an earlier try already did) and register it.
  const name = path.basename(key).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!NAME_RE.test(name) || name === 'factory') throw new Error(`can't name a project after ${url}; add it with npm run project -- add <path> --name N`);
  if (fs.existsSync(path.join(projectDir(name), 'project.json'))) {
    throw new Error(`another repository is already registered as ${name}; clone this one and add it with npm run project -- add <path> --name N`);
  }
  const dest = path.join(config.reposDir, name);
  if (!fs.existsSync(dest)) clone(url, dest, undefined, log);
  else if ((await originKey(dest)) !== key) throw new Error(`${dest} exists and is not a clone of ${url}`);
  log(`registering ${name} (one survey session); if it fails, the clone stays in ${path.relative(config.root, dest)} for the next try`);
  await add([dest], {}); // exits the process on failure, with the reason
  return { self: false, name };
}

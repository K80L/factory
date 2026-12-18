// Projects: the repositories the factory works on. The factory's own repo is
// always a project ("factory", self). Others are registered with
// `npm run project -- add <path>` and live in config.projectsDir:
//
//   <projectsDir>/<name>/project.json   settings (human-owned; edit to change)
//   <projectsDir>/<name>/charter.md     what the project is and where it should go
//   <projectsDir>/<name>/backlog/       work items (NNN-name.md), like backlog/
//   <projectsDir>/<name>/holdout/       hidden checks; builders can't read them
//
// None of that is inside the project's repo, so the factory adds nothing to it
// except the commits it merges into the main branch.
//
// One database (config.dbPath) records every project. Jobs of other projects
// use item ids of the form "<name>:<id>" (see itemKey), so they never collide
// with the factory's own items.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.ts';
import type { BacklogItem } from './backlog.ts';

export interface Project {
  name: string;
  self: boolean; // the factory's own repo
  root: string; // the git checkout whose main branch receives merges
  main: string; // branch name
  backlogDir: string;
  holdoutDir: string;
  charterFile: string;
  workDir: string; // worktrees for this project's sessions
  cacheDir: string | null; // package caches, writable from the jail
  protectedPaths: string[];
  writablePaths: string[] | null; // null: any path that isn't protected
  appendOnlyPaths: string[]; // new files may be added here; existing ones never change (e.g. applied migrations)
  setup: string | null; // shell command that installs dependencies in a fresh checkout
  test: string | null; // shell command that runs the project's tests (self: node --test discovery)
  network: boolean; // package registries reachable from builds and builder sessions
  allowHosts: string[]; // registries plus this project's extra hosts (HTTPS only)
  about: string;
  stack: string;
  paused: boolean;
  push: boolean;
  windDown: boolean;
}

/** What project.json holds. Everything else is derived. */
export interface ProjectFile {
  name: string;
  root: string;
  /** The origin URL, so `npm run factory <url>` finds the project and can clone it on any machine. */
  url?: string;
  main: string;
  setup: string | null;
  test: string | null;
  network: boolean;
  /** Extra HTTPS hosts beyond the package registries (for example a tool's binary downloads). Human-set. */
  extra_hosts?: string[];
  protected: string[];
  /** Directories where new files may be added but existing ones never change. */
  append_only?: string[];
  about: string;
  stack: string;
  paused?: boolean;
  /** Push the main branch to origin after each merge (pull before each round). */
  push?: boolean;
  /** Finish the items already in the backlog, propose no new ones, then pause. */
  wind_down?: boolean;
  added_at?: string;
}

/** Package registries builds may download from (HTTPS only), and nothing else. */
export const REGISTRY_HOSTS = [
  'registry.npmjs.org', 'registry.yarnpkg.com',
  'pypi.org', 'files.pythonhosted.org',
  'crates.io', 'index.crates.io', 'static.crates.io',
  'proxy.golang.org', 'sum.golang.org',
];

/** Paths in any project the factory never changes. */
export const DEFAULT_PROTECTED = ['.git/', '.github/', '.claude/', 'CLAUDE.md', 'AGENTS.md', '.env', '.envrc'];

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function selfProject(): Project {
  return {
    name: 'factory',
    self: true,
    root: config.root,
    main: 'main',
    backlogDir: config.backlogDir,
    holdoutDir: config.holdoutDir,
    charterFile: config.charterFile,
    workDir: config.workDir,
    cacheDir: null,
    protectedPaths: config.protectedPaths,
    writablePaths: config.writablePaths,
    appendOnlyPaths: [],
    setup: null,
    test: null,
    network: false,
    allowHosts: [],
    about: 'The software factory itself: an orchestrator (kernel/, human-owned) and everything it builds (src/, test/, docs/).',
    stack: 'Node 24, TypeScript by type stripping, no dependencies',
    paused: false,
    push: true,
    windDown: false,
  };
}

export function projectDir(name: string): string {
  return path.join(config.projectsDir, name);
}

/**
 * Where a project's checkout is on this machine: ~/.factory/roots.json wins,
 * then project.json's root ("~/..." means the home directory). If neither is
 * a checkout here, the factory's own clone in config.reposDir, when it has one.
 */
export function resolveRoot(name: string, root: string): string {
  try {
    const o = JSON.parse(fs.readFileSync(config.rootsFile, 'utf8'));
    if (typeof o?.[name] === 'string') root = o[name];
  } catch {}
  const resolved = root === '~' || root.startsWith('~/') ? path.join(os.homedir(), root.slice(1)) : root;
  const clone = path.join(config.reposDir, name);
  return !fs.existsSync(path.join(resolved, '.git')) && fs.existsSync(path.join(clone, '.git')) ? clone : resolved;
}

/** The form of a path to store in project.json: under the home directory, "~/...". */
export function portableRoot(root: string): string {
  const home = os.homedir();
  return root.startsWith(home + path.sep) ? `~${root.slice(home.length)}` : root;
}

export function fromFile(f: ProjectFile): Project {
  const dir = projectDir(f.name);
  return {
    name: f.name,
    self: false,
    root: resolveRoot(f.name, f.root),
    main: f.main || 'main',
    backlogDir: path.join(dir, 'backlog'),
    holdoutDir: path.join(dir, 'holdout'),
    charterFile: path.join(dir, 'charter.md'),
    workDir: path.join(path.dirname(config.workDir), f.name),
    cacheDir: path.join(config.cacheDir, f.name),
    protectedPaths: [...new Set([...DEFAULT_PROTECTED, ...(f.protected ?? [])])],
    writablePaths: null,
    appendOnlyPaths: (f.append_only ?? []).map((x) => (x.endsWith('/') ? x : `${x}/`)),
    setup: f.setup || null,
    test: f.test || null,
    network: f.network !== false,
    allowHosts: f.network !== false ? [...new Set([...REGISTRY_HOSTS, ...(f.extra_hosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean)])] : [],
    about: f.about ?? '',
    stack: f.stack ?? '',
    paused: f.paused === true,
    push: f.push === true,
    windDown: f.wind_down === true,
  };
}

export function readProjectFile(name: string): ProjectFile {
  return JSON.parse(fs.readFileSync(path.join(projectDir(name), 'project.json'), 'utf8'));
}

export function writeProjectFile(f: ProjectFile): void {
  const dir = projectDir(f.name);
  fs.mkdirSync(path.join(dir, 'backlog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'holdout'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(f, null, 2) + '\n');
}

/** Registered projects (not the factory itself), skipping broken entries. */
export function registeredProjects(onError?: (name: string, e: Error) => void): Project[] {
  if (!fs.existsSync(config.projectsDir)) return [];
  const out: Project[] = [];
  for (const name of fs.readdirSync(config.projectsDir).sort()) {
    if (!NAME_RE.test(name) || !fs.existsSync(path.join(projectDir(name), 'project.json'))) continue;
    try {
      const p = fromFile(readProjectFile(name));
      if (p.name !== name) throw new Error(`project.json says name "${p.name}"`);
      if (!fs.existsSync(path.join(p.root, '.git'))) throw new Error(`${p.root} is not a git checkout`);
      out.push(p);
    } catch (e) {
      onError?.(name, e as Error);
    }
  }
  return out;
}

/** The factory first, then registered projects. */
export function allProjects(onError?: (name: string, e: Error) => void): Project[] {
  return [selfProject(), ...registeredProjects(onError)];
}

/** The id under which an item's jobs and events are recorded. */
export function itemKey(p: Project, item: Pick<BacklogItem, 'id'> | string): string {
  const id = typeof item === 'string' ? item : item.id;
  return p.self ? id : `${p.name}:${id}`;
}

/** Splits a recorded item id into project name and item id. */
export function splitKey(key: string): { project: string; id: string } {
  const i = key.indexOf(':');
  return i < 0 ? { project: 'factory', id: key } : { project: key.slice(0, i), id: key.slice(i + 1) };
}

/** State keys are per project: the factory's keep their old names. */
export function stateKey(p: Project, key: string): string {
  return p.self ? key : `project:${p.name}:${key}`;
}

/** Branch name prefix: other projects' branches are kept under factory/. */
export function branchPrefix(p: Project): string {
  return p.self ? '' : 'factory/';
}

/** Environment for package managers so their caches land in the jail's cache dir. */
export function cacheEnv(cache: string): Record<string, string> {
  return {
    npm_config_cache: path.join(cache, 'npm'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    YARN_CACHE_FOLDER: path.join(cache, 'yarn'),
    XDG_DATA_HOME: path.join(cache, 'xdg-data'), // pnpm's store
    PIP_CACHE_DIR: path.join(cache, 'pip'),
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    CARGO_HOME: path.join(cache, 'cargo'),
    GOPATH: path.join(cache, 'gopath'),
    GOMODCACHE: path.join(cache, 'gomod'),
    GOCACHE: path.join(cache, 'gobuild'),
    XDG_CACHE_HOME: path.join(cache, 'xdg'),
  };
}

/** A short description of the project for prompts (and the engine). */
export function projectBrief(p: Project): Record<string, unknown> {
  return {
    name: p.name,
    about: p.about,
    stack: p.stack,
    setup: p.setup,
    test: p.test,
    protected: p.protectedPaths,
    appendOnly: p.appendOnlyPaths,
    writable: p.writablePaths,
    network: p.network,
    registries: p.allowHosts,
  };
}

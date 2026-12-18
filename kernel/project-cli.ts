// Register and manage the projects the factory works on (see project.ts).
//
//   npm run project -- add <path> [--name N] [--goal "what you want"] [--branch B]
//                                 [--setup CMD] [--test CMD] [--extra-hosts h1,h2] [--no-network] [--no-push] [--no-survey]
//   npm run project -- list
//   npm run project -- pause <name>     stop starting work on it (current job finishes)
//   npm run project -- pause <name> --after-current
//                                       finish the items in its backlog, propose no more, then pause
//   npm run project -- resume <name>
//   npm run project -- remove <name>    unregister (the repo itself is untouched)
//
// `add` runs one read-only survey session (on your subscription, with the same
// billing guard as every factory session) that works out what the project is
// and how to install and test it, and writes its charter. Then it checks the
// setup and test commands in the jail. The running factory picks the project
// up on its next round; no restart needed.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { FactoryDb } from './db.ts';
import { authGuard, runAgent } from './agent.ts';
import { itemStatus, loadBacklog } from './backlog.ts';
import { runProjectCommand } from './gates.ts';
import { createDetachedWorktree, git, removeDetachedWorktree } from './git.ts';
import { surveyPrompt, SURVEY_SCHEMA } from './prompts.ts';
import {
  DEFAULT_PROTECTED, fromFile, itemKey, NAME_RE, portableRoot, projectDir, readProjectFile, registeredProjects, writeProjectFile,
  type ProjectFile,
} from './project.ts';

function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

function parse(argv: string[]): { pos: string[]; opts: Record<string, string | true> } {
  const pos: string[] = [];
  const opts: Record<string, string | true> = {};
  const valued = new Set(['name', 'goal', 'branch', 'setup', 'test', 'extra-hosts']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const k = a.slice(2);
    if (valued.has(k)) {
      if (i + 1 >= argv.length) fail(`--${k} needs a value`);
      opts[k] = argv[++i];
    } else if (['no-network', 'no-survey', 'no-push', 'after-current'].includes(k)) opts[k] = true;
    else fail(`unknown option ${a}`);
  }
  return { pos, opts };
}

async function mainBranch(root: string, wanted?: string): Promise<string> {
  const has = async (b: string) => (await git(['rev-parse', '--verify', '-q', `refs/heads/${b}`], root, true)) !== '';
  if (wanted) {
    if (!(await has(wanted))) fail(`${root} has no branch "${wanted}"`);
    return wanted;
  }
  for (const b of ['main', 'master']) if (await has(b)) return b;
  fail(`${root} has neither a main nor a master branch; pass --branch <name>`);
}

interface Survey {
  about: string;
  stack: string;
  setup: string;
  test: string;
  protected: string[];
  append_only?: string[];
  charter: string;
}

async function survey(db: FactoryDb, f: ProjectFile, goal: string | undefined): Promise<Survey> {
  const p = fromFile(f);
  const auth = await authGuard();
  if (!auth.ok) fail(`billing guard: ${auth.reason}`);
  const dir = path.join(p.workDir, `survey-${Date.now()}`);
  fs.mkdirSync(p.workDir, { recursive: true });
  await createDetachedWorktree(p.root, dir, p.main);
  try {
    console.log(`surveying ${f.name} (one read-only session; this takes a few minutes)…`);
    const r = await runAgent({
      db,
      cwd: dir,
      prompt: surveyPrompt(f.name, goal),
      name: `factory survey (${f.name})`,
      emit: (kind, data) => {
        db.event(kind, { role: 'survey', project: f.name, ...(data as object) });
        if (kind === 'tool') process.stdout.write('.');
      },
      timeoutMs: config.plannerTimeoutMs,
      tools: 'Read,Grep,Glob,Bash',
      jsonSchema: SURVEY_SCHEMA,
      role: { project: { ...p, network: false } },
    });
    process.stdout.write('\n');
    db.event('agent_result', { role: 'survey', project: f.name, outcome: r.outcome, reason: r.reason, cost_usd: r.costUsd, api_key: r.apiKey, turns: r.turns, model: r.model });
    if (r.outcome === 'billing') {
      fs.mkdirSync(config.stateDir, { recursive: true });
      fs.writeFileSync(config.stopFile, `${new Date().toISOString()} billing guard: ${r.reason}\n`);
      db.event('hard_stop', { reason: `billing guard: ${r.reason}` });
      fail(`STOPPED: billing guard: ${r.reason}`);
    }
    if (r.outcome === 'usage_limit') fail(`${r.pauseReason ?? 'usage limit reached'}; try again after ${r.resetsAt ? new Date(r.resetsAt).toLocaleString() : 'the reset'}`);
    if (r.outcome !== 'done') fail(`survey session ${r.outcome}: ${r.reason ?? ''}`);
    const s = r.structured as Survey | undefined;
    if (!s || typeof s.charter !== 'string' || s.charter.trim().length < 100) fail('survey returned no usable charter');
    return s;
  } finally {
    await removeDetachedWorktree(p.root, dir);
  }
}

/** Runs setup then tests on a clean checkout of main, in the jail. */
async function verify(f: ProjectFile): Promise<{ setup: 'ok' | 'failed' | 'none'; test: 'ok' | 'failed' | 'none'; detail: string }> {
  const p = fromFile(f);
  const dir = path.join(p.workDir, `verify-${Date.now()}`);
  fs.mkdirSync(p.workDir, { recursive: true });
  await createDetachedWorktree(p.root, dir, p.main);
  try {
    let setup: 'ok' | 'failed' | 'none' = 'none';
    if (p.setup) {
      console.log(`checking setup: ${p.setup}`);
      const r = await runProjectCommand(p, dir, p.setup, config.setupTimeoutMs);
      setup = r.ok ? 'ok' : 'failed';
      if (!r.ok) return { setup, test: 'none', detail: r.out.slice(-2000) };
    }
    let test: 'ok' | 'failed' | 'none' = 'none';
    if (p.test) {
      console.log(`checking tests: ${p.test}`);
      const r = await runProjectCommand(p, dir, p.test, config.gateTimeoutMs);
      test = r.ok ? 'ok' : 'failed';
      if (!r.ok) return { setup, test, detail: r.out.slice(-2000) };
    }
    return { setup, test, detail: '' };
  } finally {
    await removeDetachedWorktree(p.root, dir);
  }
}

export async function add(pos: string[], opts: Record<string, string | true>): Promise<void> {
  if (!pos[0]) fail('usage: project add <path> [--name N] [--goal "..."] [--branch B] [--setup CMD] [--test CMD] [--no-network] [--no-survey]');
  const root = fs.realpathSync(path.resolve(pos[0]));
  if ((await git(['rev-parse', '--show-toplevel'], root, true)) !== root) fail(`${root} is not the top of a git repository`);
  if (root === fs.realpathSync(config.root)) fail('that is the factory itself; it is always a project');
  const name = String(opts.name ?? path.basename(root)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!NAME_RE.test(name)) fail(`bad project name "${name}"; use --name with lowercase letters, digits and dashes`);
  if (name === 'factory') fail('"factory" is reserved; pass --name');
  if (fs.existsSync(path.join(projectDir(name), 'project.json'))) fail(`a project named ${name} is already registered (${readProjectFile(name).root})`);
  const clash = registeredProjects().find((p) => fs.existsSync(p.root) && fs.realpathSync(p.root) === root);
  if (clash) fail(`${root} is already registered as ${clash.name}`);
  const main = await mainBranch(root, opts.branch as string | undefined);

  const db = new FactoryDb(config.dbPath);
  try {
    const pausedUntil = Number(db.getState('paused_until') ?? 0);
    if (pausedUntil > Date.now() && !opts['no-survey']) {
      fail(`the factory is paused until ${new Date(pausedUntil).toLocaleString()} (${db.getState('paused_reason')}), so no session can start. Try again then, or pass --no-survey with --setup and --test.`);
    }
    const origin = await git(['remote', 'get-url', 'origin'], root, true);
    const hasOrigin = origin !== '';
    const f: ProjectFile = {
      name,
      root: portableRoot(root),
      // Never record a URL with a password or token in it: project.json is synced to every machine.
      ...(hasOrigin && !/^https?:\/\/[^/]*@/i.test(origin) ? { url: origin } : {}),
      push: hasOrigin && !opts['no-push'],
      main,
      setup: (opts.setup as string) || null,
      test: (opts.test as string) || null,
      network: !opts['no-network'],
      extra_hosts: opts['extra-hosts'] ? String(opts['extra-hosts']).split(',').map((h) => h.trim()).filter(Boolean) : [],
      protected: [],
      about: '',
      stack: '',
      added_at: new Date().toISOString(),
    };
    let charter = `# ${name}\n\nMake this project a complete, dependable, pleasant product for its users.\n`;
    if (!opts['no-survey']) {
      const s = await survey(db, f, opts.goal as string | undefined);
      f.about = s.about.trim();
      f.stack = s.stack.trim();
      if (!opts.setup) f.setup = s.setup.trim() || null;
      if (!opts.test) f.test = s.test.trim() || null;
      const clean = (xs: string[] | undefined) => (xs ?? []).map((x) => x.trim().replace(/^\.?\//, '')).filter(Boolean);
      f.append_only = clean(s.append_only).map((x) => (x.endsWith('/') ? x : `${x}/`));
      // Lockfiles and manifests must stay editable, or no dependency can be added.
      f.protected = clean(s.protected).filter((x) => !DEFAULT_PROTECTED.includes(x) && !f.append_only!.includes(x) && !/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|package\.json|Cargo\.(toml|lock)|go\.(mod|sum)|poetry\.lock|uv\.lock|requirements[^/]*\.txt|pyproject\.toml)$/.test(x));
      charter = s.charter.trim() + '\n';
    }
    if (opts.goal) charter += `\n## The owner's request\n\n${opts.goal}\n`;

    const v = await verify(f);
    let warning = '';
    if (v.setup === 'failed') warning = `setup failed on a clean checkout of ${main}; jobs will fail the setup gate until it works.`;
    else if (v.test === 'failed') {
      warning = `tests fail on a clean checkout of ${main}, so every job would fail the tests gate. The test command is turned off (hidden checks still apply); fix the tests and set "test" in project.json to turn it back on.`;
      f.test = null;
    }
    writeProjectFile(f);
    fs.writeFileSync(path.join(projectDir(name), 'charter.md'), charter);
    db.event('project_added', { project: name, root, main, setup: f.setup, test: f.test, verify: { setup: v.setup, test: v.test } });

    const dir = projectDir(name);
    console.log(`
added project ${name}
  repo      ${root} (merges go to ${main})
  about     ${f.about || '(none)'}
  stack     ${f.stack || '(unknown)'}
  setup     ${f.setup ?? '(none)'}${v.setup !== 'none' ? `  [${v.setup}]` : ''}
  tests     ${f.test ?? '(none)'}${v.test === 'ok' ? '  [ok]' : ''}
  push      ${f.push ? `yes: ${main} is pushed to origin after each merge` : 'no'}
  network   ${f.network ? `package registries only${f.extra_hosts?.length ? `, plus ${f.extra_hosts.join(', ')}` : ''}` : 'none'}
  protected ${[...DEFAULT_PROTECTED, ...f.protected].join(', ')}${f.append_only?.length ? `\n  add-only  ${f.append_only.join(', ')} (new files only)` : ''}
  charter   ${path.join(dir, 'charter.md')}
  settings  ${path.join(dir, 'project.json')}`);
    if (warning) console.log(`\nwarning: ${warning}\n${v.detail ? v.detail.split('\n').slice(-15).join('\n') : ''}`);
    console.log(`
The running factory will start on it at its next round: it proposes items from
the charter, writes hidden checks, builds, and fast-forwards ${main}.
Read and edit the charter to steer it. Pause with: npm run project -- pause ${name}`);
  } finally {
    db.close();
  }
}

function list(): void {
  const projects = registeredProjects((name, e) => console.log(`${name}  (broken: ${e.message})`));
  if (!projects.length) {
    console.log('no projects yet besides the factory itself. Add one: npm run project -- add <path>');
    return;
  }
  const db = fs.existsSync(config.dbPath) ? new FactoryDb(config.dbPath, { readOnly: true }) : undefined;
  for (const p of projects) {
    const counts: Record<string, number> = {};
    for (const i of loadBacklog(p.backlogDir, p.holdoutDir)) {
      const st = db ? itemStatus(db, i, config.maxAttempts, itemKey(p, i)) : 'pending';
      counts[st] = (counts[st] ?? 0) + 1;
    }
    const summary = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'no items yet';
    console.log(`${p.name}${p.paused ? '  [paused]' : p.windDown ? '  [winding down]' : ''}\n  ${p.root} → ${p.main}\n  ${summary}\n  ${p.about.split('\n')[0].slice(0, 120)}`);
  }
  db?.close();
}

function setPaused(name: string | undefined, paused: boolean, afterCurrent = false): void {
  if (!name) fail(`usage: project ${paused ? 'pause <name> [--after-current]' : 'resume <name>'}`);
  if (!fs.existsSync(path.join(projectDir(name), 'project.json'))) fail(`no project named ${name}`);
  const f = readProjectFile(name);
  delete f.wind_down;
  if (paused && afterCurrent) {
    f.wind_down = true;
    writeProjectFile(f);
    console.log(`${name} is winding down: no new items are proposed; the factory finishes the ones in its backlog (merged, or out of attempts), then pauses it`);
    return;
  }
  f.paused = paused;
  writeProjectFile(f);
  console.log(`${name} ${paused ? 'paused: no new work starts on it (a job already running finishes)' : 'resumed'}`);
}

function remove(name: string | undefined): void {
  if (!name) fail('usage: project remove <name>');
  const dir = projectDir(name);
  if (!fs.existsSync(path.join(dir, 'project.json'))) fail(`no project named ${name}`);
  const dest = path.join(config.projectsDir, `.removed-${name}-${Date.now()}`);
  fs.renameSync(dir, dest);
  console.log(`${name} unregistered. Its repository is untouched; its backlog, charter and hidden checks were moved to ${dest}`);
}

if (import.meta.main) {
  const { pos, opts } = parse(process.argv.slice(2));
  const cmd = pos.shift();
  switch (cmd) {
    case 'add':
      await add(pos, opts);
      break;
    case 'list':
    case undefined:
      list();
      break;
    case 'pause':
      setPaused(pos[0], true, !!opts['after-current']);
      break;
    case 'resume':
      setPaused(pos[0], false);
      break;
    case 'remove':
      remove(pos[0]);
      break;
    default:
      fail(`unknown command "${cmd}". Commands: add, list, pause, resume, remove`);
  }
}

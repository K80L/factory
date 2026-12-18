// Checks that this machine can run the factory: `npm run doctor`.
// Exits 1 if anything that would stop the factory is missing.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { authGuard } from './agent.ts';
import { git } from './git.ts';
import { run } from './proc.ts';
import { readProjectFile, registeredProjects, resolveRoot } from './project.ts';
import { conflicts, describeRole, machineRole } from './machine.ts';

type Level = 'ok' | 'warn' | 'fail';
const results: { level: Level; what: string; fix?: string }[] = [];
const add = (level: Level, what: string, fix?: string) => results.push({ level, what, fix });

const major = Number(process.versions.node.split('.')[0]);
if (major >= 24) add('ok', `Node ${process.versions.node}`);
else add('fail', `Node ${process.versions.node} (needs 24+)`, 'install Node 24 or newer');

if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) add('ok', 'macOS sandbox (sandbox-exec) available');
else add('fail', `platform ${process.platform}: the jail needs macOS sandbox-exec`, 'run the factory on a Mac (a Linux backend is not built yet)');

const auth = await authGuard();
if (auth.ok) add('ok', config.apiKeyHelper ? `sessions bill an API key (${auth.plan})` : `Claude Code logged in with a claude.ai subscription (${auth.plan})`);
else add('fail', `billing guard: ${auth.reason}`, config.apiKeyHelper ? 'fix FACTORY_API_KEY_HELPER (an absolute path to your apiKeyHelper command) or FACTORY_MAX_USD_PER_DAY (a number above 0)' : 'run `claude`, then /login with your claude.ai account (not an API key), or opt in to an API key with FACTORY_API_KEY_HELPER');

const name = await git(['config', 'user.name'], config.root, true);
const email = await git(['config', 'user.email'], config.root, true);
if (name && email) add('ok', `git identity ${name} <${email}>`);
else add('warn', 'no git user.name / user.email', 'git config --global user.name "..." and user.email "..."');

if ((await git(['rev-parse', '--verify', '-q', 'main'], config.root, true)) !== '') add('ok', 'factory repo has a main branch');
else add('fail', 'factory repo has no main branch');
const origin = await git(['remote', 'get-url', 'origin'], config.root, true);
add(origin ? 'ok' : 'warn', origin ? `origin: ${origin}` : 'no origin remote (nothing will sync)');

if (fs.existsSync(path.join(config.privateDir, '.git'))) {
  const n = fs.existsSync(config.holdoutDir) ? fs.readdirSync(config.holdoutDir).filter((f) => f.endsWith('.test.ts')).length : 0;
  add('ok', `private repo at ${path.relative(config.root, config.privateDir) || config.privateDir} (${n} hidden-check files)`);
} else if (fs.existsSync(config.holdoutDir) && fs.readdirSync(config.holdoutDir).length) {
  add('warn', `hidden checks in ${config.holdoutDir} are only on this machine`, 'see README: "Several machines"');
} else {
  add('fail', 'no hidden checks: every item will be blocked', 'clone your private repo into private/ (see README: "Several machines")');
}

for (const p of registeredProjects((n, e) => {
  let raw = '';
  try {
    raw = readProjectFile(n).root;
  } catch {}
  add('warn', `project ${n}: ${e.message}`, raw ? `clone it to ${resolveRoot(n, raw)}, or map it in ${config.rootsFile}: {"${n}": "/path/to/checkout"}` : undefined);
})) {
  add('ok', `project ${p.name} at ${p.root}${p.push ? ' (pushes to origin)' : ''}`);
}

try {
  const role = machineRole();
  add(role.configured ? 'ok' : 'warn', `machine role ${describeRole(role)}`, role.configured ? undefined : `to run only some projects here, write ${config.machineFile}: {"name": "${role.name}", "self": true, "projects": ["..."]}`);
  const names = registeredProjects(() => {}).map((p) => p.name);
  for (const c of conflicts(role, names)) add('warn', `machine ${c.machine} (${c.host}) has claimed ${c.what.join(', ')} since ${c.since}`, 'the factory will refuse to start here until the roles stop overlapping (or start it with --take-over if that machine is not running)');
} catch (e) {
  add('fail', (e as Error).message);
}

if (fs.existsSync(config.stopFile)) add('warn', `STOP file: ${fs.readFileSync(config.stopFile, 'utf8').trim()}`, `rm ${path.relative(process.cwd(), config.stopFile)} once you've dealt with it`);
const gh = await run('gh', ['auth', 'status'], { timeoutMs: 15_000 }).catch(() => null);
if (gh && gh.code === 0) add('ok', 'GitHub CLI logged in (push and pull will authenticate)');
else add('warn', 'GitHub CLI not logged in; pushes may ask for credentials', 'gh auth login (or set up another git credential helper)');

const mark = { ok: '\x1b[32m✓\x1b[0m', warn: '\x1b[33m!\x1b[0m', fail: '\x1b[31m✗\x1b[0m' };
for (const r of results) console.log(`${mark[r.level]} ${r.what}${r.fix ? `\n    → ${r.fix}` : ''}`);
const failed = results.filter((r) => r.level === 'fail').length;
console.log(failed ? `\n${failed} problem(s) to fix before running the factory.` : '\nReady: npm run factory');
process.exit(failed ? 1 : 0);

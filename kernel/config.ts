// Factory configuration. Everything under kernel/ is protected: builder agents
// cannot change it (the protected-paths gate rejects any job that tries).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');
const env = process.env;
// Private state that travels between machines through its own (private) git
// repo, cloned here: hidden checks and project registrations. See README.
const privateDir = env.FACTORY_PRIVATE_DIR || path.join(root, 'private');
const hasPrivate = fs.existsSync(privateDir);

function num(name: string, fallback: number): number {
  const v = env[name];
  return v === undefined || v === '' ? fallback : Number(v);
}

export const config = {
  root,
  kernelDir: path.join(root, 'kernel'),
  backlogDir: path.join(root, 'backlog'),
  privateDir,
  // Hidden checks: private/holdout when the private repo is there, else holdout/.
  holdoutDir: hasPrivate ? path.join(privateDir, 'holdout') : path.join(root, 'holdout'),
  stateDir: path.join(root, '.factory'),
  dbPath: path.join(root, '.factory', 'factory.db'),
  stopFile: path.join(root, '.factory', 'STOP'),
  lockFile: path.join(root, '.factory', 'run.lock'),
  // Checkouts the factory cloned itself (`npm run factory <url>`), one per project; gitignored.
  reposDir: path.join(root, '.factory', 'repos'),
  // Builder worktrees live outside the repo so agents can't edit the main checkout.
  workDir: env.FACTORY_WORK_DIR || path.join(os.homedir(), '.factory', 'work', path.basename(root)),
  // Other projects the factory works on (see kernel/project.ts).
  projectsDir: env.FACTORY_PROJECTS_DIR || (hasPrivate ? path.join(privateDir, 'projects') : path.join(os.homedir(), '.factory', 'projects')),
  // Per-machine overrides of project paths: { "<name>": "/path/to/checkout" }.
  rootsFile: env.FACTORY_ROOTS_FILE || path.join(os.homedir(), '.factory', 'roots.json'),
  // This machine's role: which projects it runs (see kernel/machine.ts).
  machineFile: env.FACTORY_MACHINE_FILE || path.join(os.homedir(), '.factory', 'machine.json'),
  // Pull before each round and push after merges and new hidden checks, for
  // repos that have an "origin" remote. FACTORY_SYNC=0 turns it off.
  sync: env.FACTORY_SYNC !== '0',
  // Package caches for other projects' builds (one subdirectory each).
  cacheDir: env.FACTORY_CACHE_DIR || path.join(os.homedir(), '.factory', 'cache'),
  // Timeout for a project's dependency install (setup command) in the gates.
  setupTimeoutMs: num('FACTORY_SETUP_TIMEOUT_MIN', 10) * 60_000,

  // Paths a builder may never change. A job touching any of them fails.
  protectedPaths: ['kernel/', 'backlog/', 'holdout/', 'private/', '.claude/', 'CLAUDE.md', 'package.json', '.gitignore'],
  // Paths a builder may change. Anything else fails too.
  writablePaths: ['src/', 'test/', 'docs/'],

  // Port of the factory line page that `npm run factory` serves on 127.0.0.1; 0 turns it off.
  linePort: num('FACTORY_LINE_PORT', 4500),
  agentCmd: env.FACTORY_AGENT_CMD || 'claude',
  // Opt-in API-key billing: the path of a Claude Code apiKeyHelper. Unset means
  // sessions must run on a claude.ai subscription (the default billing guard).
  apiKeyHelper: env.FACTORY_API_KEY_HELPER || undefined,
  // With an API key, pause until local midnight once the day's sessions cost this much.
  maxUsdPerDay: num('FACTORY_MAX_USD_PER_DAY', 100),
  model: env.FACTORY_MODEL || undefined, // unset = Claude Code's default model
  effort: env.FACTORY_EFFORT || undefined, // low | medium | high | xhigh | max; unset = Claude Code's default

  maxAttempts: num('FACTORY_MAX_ATTEMPTS', 3),
  // Builds per item, also counting failures an engine rollback stopped counting as attempts.
  maxBuilds: num('FACTORY_MAX_BUILDS', 6),
  sessionTimeoutMs: num('FACTORY_SESSION_TIMEOUT_MIN', 45) * 60_000,
  gateTimeoutMs: num('FACTORY_GATE_TIMEOUT_MIN', 5) * 60_000,
  idlePollMs: num('FACTORY_IDLE_POLL_MIN', 5) * 60_000,
  // When a usage limit is hit but no reset time is known, wait this long.
  limitFallbackWaitMs: num('FACTORY_LIMIT_WAIT_MIN', 30) * 60_000,
  // Pause when either subscription window (5-hour, 7-day) reaches this share,
  // so you keep some usage for yourself.
  maxUtilization: num('FACTORY_MAX_UTILIZATION', 0.8),
  // Consecutive agent errors (API overloaded etc.) before the factory stops.
  maxConsecutiveErrors: 3,

  // Self-written backlog: when nothing is pending, a proposer writes the next
  // item from backlog/_charter.md and an examiner writes its hidden checks.
  selfBacklog: env.FACTORY_SELF_BACKLOG !== '0',
  charterFile: path.join(root, 'backlog', '_charter.md'),
  maxProposalsPerDay: num('FACTORY_MAX_PROPOSALS_PER_DAY', 20),
  // While other projects have work, the factory's own jobs and proposals wait
  // whenever its share of the last 7 days of usage is at or above this.
  selfShareCap: num('FACTORY_SELF_SHARE', 0.2),
  // Stop proposing after this many factory-written items in a row end stuck or parked.
  proposalHaltStreak: num('FACTORY_PROPOSAL_HALT_STREAK', 3),
  plannerTimeoutMs: num('FACTORY_PLANNER_TIMEOUT_MIN', 20) * 60_000,
  // Examiners on other projects read a whole unfamiliar app first.
  projectExaminerTimeoutMs: num('FACTORY_PROJECT_EXAMINER_TIMEOUT_MIN', 45) * 60_000,

  // Mutation testing of hidden checks: share of planted bugs they must catch
  // before work on a factory-written item merges.
  minKillRate: num('FACTORY_MIN_KILL_RATE', 0.7),
  mutantsPerJob: num('FACTORY_MUTANTS', 30),
};

// Overage ("extra usage") states that mean the account cannot be billed beyond the plan.
export const SAFE_OVERAGE_STATUSES = ['rejected', 'disabled'];

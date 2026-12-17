// Factory configuration. Everything under kernel/ is protected: builder agents
// cannot change it (the protected-paths gate rejects any job that tries).
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');
const env = process.env;

function num(name: string, fallback: number): number {
  const v = env[name];
  return v === undefined || v === '' ? fallback : Number(v);
}

export const config = {
  root,
  kernelDir: path.join(root, 'kernel'),
  backlogDir: path.join(root, 'backlog'),
  holdoutDir: path.join(root, 'holdout'),
  stateDir: path.join(root, '.factory'),
  dbPath: path.join(root, '.factory', 'factory.db'),
  stopFile: path.join(root, '.factory', 'STOP'),
  lockFile: path.join(root, '.factory', 'run.lock'),
  // Builder worktrees live outside the repo so agents can't edit the main checkout.
  workDir: env.FACTORY_WORK_DIR || path.join(os.homedir(), '.factory', 'work', path.basename(root)),

  // Paths a builder may never change. A job touching any of them fails.
  protectedPaths: ['kernel/', 'backlog/', 'holdout/', '.claude/', 'CLAUDE.md', 'package.json', '.gitignore'],
  // Paths a builder may change. Anything else fails too.
  writablePaths: ['src/', 'test/', 'docs/'],

  agentCmd: env.FACTORY_AGENT_CMD || 'claude',
  model: env.FACTORY_MODEL || undefined, // unset = Claude Code's default model

  maxAttempts: num('FACTORY_MAX_ATTEMPTS', 3),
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
};

// Overage ("extra usage") states that mean the account cannot be billed beyond the plan.
export const SAFE_OVERAGE_STATUSES = ['rejected', 'disabled'];

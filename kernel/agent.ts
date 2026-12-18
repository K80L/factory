// Runs one Claude Code session headless and watches it.
//
// Billing guard: sessions must run on the claude.ai subscription login.
//  - API-key / proxy / cloud-provider env vars are removed from the child env.
//  - `claude auth status` must report a claude.ai login before every session.
//  - The session's init event must report apiKeySource "none" (subscription).
//  - If a rate-limit event shows extra usage is enabled or in use, the session
//    is killed and the factory stops.
import fs from 'node:fs';
import { config, SAFE_OVERAGE_STATUSES } from './config.ts';
import { run } from './proc.ts';
import type { Project } from './project.ts';

const STRIP_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_PROFILE',
  'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_GOOGLE_CLOUD',
  'AWS_BEARER_TOKEN_BEDROCK',
];

export function agentEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of STRIP_ENV) delete env[k];
  // Don't let the factory's sessions inherit this Claude Code session's identity.
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDECODE') || k === 'CLAUDE_CODE_ENTRYPOINT') delete env[k];
  return env;
}

export interface AuthCheck {
  ok: boolean;
  reason?: string;
  plan?: string;
}

export async function authGuard(): Promise<AuthCheck> {
  let r;
  try {
    r = await run(config.agentCmd, ['auth', 'status'], { env: agentEnv(), timeoutMs: 30_000 });
  } catch (e) {
    return { ok: false, reason: `could not run ${config.agentCmd}: ${(e as Error).message}` };
  }
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(r.stdout);
  } catch {
    return { ok: false, reason: `unexpected output from "${config.agentCmd} auth status"` };
  }
  if (s.loggedIn !== true) return { ok: false, reason: 'Claude Code is not logged in (run `claude` and /login)' };
  if (s.authMethod !== 'claude.ai') return { ok: false, reason: `auth method is "${s.authMethod}", not a claude.ai subscription` };
  if (s.apiProvider && s.apiProvider !== 'firstParty') return { ok: false, reason: `API provider is "${s.apiProvider}"` };
  return { ok: true, plan: String(s.subscriptionType ?? s.planTier ?? 'unknown') };
}

export interface RateLimitInfo {
  status?: string;
  resetsAt?: number; // unix seconds
  rateLimitType?: string;
  overageStatus?: string;
  isUsingOverage?: boolean;
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }>;
}

export type AgentOutcome = 'done' | 'usage_limit' | 'billing' | 'timeout' | 'error';

export interface AgentResult {
  outcome: AgentOutcome;
  text: string;
  reason?: string;
  resetsAt?: number; // ms since epoch
  sessionId?: string;
  model?: string;
  costUsd: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  rateLimit?: RateLimitInfo;
  structured?: unknown; // --json-schema output, when requested
}

export type Emit = (kind: string, data: unknown) => void;

export interface RoleOptions {
  /** Let this session read holdout/ (examiners may; builders never). */
  readHoldout?: boolean;
  /** Extra absolute paths this session may not edit. */
  denyEdit?: string[];
  /** The project the session works on (default: the factory itself). */
  project?: Project;
}

export function settingsFor(role: RoleOptions = {}): object {
  const p = role.project;
  const noEdit = [config.root, ...(p && !p.self ? [p.root, config.projectsDir] : []), ...(fs.existsSync(config.privateDir) ? [config.privateDir] : []), ...(role.denyEdit ?? [])];
  const deny = [...noEdit.map((d) => `Edit(/${d}/**)`), 'WebFetch', 'WebSearch'];
  // Hidden checks of every project (and other projects' state) stay out of reach.
  const hidden = [...new Set([config.holdoutDir, config.projectsDir, config.privateDir])].filter((d) => fs.existsSync(d));
  if (!role.readHoldout) deny.unshift(...hidden.map((d) => `Read(/${d}/**)`));
  const domains = p && !p.self && p.network ? p.allowHosts : [];
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { strictAllowlist: true, allowedDomains: domains },
      ...(role.readHoldout ? {} : { credentials: { files: hidden.map((path) => ({ path, mode: 'deny' })) } }),
    },
    permissions: { deny },
  };
}

function briefInput(name: string, input: Record<string, unknown> | undefined): string {
  if (!input) return '';
  const v = input.file_path ?? input.path ?? input.command ?? input.pattern ?? input.description ?? '';
  return String(v).replace(/\s+/g, ' ').slice(0, 160);
}

export async function runAgent(opts: {
  cwd: string;
  prompt: string;
  name: string;
  emit: Emit;
  timeoutMs?: number;
  role?: RoleOptions;
  /** Built-in tools to offer, e.g. "Read,Grep,Glob,Bash". Default: all. */
  tools?: string;
  /** Ask for structured output matching this JSON Schema. */
  jsonSchema?: object;
  /** Called (at most every few seconds) while the model is streaming output or thinking. */
  onActivity?: (what: 'thinking' | 'writing' | 'tool') => void;
}): Promise<AgentResult> {
  const { emit } = opts;
  const res: AgentResult = { outcome: 'error', text: '', costUsd: 0, turns: 0, inputTokens: 0, outputTokens: 0 };
  let billing: string | undefined;
  let fatal: string | undefined;
  let limitHit = false;
  let result: Record<string, any> | undefined;

  const args = [
    '-p', opts.prompt,
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'acceptEdits',
    '--permission-prompts', 'none',
    '--setting-sources', 'project',
    '--settings', JSON.stringify(settingsFor(opts.role)),
    '--strict-mcp-config',
    '--disallowedTools', 'WebFetch,WebSearch',
    '--name', opts.name,
  ];
  if (config.model) args.push('--model', config.model);
  if (config.effort) args.push('--effort', config.effort);
  if (opts.tools) args.push('--tools', opts.tools);
  if (opts.jsonSchema) args.push('--json-schema', JSON.stringify(opts.jsonSchema));

  let lastActivity = 0;
  const onLine = (line: string): boolean | void => {
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.type === 'stream_event') {
      // Partial output: only used to show that the model is alive.
      if (opts.onActivity && Date.now() - lastActivity > 3_000) {
        lastActivity = Date.now();
        const d = ev.event?.delta?.type ?? ev.event?.content_block?.type ?? '';
        opts.onActivity(/thinking/.test(d) ? 'thinking' : /tool|input_json/.test(d) ? 'tool' : 'writing');
      }
      return;
    }
    if (ev.type === 'system' && ev.subtype === 'init') {
      res.sessionId = ev.session_id;
      res.model = ev.model;
      emit('agent_init', { model: ev.model, apiKeySource: ev.apiKeySource, sandbox: ev.sandbox_enabled, session: ev.session_id });
      if (ev.apiKeySource !== 'none') {
        billing = `session would bill through "${ev.apiKeySource}", not the subscription`;
        return false;
      }
      if (ev.sandbox_enabled === false) {
        fatal = 'Claude Code started without the Bash sandbox';
        return false;
      }
    } else if (ev.type === 'rate_limit_event') {
      const info: RateLimitInfo = ev.rate_limit_info ?? {};
      res.rateLimit = info;
      emit('rate_limit', info);
      if (info.isUsingOverage === true) {
        billing = 'session started using extra usage (billed beyond the plan)';
        return false;
      }
      if (info.overageStatus && !SAFE_OVERAGE_STATUSES.includes(info.overageStatus)) {
        billing = `extra usage is enabled on this account (overageStatus "${info.overageStatus}"); turn it off in claude.ai settings`;
        return false;
      }
      if (info.status && !info.status.startsWith('allowed')) {
        limitHit = true;
        if (info.resetsAt) res.resetsAt = info.resetsAt * 1000;
      }
    } else if (ev.type === 'system' && ev.subtype === 'api_retry') {
      emit('api_retry', { attempt: ev.attempt, error: ev.error, status: ev.error_status, usage_limit: ev.usage_limit });
      if (ev.error === 'billing_error') {
        billing = 'API reported a billing error';
        return false;
      }
      if (ev.usage_limit) {
        limitHit = true;
        if (ev.usage_limit.resets_at) res.resetsAt = ev.usage_limit.resets_at * 1000;
        return false;
      }
    } else if (ev.type === 'assistant' && !ev.parent_tool_use_id) {
      for (const c of ev.message?.content ?? []) {
        if (c.type === 'tool_use') emit('tool', { name: c.name, target: briefInput(c.name, c.input) });
        else if (c.type === 'text' && c.text?.trim()) emit('say', { text: c.text.trim().slice(0, 300) });
      }
    } else if (ev.type === 'result') {
      result = ev;
    }
  };

  const r = await run(config.agentCmd, args, {
    cwd: opts.cwd,
    env: agentEnv(),
    timeoutMs: opts.timeoutMs ?? config.sessionTimeoutMs,
    onLine,
    keepStdout: false,
  });

  if (result) {
    res.text = String(result.result ?? '');
    res.costUsd = Number(result.total_cost_usd ?? 0);
    res.turns = Number(result.num_turns ?? 0);
    const u = result.usage ?? {};
    res.inputTokens =
      Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
    res.outputTokens = Number(u.output_tokens ?? 0);
    res.structured = result.structured_output;
  }

  if (billing) return { ...res, outcome: 'billing', reason: billing };
  if (fatal) return { ...res, outcome: 'error', reason: fatal };
  if (r.timedOut) return { ...res, outcome: 'timeout', reason: `session exceeded ${Math.round((opts.timeoutMs ?? config.sessionTimeoutMs) / 60000)} min` };
  if (limitHit || (result?.is_error && /usage limit|rate limit|session limit|hit your limit/i.test(res.text))) {
    return { ...res, outcome: 'usage_limit', reason: res.text || 'usage limit reached' };
  }
  if (!result) return { ...res, outcome: 'error', reason: `no result (exit ${r.code}): ${r.stderr.slice(-500)}` };
  if (result.is_error) return { ...res, outcome: 'error', reason: res.text.slice(0, 500) };
  return { ...res, outcome: 'done' };
}

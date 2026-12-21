// Ask the factory for something: npm run add -- "<what you want>"   [--yes]
//
// A drafting session turns your request into a backlog item (Goal, an exact
// Contract, Why), the same shape the proposer writes. You read the draft and
// approve it; then it's queued (kernel/requests.ts). The running factory writes
// its hidden checks at its next free moment, commits it, and builds it ahead of
// its own items. The drafting session is billed like any other and counts
// toward the daily spend cap.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { config } from './config.ts';
import { FactoryDb } from './db.ts';
import { itemStatus, loadBacklog } from './backlog.ts';
import { authGuard, runAgent } from './agent.ts';
import { selfProject } from './project.ts';
import { createDetachedWorktree, removeDetachedWorktree } from './git.ts';
import { drafterPrompt, PROPOSAL_SCHEMA } from './prompts.ts';
import { validateProposal, type Proposal } from './selfbacklog.ts';
import { queueRequest } from './requests.ts';

const USAGE = 'usage: npm run add -- "<what you want the factory to build>"   (--yes queues the draft without asking)';

function fail(msg: string): never {
  console.error(`add: ${msg}`);
  process.exit(1);
}

export function draftText(d: Proposal): string {
  return `${d.title.trim()}\n\n## Goal\n\n${d.goal.trim()}\n\n## Contract\n\n${d.contract.trim()}\n\n## Why\n\n${d.rationale.trim()}\n`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const yes = args.includes('--yes');
  const request = args.filter((a) => a !== '--yes').join(' ').trim();
  if (!request) fail(USAGE);
  if (request.length > 4000) fail('the request is longer than 4000 characters; say what you want in a paragraph or two');
  if (!yes && !process.stdin.isTTY) fail('not a terminal, so the draft can\'t be shown for approval; run it in a terminal, or pass --yes');

  const auth = await authGuard();
  if (!auth.ok) fail(`billing guard: ${auth.reason}`);

  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  const db = new FactoryDb(config.dbPath);
  const p = selfProject();
  const items = loadBacklog(p.backlogDir, p.holdoutDir);
  const summaries = items.map((i) => ({ id: i.id, title: i.title, status: itemStatus(db, i, config.maxAttempts), source: i.source }));

  const dir = path.join(p.workDir, `draft-${Date.now()}`);
  fs.mkdirSync(p.workDir, { recursive: true });
  let draft: Proposal | undefined;
  let error: string | undefined;
  // fail() exits at once, which would skip the finally below; so errors are collected
  // and reported after the drafting checkout is removed. Ctrl-C removes it too.
  const onInt = () => {
    removeDetachedWorktree(p.root, dir).finally(() => process.exit(130));
  };
  process.on('SIGINT', onInt);
  try {
    await createDetachedWorktree(p.root, dir, p.main);
    console.log('Drafting the item from your request (one session, usually a few minutes)...');
    const r = await runAgent({
      db,
      cwd: dir,
      prompt: drafterPrompt(request, summaries),
      name: 'factory drafter',
      emit: () => {}, // its tool calls would only clutter the line page's event log
      timeoutMs: config.plannerTimeoutMs,
      tools: 'Read,Grep,Glob,Bash',
      jsonSchema: PROPOSAL_SCHEMA,
      role: { project: p },
    });
    db.event('agent_result', { role: 'drafter', outcome: r.outcome, reason: r.reason, cost_usd: r.costUsd, api_key: r.apiKey, turns: r.turns, model: r.model });
    if (r.outcome === 'billing') error = `billing guard: ${r.reason}`;
    else if (r.outcome === 'usage_limit') error = `not drafted: ${r.pauseReason ?? r.reason ?? 'usage limit reached'}`;
    else if (r.outcome !== 'done') error = `the drafting session ended without a draft (${r.outcome}${r.reason ? `: ${r.reason}` : ''})`;
    else {
      draft = r.structured as Proposal;
      console.log(`(drafting cost $${r.costUsd.toFixed(2)})\n`);
    }
  } finally {
    await removeDetachedWorktree(p.root, dir);
    process.off('SIGINT', onInt);
  }
  if (error || !draft) {
    db.close();
    fail(error ?? 'no draft');
  }

  if (draft?.skip === true) {
    console.log(`The factory can't build this as one item:\n\n${String(draft.rationale ?? '').trim()}\n`);
    db.close();
    process.exit(1);
  }
  const errors = validateProposal(draft, items, true);
  if (errors.length) fail(`the draft isn't a usable item (${errors.join('; ')}). Try again, or say more precisely what you want.`);

  console.log(draftText(draft));
  if (!yes) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    // Ctrl-C or end of input at the prompt means no.
    const answer = await rl.question('Queue this item? The factory writes its hidden checks, then builds it ahead of its own items. [y/N] ').catch(() => '');
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Not queued.');
      db.close();
      return;
    }
  }
  const file = queueRequest(request, draft);
  db.event('request', { outcome: 'queued', title: draft.title.trim() });
  const beat = Number(db.getState('heartbeat') ?? 0);
  db.close();
  const running = Date.now() - beat < 2 * 60_000;
  console.log(`Queued (${path.relative(config.root, file)}).`);
  console.log(running
    ? 'The running factory takes it when its current job finishes. Watch it on the factory line page.'
    : 'The factory isn\'t running; it takes the request when you next start it with npm run factory.');
  if (running) console.log('(If it\'s paused, for the spend cap or a usage limit, it takes the request when it resumes.)');
}

if (import.meta.main) await main();

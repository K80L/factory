# Factory

An unattended software factory that builds and improves itself, one backlog item at a time, on a Claude subscription.

```
backlog/NNN.md ─► builder session ─► commit ─► gates ─► rebase ─► gates ─► fast-forward main
                  (own worktree,             scope: only src/ test/ docs/ changed
                   sandboxed, no network)    tests: repo tests pass (jailed)
                                             holdout: hidden checks pass (jailed)
```

## Run it

```bash
npm run factory              # run until stopped
npm run factory -- --once    # one job, then exit
npm run watch                # live status in another terminal
node kernel/status.ts --job 3   # one job's full history, failure and builder summary
npm run stop                 # stop after the current step (or Ctrl-C the factory)
```

A hard stop (billing guard, repeated errors, `npm run stop`) leaves `.factory/STOP`. The factory won't start again until you delete it.

## Add work

1. Write `backlog/NNN-name.md` with front matter (`id`, `title`, optional `priority`, lower runs first) and sections **Goal** and **Contract**. The contract must be exact: commands, flags, output, status codes.
2. Write the hidden checks in `holdout/NNN-name.test.ts`. They get `FACTORY_SUBJECT` (the builder's worktree) and `FACTORY_KERNEL` (this repo's `kernel/`) as environment variables. An item without hidden checks is never picked up.
3. Check that the hidden checks can pass: run them against a quick implementation of your own before adding the item.

`holdout/` is git-ignored on purpose, so builders can't read it from history. Back it up yourself.

## What keeps it honest

| Risk | Guard |
|---|---|
| Builder grades its own work | All gates are deterministic and live in `kernel/` and `holdout/`, which builders can't change (a job that touches them is rejected) or read (sandbox and permission rules deny it). |
| Tests that test nothing | Hidden checks the builder never sees exercise the contract. |
| Builder code doing damage | Sessions run with Claude Code's Bash sandbox, no network, edits denied outside the worktree. Gates run builder code under `sandbox-exec`: writes only inside the worktree, localhost only. |
| Broken main | Work merges only by fast-forward after the gates pass again on top of the latest main. |
| Silent stalls | Every step goes to `.factory/factory.db`; `npm run watch` shows it live. |
| Usage limit marked as done | A usage limit marks the job `limited` (not an attempt) and pauses until the reset. |

## Billing: subscription only

- Each session runs `claude -p` with API-key, proxy and cloud-provider variables removed from its environment.
- Before each session, `claude auth status` must report a claude.ai login.
- Each session's first event must report `apiKeySource: "none"`, meaning it is billed to the subscription.
- If a rate-limit event shows extra usage enabled (`overageStatus` anything but `rejected`/`disabled`) or in use, the session is killed and the factory hard-stops.
- The factory pauses when either usage window (5-hour or 7-day) reaches 80% (`FACTORY_MAX_UTILIZATION`), leaving the rest for you.

`cost_usd` in the log is Claude Code's API-equivalent estimate. On a subscription it isn't billed.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `FACTORY_MODEL` | Claude Code default | model for builder sessions |
| `FACTORY_MAX_UTILIZATION` | `0.8` | pause when a usage window reaches this share |
| `FACTORY_MAX_ATTEMPTS` | `3` | failed attempts before an item is `stuck` |
| `FACTORY_SESSION_TIMEOUT_MIN` | `45` | kill a builder session after this long |
| `FACTORY_WORK_DIR` | `~/.factory/work/<repo>` | where job worktrees go |

Requires macOS (for `sandbox-exec`) and Node 24.

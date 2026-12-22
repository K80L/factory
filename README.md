# Factory

An unattended software factory that builds and improves itself, one backlog item at a time, on a Claude subscription.

New here? [ARCHITECTURE.md](ARCHITECTURE.md) explains the parts (proposer, examiner, builder, gates, hidden checks, planted bugs) and the words for them, and `slides/index.html` is the same story as a slideshow with diagrams (open it in a browser).

```
backlog empty? ─► proposer ─► examiner ─► red check ─► backlog/NNN.md + holdout/NNN.test.ts
                  (charter)   (hidden     (checks must
                               checks)     FAIL on main)

backlog/NNN.md ─► builder ─► commit ─► gates ─► calibrate ─► rebase ─► gates ─► fast-forward main
                  (own worktree,       scope    plant bugs in the build;
                   sandboxed,          tests    checks must catch 70%
                   no network)         holdout  (factory items only)
```

## Run it

```bash
npm run factory              # run until stopped; serves the factory line page and opens it in your browser
npm run factory -- --once    # one job, then exit
npm run factory https://github.com/you/repo   # work only on that repo (see below)
npm run watch                # live status in another terminal
npm run line                 # just the animated factory line page, http://127.0.0.1:4500 (read-only)
node kernel/status.ts --job 3   # one job's full history, failure and builder summary
npm run stop                 # stop after the current step (or Ctrl-C the factory)
npm run retry -- 011         # give a stuck or parked item fresh attempts
```

A hard stop (billing guard, repeated errors, `npm run stop`) leaves `.factory/STOP`. The factory won't start again until you delete it.

On the factory line page, click any item (a table row, a tag under a station, an entry in Up next or Merged today) to open its story: what it is and why, how it was built and which files the merge changed, and every build attempt with the lines of its failure worth reading first. `http://127.0.0.1:4500/#item=014` opens one item directly.

### One repo at a time

`npm run factory <git url>` works only on that repository for this run, in place of `~/.factory/machine.json`, and claims only it.
The URL can be written as `https://`, `git@host:` or `ssh://`, with or without `.git`.

- The factory's own URL: it works on itself.
- A registered project (matched by the `url` in its `project.json`, or its checkout's origin): it works on that project. If the project has no checkout on this machine, it's cloned into `.factory/repos/<name>` first.
- Any other repository: it's cloned into `.factory/repos/<name>`, registered with `project add` (one survey session), then worked on. If registering fails, the clone stays for the next try.

`.factory/` is gitignored. Clones in it go away with this checkout, and so would a project's merges if it doesn't push them (`"push": true` in its `project.json`, the default for a repo with an origin).

## Add work

The quick way is to ask for it:

```bash
npm run add -- "click an item on the line page to see its story"
```

1. A drafting session turns your request into an item with a Goal, an exact Contract and a Why, the same shape the proposer writes. It costs one short session, and counts toward the daily spend cap.
2. You read the draft and say yes or no. If the request can't be built by the factory (it needs `kernel/` or other protected files, or it's too big for one session), the drafter says so and suggests a split, and nothing is queued.
3. Approved drafts wait in `.factory/requests/`. The running factory takes them when its current job finishes: the examiner writes the hidden checks, they must fail on main, and the item is committed (`source: human`, `priority: 10`, `checks: examiner`). It's built before the factory's own items.
4. Its hidden checks were written by the examiner, so they must catch 70% of planted bugs, as for factory items. Your items don't count toward the proposal halt.

A request the factory can't use moves to `.factory/requests/rejected/` with the reason. `--yes` queues the draft without asking (for scripts).

Or write an item yourself:

1. Write `backlog/NNN-name.md` with front matter (`id`, `title`, optional `priority`, lower runs first) and sections **Goal** and **Contract**. The contract must be exact: commands, flags, output, status codes.
2. Write the hidden checks in `holdout/NNN-name.test.ts`. They get `FACTORY_SUBJECT` (the builder's worktree) and `FACTORY_KERNEL` (this repo's `kernel/`) as environment variables. An item without hidden checks is never picked up.
3. Check that the hidden checks can pass: run them against a quick implementation of your own before adding the item.

Hidden checks live in `private/holdout/` (or `holdout/` without a private repo). They're never in this repo's history, so builders can't read them there. See "Several machines" for how they travel.

## Self-written backlog

When nothing is pending, the factory writes its own next item:

1. A **proposer** session reads `backlog/_charter.md` (yours: edit it to steer the factory), the repo, and a snapshot of the event log, and proposes one item with an exact contract.
2. An **examiner** session writes hidden checks for it from the item text alone. It never sees builder code for that item.
3. A **red check**: the checks must load, have at least 3 cases, and FAIL on current `main`. Checks that already pass test nothing. The examiner gets two tries, then the proposal is dropped.
4. The item is committed to `backlog/` (with `source: factory`) and the checks go to `holdout/`.

After a build passes the gates, **calibration** plants up to 30 small bugs on the lines the builder added or changed (flipped operators, off-by-one numbers, changed strings) and reruns the hidden checks on each. The share caught is the checks' score. It's recorded for every item; for items whose checks the examiner wrote (factory items and `npm run add` requests) it must reach 70% (`FACTORY_MIN_KILL_RATE`) before merging. Below that, the examiner gets one round to strengthen the checks, with the uncaught bugs listed. If they're still weak, the item is **parked** and the work kept on an `unverified/job-N` branch.

Guards on the loop itself:
- At most 20 proposals a day (`FACTORY_MAX_PROPOSALS_PER_DAY`); the usage limits are the real brake.
- After 3 factory-written items in a row end stuck or parked, proposing halts. Restart it with `npm run factory -- --reset-proposals`.
- If the proposer finds nothing worth doing, it waits 6 hours.
- Turn it off with `FACTORY_SELF_BACKLOG=0`.

### Unsticking an item

An item is **stuck** after 3 failed builds (`FACTORY_MAX_ATTEMPTS`) or 6 builds in all (`FACTORY_MAX_BUILDS`, which also counts failures an engine rollback stopped counting), and **parked** when its checks stay weak.
Retrying it unchanged usually pays for the same failure again, so first find out why: `npm run status`, then `npm run status -- --job N` for one job's history.
Fix the cause: the item's text in `backlog/`, its hidden checks, or the kernel.
Then give it fresh attempts:

```
npm run retry -- 011            # one of the factory's own items
npm run retry -- cookbook:001   # another project's item
```

Its old failures stay in the database but stop counting, and a parked item is unparked.
If it counted toward the current proposal halt, that count is taken back.
A running factory picks it up on its next round.

## Work on your other projects

```bash
npm run project -- add ~/code/my-app --goal "what you want it to become"
npm run project -- list
npm run project -- pause my-app      # or resume / remove
```

`add` runs one read-only survey session. It works out what the project is, how to install and test it, and which paths must stay untouched, and writes a charter. Then it checks the setup and test commands on a clean checkout, in the jail. The running factory picks the project up on its next round, with no restart. From then on, projects take turns: the factory's own items and each project's items alternate, and so do proposals.

Each project's settings, charter, backlog and hidden checks live in `~/.factory/projects/<name>/`, outside its repo. Edit `charter.md` to steer it, and edit `project.json` to change the setup or test command, to let builds reach extra hosts (`"extra_hosts": ["binaries.prisma.sh"]`) when a tool downloads from somewhere other than a registry, or to mark folders add-only (`"append_only": ["server/prisma/migrations/"]`): new files may be added there, existing ones never change. A project's install and test commands run with their own home folder inside the project's cache. The factory adds nothing to the repo except the commits it fast-forwards onto your main branch, so you can keep working there. If your uncommitted changes block a merge, that project waits 15 minutes and tries again. Failed work is kept on `factory/failed/job-N` branches.

For other projects, the gates are scope (`.git/`, `.github/`, `.claude/`, `CLAUDE.md`, `AGENTS.md`, `.env` and whatever the survey listed are protected), setup, the project's tests, hidden checks and regression. Builds and builder sessions can reach package registries and nothing else: npm, PyPI, crates.io and the Go proxy, through a local proxy (`kernel/proxy.ts`), because macOS's sandbox can't filter by host name. Hidden checks are Node `node:test` files that exercise the project from outside, whatever its language. Planted-bug calibration only measures JavaScript and TypeScript code for now. Hidden-check runs get no network and no writable cache, so nothing can carry the checks out.

## Is it good yet? (v1 scorecard)

```bash
npm run scorecard
```

This measures the factory against the v1 bar, using only the database and the repos:
- two other projects with 5+ merged items each
- ≥ 60% of items merged on the first try
- ≤ 15% of items stuck or parked
- a median ≥ 80% of planted bugs caught
- zero billing incidents and zero merged changes to protected files

It also shows merged items per 10% of weekly usage. The factory's own proposer sees the scorecard and is told to work on whatever is failing.

**The self-work cap:** while another project is active, the factory's own jobs and proposals wait once its share of the last 7 days of usage reaches 20% (`FACTORY_SELF_SHARE`). Usage share is measured by each session's API-equivalent size. The factory still works on itself when no other project has anything to do.

## Several machines

The code is in this repo. Hidden checks and project registrations (charters, backlogs) are in a second, private repo, cloned into `private/`. This repo ignores `private/`, and builders can't read it. On a new Mac:

```bash
git clone https://github.com/K80L/factory.git && cd factory
git clone https://github.com/K80L/factory-private.git private
npm run doctor      # Node 24, macOS sandbox, Claude subscription login, private repo, project paths
npm run factory
```

- **Sync is built in.** Before each round, the factory pulls the factory repo, `private/`, and every project with `"push": true` in its `project.json` (fast-forward only). After a merge or new hidden checks, it pushes. Your own edits under `private/` (a charter, say) are committed and pushed for you too. If a branch and its origin have both moved, the factory pauses and says so instead of merging. If `kernel/` changed upstream, restart it to run the new kernel. Turn sync off with `FACTORY_SYNC=0`.
- **Machine roles: several factories, different work.** Each machine says what it runs in `~/.factory/machine.json`:

  ```json
  { "name": "studio", "self": true, "projects": ["cookbook"] }
  ```

  `self` means work on the factory itself (give that to one machine only). `projects` is a list of project names, or `"all"`. With no file, a machine runs everything. A running factory records its role in `private/machines/<name>.json` and removes it when it stops. A factory won't start if another machine has claimed the factory itself or one of its projects. If that machine crashed and left its claim behind, start with `npm run factory -- --take-over`. The private repo is rebased when two machines write to it, because each machine writes only its own files. `npm run doctor` shows the role and any overlap.
- **Project paths** are stored as `~/projects/...`. If a checkout lives elsewhere on a machine, map it in `~/.factory/roots.json`: `{"cookbook": "/path/to/cookbook"}`.
- **Finished work is read from git.** Job history is per machine, so before each round the factory reads each project's main: an item whose merge commit is there (subject ending `(backlog <id>)`, or a `Factory-Item:` trailer for other projects) counts as done, whichever machine built it.
- **Each machine is billed to whoever is logged in to Claude Code there.** The billing guard and the 80% headroom apply per account. Job history (`.factory/factory.db`) stays on each machine, so the scorecard and the 20% cap count local work only.
- **Pushing a project pushes its main branch.** If the project deploys from main, every merge goes live.

To stop a project at a good point, run `npm run project -- pause <name> --after-current`. The factory stops proposing new items for it, finishes the items already in its backlog (each one merges or runs out of attempts), then pauses it. `npm run project -- resume <name>` starts it again.

## How it improves itself

`src/engine/` is owned by the factory and writes every prompt the kernel sends to an agent. The factory changes it like any other code, and the change takes effect from the next session. The kernel keeps the safety:

- The engine runs from committed code on main, jailed: no network, no writes, no access to `~/.ssh`, `~/.claude`, `~/.config`, `~/.aws` or the keychain.
- If it crashes or returns nonsense, the kernel uses its built-in prompts (`kernel/prompts.ts`) for that session.
- A job that changes the engine must pass the `engine` gate.
- If three builds in a row fail with a new engine, the kernel goes back to the last engine that produced a merge, and those failures don't count against the items.
- The engine decides what agents are told, never what is checked: gates, hidden checks, the billing guard and merging stay in `kernel/`.

## What keeps it honest

| Risk | Guard |
|---|---|
| Builder grades its own work | All gates are deterministic and live in `kernel/` and `holdout/`, which builders can't change (a job that touches them is rejected) or read (sandbox and permission rules deny it). |
| Tests that test nothing | Hidden checks the builder never sees exercise the contract. They must fail on main before the build, and catch planted bugs after it. |
| Factory grading its own homework | Different sessions propose, examine and build. The examiner never sees the code it judges until it's asked to strengthen. The score comes from mechanical bug planting, not from a model. |
| Builder code doing damage | Sessions run with Claude Code's Bash sandbox, no network, edits denied outside the worktree. Gates run builder code under `sandbox-exec`: writes only inside the worktree, localhost only. |
| Broken main | Work merges only by fast-forward after the gates pass again on top of the latest main. |
| Silent stalls | Every step goes to `.factory/factory.db`; `npm run watch` shows it live. |
| Usage limit marked as done | A usage limit marks the job `limited` (not an attempt) and pauses until the reset. |

## Billing: subscription by default

- Each session runs `claude -p` with API-key, proxy and cloud-provider variables removed from its environment.
- Before each session, `claude auth status` must report a claude.ai login.
- Each session's first event must report `apiKeySource: "none"`, meaning it is billed to the subscription.
- If a rate-limit event shows extra usage enabled (`overageStatus` anything but `rejected`/`disabled`) or in use, the session is killed and the factory hard-stops.
- The factory pauses when either usage window (5-hour or 7-day) reaches 80% (`FACTORY_MAX_UTILIZATION`), leaving the rest for you.

`cost_usd` in the log is Claude Code's API-equivalent estimate. On a subscription it isn't billed.

### Opt-in: an API key instead

To bill an API key instead, set `FACTORY_API_KEY_HELPER` to the path of a Claude Code `apiKeyHelper` command:

```bash
FACTORY_API_KEY_HELPER=/path/to/key-helper npm run factory
```

- Each session gets the helper in its settings, and its first event must report `apiKeySource: "apiKeyHelper"`. Anything else hard-stops the factory, as before.
- The claude.ai login and extra-usage checks don't apply. The 80% headroom pause only acts on usage windows a session reports, and API-key sessions report none.
- A daily spend cap replaces them: once the API-key sessions started since local midnight have cost `FACTORY_MAX_USD_PER_DAY` (default $100, by their `cost_usd`), no new session starts and the factory pauses until midnight. `npm run status` shows the day's spend. To keep going sooner, restart with a higher cap; the pause lifts on start.
- The cap is checked before each session, so the session running when it's reached finishes and can go over. The job or proposal it belonged to stops there and starts over after the reset.
- A session's cost is known only when it ends normally. A session killed by its timeout, by Ctrl-C or by a crash isn't counted.
- The cap is per machine: two machines on the same key can each spend it.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `FACTORY_MODEL` | Claude Code default | model for all sessions |
| `FACTORY_EFFORT` | Claude Code default | `low`…`max`; lower effort means shorter thinking and less usage per session |
| `FACTORY_MAX_UTILIZATION` | `0.8` | pause when a usage window reaches this share |
| `FACTORY_LINE_PORT` | `4500` | port of the factory line page `npm run factory` serves on 127.0.0.1; `0` turns it off |
| `FACTORY_API_KEY_HELPER` | unset | opt-in: bill sessions through this `apiKeyHelper` command instead of the subscription |
| `FACTORY_MAX_USD_PER_DAY` | `100` | with an API key, pause until midnight once the day's sessions cost this much |
| `FACTORY_MAX_ATTEMPTS` | `3` | failed attempts before an item is `stuck` |
| `FACTORY_MAX_BUILDS` | `6` | failed builds in all before an item is `stuck`, including ones an engine rollback stopped counting |
| `FACTORY_SESSION_TIMEOUT_MIN` | `45` | kill a builder session after this long |
| `FACTORY_WORK_DIR` | `~/.factory/work/<repo>` | where job worktrees go (other projects use its sibling `<name>/`) |
| `FACTORY_PRIVATE_DIR` | `private/` | the private repo (hidden checks, projects) |
| `FACTORY_PROJECTS_DIR` | `private/projects` (or `~/.factory/projects` without `private/`) | registered projects |
| `FACTORY_SYNC` | `1` | `0`: no pulling or pushing |
| `FACTORY_CACHE_DIR` | `~/.factory/cache` | package caches for other projects' builds |
| `FACTORY_SETUP_TIMEOUT_MIN` | `10` | limit for a project's setup (dependency install) |
| `FACTORY_SELF_BACKLOG` | `1` | `0` turns off proposing |
| `FACTORY_MAX_PROPOSALS_PER_DAY` | `20` | proposals per project per day |
| `FACTORY_MIN_KILL_RATE` | `0.7` | share of planted bugs factory-written checks must catch |
| `FACTORY_MUTANTS` | `30` | planted bugs per calibration |
| `FACTORY_MAX_PROPOSALS_PER_DAY` | `20` | proposal cap |

Requires macOS (for `sandbox-exec`) and Node 24.

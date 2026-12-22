// Prompts for projects other than the factory itself (requests that carry
// `project`). Starts as a copy of the kernel's fallbacks in kernel/prompts.ts;
// the factory owns this file and may improve it.
import type { ItemSummary } from './prompts.ts';
import { CLAUSE_MESSAGE_RULE } from './prompts.ts';
import { failureDigest } from './failure-digest.ts';
import { regressionDigest } from './regression-digest.ts';
import { firstItemsSection } from './first-items.ts';
import { recipesSection } from './testing-recipes.ts';
export { testingRecipes } from './testing-recipes.ts';

export interface ProjectBrief {
  name: string;
  about: string;
  stack: string;
  setup: string | null;
  test: string | null;
  protected: string[];
  appendOnly?: string[];
  writable: string[] | null;
  network: boolean;
  registries: string[];
}

function aboutProject(p: ProjectBrief): string {
  return `# The project: ${p.name}
${p.about || '(no description yet)'}
${p.stack ? `\nStack: ${p.stack}` : ''}`;
}

function environment(p: ProjectBrief): string {
  return `- Setup (installs dependencies in a fresh checkout): ${p.setup ? `\`${p.setup}\`. The factory already ran it in your checkout, so dependencies are installed. If a tool there fails because it writes under your home directory (Prisma 5 does), run it with HOME pointing inside the checkout, e.g. \`HOME=$PWD/.home npx prisma generate\`.` : 'none'}
- Tests: ${p.test ? `\`${p.test}\`` : 'none configured'}
- Network: ${p.network ? `package registries only (${(p.registries ?? []).join(', ')}); nothing else is reachable` : 'none'}`;
}

const UNAVAILABLE_RULES: { keywords: string[]; lead: string }[] = [
  { keywords: ['prisma', 'postgres', 'mysql', 'mongodb', 'redis', 'sqlite server'], lead: '- No database is running' },
  { keywords: ['@google/genai', 'openai', 'anthropic', 'stripe'], lead: '- External APIs are not reachable' },
  { keywords: ['playwright', 'puppeteer', 'cypress', 'selenium'], lead: '- No browser is available' },
];

export function unavailableServices(p: { stack: string; network: boolean }): string[] {
  const stack = String(p.stack ?? '').toLowerCase();
  const lines: string[] = [];
  for (const rule of UNAVAILABLE_RULES) {
    const hits = rule.keywords.filter((k) => stack.includes(k));
    if (hits.length) lines.push(`${rule.lead} (${hits.join(', ')}). Fake it the way the project's existing tests do, and never start or call it.`);
  }
  return lines;
}

function servicesSection(p: ProjectBrief): string {
  const lines = unavailableServices(p);
  return lines.length ? `\n# Services you do not have\n${lines.join('\n')}\n` : '';
}

export function projectBuilderPrompt(p: ProjectBrief, item: { id: string; title: string; body: string }, previousFailure?: string): string {
  const digest = failureDigest(previousFailure);
  const retry = previousFailure
    ? `
# Your previous attempt was rejected
A fresh attempt starts from the main branch; none of the earlier code survives. This is why it failed:

${digest ? `${digest}\n\n` : ''}\`\`\`
${previousFailure.slice(0, 4000)}
\`\`\`
`
    : '';
  const regression = regressionDigest(previousFailure);
  const regressionSection = regression ? `\n${regression}\n` : '';
  return `You are the builder in an unattended software factory, working on the project "${p.name}". Nobody will answer questions or approve anything, so don't ask. Work until the backlog item below is done, then stop.

${aboutProject(p)}

# Backlog item ${item.id}: ${item.title}

${item.body}

# Environment
${environment(p)}
${servicesSection(p)}
# Rules
- You are in a git worktree of ${p.name}'s repository. Start by reading its README and any CLAUDE.md or AGENTS.md, then the code around what you'll change. Follow the project's existing conventions, structure and style.
${process.env.FACTORY_ROOT ? `- Run \`node ${process.env.FACTORY_ROOT}/src/repo-map.ts .\` first to get a map of the repository, and carry on without it if the command fails.\n` : ''}- Never change ${p.protected.join(', ')}. A change there makes the job fail automatically.${p.appendOnly?.length ? ` Under ${p.appendOnly.join(', ')} you may add new files (for example a new migration) but never edit or delete existing ones.` : ''}${p.writable ? ` Change files only under ${p.writable.join(', ')}.` : ''}
- ${p.network ? "Add a dependency only when it clearly pays off, and add it with the project's package manager so the manifest and lockfile record it. The factory runs the setup command from a clean checkout, so anything you install by hand without recording it will be missing." : "There is no network access, so you can't add dependencies."}
- Hidden acceptance checks that you cannot see will exercise the Contract section exactly as written: command names, flags, output formats, field names, status codes. Follow it to the letter.
- If the repository map has a \`## Checks before finishing\` section, run every command listed under that heading for the packages you changed, and fix any failures before you end.
- Add or update the project's own tests for what you build, in the project's test framework. Tests must execute the real code.
- Before you finish, run ${p.test ? `\`${p.test}\`` : "the project's tests"} and leave them passing.
- Don't run git commit; the factory commits your work. Don't commit or vendor dependency folders.
- End with a short summary: what you built, how you checked it, and anything left undone. Don't say something works unless you ran it.
${finishedItemsSection(p)}${retry}${regressionSection}`;
}

function finishedItemsSection(p: ProjectBrief): string {
  return `
# Finished items must keep working
- After your change, the hidden checks of the project's earlier finished items run again. Breaking one fails the job at the regression gate.
- Keep the observable behavior of existing exports, commands, endpoints, output formats and status codes unless this item's contract explicitly changes them.
- Before you finish, run the whole existing test suite, not only your new tests, and leave it passing: ${p.test ? `\`${p.test}\`` : "run the project's own test command"}
- If an existing test fails because of your change, fix your code. Edit the existing test only if this item's contract requires the old behavior to change.
`;
}

function repoMapLine(where: string): string {
  const root = process.env.FACTORY_ROOT;
  return root ? `- Run \`node ${root}/src/repo-map.ts .\` first ${where} to get a map of the repository, and carry on without it if the command fails.\n` : '';
}

export function projectProposerPrompt(p: ProjectBrief, charter: string, items: ItemSummary[], snapshotDb: string): string {
  const list = items.length
    ? items.map((i) => `- ${i.id} [${i.status}] (${i.source}) ${i.title}${i.note ? ` — ${i.note}` : ''}`).join('\n')
    : '(none yet)';
  const firstItems = firstItemsSection(items, p.test);
  return `You are the planner for "${p.name}", a project an unattended software factory is building out. Propose exactly ONE next backlog item: the change that most moves this project toward being a complete, great product. Nobody will answer questions.

${aboutProject(p)}

# Charter (the owner's direction; follow it)
${charter}

# Backlog so far
${list}${firstItems ? `\n\n${firstItems}` : ''}

# How to decide
${repoMapLine('from the project checkout')}- You are in a checkout of the project. Read the README, the code and the tests to see what exists and how well it works. Run the code if it helps.
- Pick the gap that matters most under the charter: core features that are missing or broken come first, then the things that make it pleasant and dependable (error handling, edge cases, usability, docs). Don't repeat or overlap an existing item. Items marked stuck or parked failed before: don't propose them again in another form unless you can say what made them fail and how this one avoids it.
- A database snapshot of the factory's history is at ${snapshotDb} (jobs for this project have item ids "${p.name}:<id>") if you want to see what happened to earlier items.

# Environment builders work in
${environment(p)}

# What makes a good item
- One builder session can finish it: a focused change, roughly 50 to 500 lines.
- It has an exact, testable contract: a command, an HTTP endpoint, a function or module API, or a file format, with precise inputs, outputs, formats and errors. Hidden acceptance checks are written from the contract alone, as Node \`node:test\` files that run the project from outside: they run its commands, start its server and make requests, import its JavaScript modules, or run small scripts in its language. Two different correct implementations must both pass. Don't specify things that don't matter (wording of help text, styling).
- Say which files or modules it touches when that matters, using the project's real layout.

Set skip to true (and leave the other fields short) only if nothing worth building fits the charter.`;
}

function projectCheckRules(p: ProjectBrief): string {
  return `# Rules for the checks
- They are Node 24 \`node:test\` files (TypeScript is fine; node strips the types), run with \`node --test\`, copied into a directory of their own, under a sandbox: writes only to os.tmpdir(), no network except localhost.
- The project under test is at process.env.FACTORY_SUBJECT, a checkout of ${p.name} with its setup command already run${p.setup ? ` (\`${p.setup}\`)` : ''}. Test it from outside: run its commands with child_process (cwd FACTORY_SUBJECT), start its server on a free port and make requests, import its JavaScript modules with \`await import(pathToFileURL(path.join(process.env.FACTORY_SUBJECT, '...')).href)\`, or run short scripts in its own language. Always stop processes you start (\`after(() => child.kill())\`), and time out waits (10 s).
- Never start databases, browsers or other external services, and never call real network APIs. Fake them the way the project's own tests do (read its tests and CLAUDE.md first).
- Often the cheapest reliable check, for a project with its own test framework: from node:test, write a test file in that framework (for example Vitest, using the project's own mocking patterns) into the checkout under FACTORY_SUBJECT, run the project's runner on just that file (for example \`npx vitest run <file>\` with cwd in the right package), assert it exits 0 (rely on the exit code; if you also match its output, strip ANSI color codes first), and delete the file afterwards. Put each case in its own node:test test() so failures are specific.
- Checks run with no .env file. Give any command that reads environment variables (DATABASE_URL, API keys) placeholder values yourself.
- Test the contract exactly and completely: every output field, format, ordering rule, boundary, error path and exit code it states, with inputs that make a wrong comparison, a wrong count or an off-by-one show up.
- Don't test what the contract leaves open (help text wording, styling, internal names). Two different correct implementations must both pass.
- At least 5 separate test() cases. Only node built-ins in the checks themselves.
- Hidden from the builder: describe failures with clear assertion messages, since the builder sees only those.`;
}

export function projectExaminerPrompt(p: ProjectBrief, itemText: string, outPath: string): string {
  return `You are the examiner in an unattended software factory, working on the project "${p.name}". Write the hidden acceptance checks for the backlog item below. A different agent will implement the item later without ever seeing your checks; your checks alone decide whether its code reaches the main branch. Weak checks let broken code in. Over-specified checks reject correct code. Nobody will answer questions.

${aboutProject(p)}

# Backlog item
${itemText}

${projectCheckRules(p)}
${CLAUSE_MESSAGE_RULE}${recipesSection(p)}

# Deliverable
${repoMapLine('from the project checkout')}Write the checks to \`${outPath}\` (one file, at most about 500 lines). You are in a checkout of the project's main branch, with dependencies installed; read the code so your checks call it the way it really works. Write a first version early, run it, then refine: a session that runs out of time before writing the file produces nothing.
Then run them: \`FACTORY_SUBJECT=$PWD node --test ${outPath}\`. The feature doesn't exist yet, so they must FAIL. Read the failures and make sure each fails because the feature is missing, not because of a bug in your checks. Do not implement the feature. Finish with a one-paragraph summary of what the checks cover.`;
}

export function projectStrengthenPrompt(p: ProjectBrief, itemText: string, currentChecks: string, survivors: string[], subject: string, outPath: string, score: number): string {
  return `You are the examiner in an unattended software factory, working on the project "${p.name}". Your hidden checks for the item below were measured by planting bugs in a builder's implementation: they caught only ${Math.round(score * 100)}%. Strengthen them. Nobody will answer questions.

# Backlog item
${itemText}

# Your current checks
\`\`\`ts
${currentChecks}
\`\`\`

# Planted bugs the checks did NOT catch
${survivors.map((s) => `- ${s}`).join('\n')}

Some of these may change behavior the contract leaves open; leave those alone. For every one that changes behavior the contract does specify, add or tighten a check so that bug would fail.

The implementation they were measured on is at ${subject} (read it; don't change it). It passes the current checks.

${projectCheckRules(p)}${recipesSection(p)}

# Deliverable
${repoMapLine('in the checkout you are in (your cwd, not the subject)')}Write the complete, improved checks to \`${outPath}\` (one file, replacing the current ones).
Run them against the implementation: \`FACTORY_SUBJECT=${subject} node --test ${outPath}\`. If a new check fails there, decide from the contract whether the implementation or your check is wrong. Keep the check only if the contract clearly supports it. Finish with a one-paragraph summary of what you added.`;
}

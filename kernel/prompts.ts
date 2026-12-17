import type { BacklogItem } from './backlog.ts';
import { config } from './config.ts';

export function builderPrompt(item: BacklogItem, previousFailure?: string): string {
  const retry = previousFailure
    ? `
# Your previous attempt was rejected
A fresh attempt starts from main; none of the earlier code survives. This is why it failed:

\`\`\`
${previousFailure.slice(0, 4000)}
\`\`\`
`
    : '';

  return `You are the builder in an unattended software factory. Nobody will answer questions or approve anything, so don't ask. Work until the backlog item below is done, then stop.

# Backlog item ${item.id}: ${item.title}

${item.body}

# Rules
- You are in a git worktree of the factory's own repository. Read CLAUDE.md first.
- Change files only under ${config.writablePaths.join(', ')}. A change anywhere else (${config.protectedPaths.join(', ')}) makes the job fail automatically.
- Use Node 24 built-ins only. You can't add dependencies, and there is no network access.
- Hidden acceptance checks that you cannot see will exercise the Contract section exactly as written: command names, flags, output formats, field names, status codes. Follow it to the letter.
- Write tests that execute the real code: call the functions, run the CLI, make the HTTP requests. A test that only searches source text for a string doesn't count. Build fixtures with the real data shapes (for the factory database, use kernel/db.ts) rather than inventing formats or error messages.
- Before you finish, run \`node --test\` on your test files and leave them passing.
- Don't run git commit; the factory commits your work.
- End with a short summary: what you built, how you checked it, and anything left undone. Don't say something works unless you ran it.
${retry}`;
}

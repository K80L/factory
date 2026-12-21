// Stack-specific recipes for testing a project from outside (examiner and strengthen prompts).
const RULES: { keywords: string[]; line: string }[] = [
  {
    keywords: ['vitest', 'jest'],
    line: "- JS test runner: write the case as a test file in the project's own runner inside FACTORY_SUBJECT, run it with `npx vitest run <file>` (or `npx jest <file>`) using child_process, and assert on the exit code (not on colored output). Wrap each run in its own node:test test() and delete the file afterwards.",
  },
  {
    keywords: ['express', 'fastify', 'koa'],
    line: '- HTTP server: start the app on a free port (listen on port 0 or pick one first), wait for it to answer with a 10 s timeout, make real requests with fetch, and kill the process in after().',
  },
  {
    keywords: ['react', 'jsdom', 'testing library'],
    line: "- UI components: render them under jsdom through the project's own test runner; do not launch a browser.",
  },
  {
    keywords: ['prisma', 'postgres', 'mysql', 'mongodb'],
    line: "- Database code: mock the client the way the project's tests do and never connect to a database.",
  },
  {
    keywords: ['pytest', 'python', 'django', 'flask', 'fastapi'],
    line: '- Python: run `python3 -c "..."` or `python3 -m pytest <file>` with cwd set to FACTORY_SUBJECT, and assert on the exit code and stdout.',
  },
  {
    keywords: ['cargo', 'rust'],
    line: '- Rust: run `cargo test <name>` with cwd set to FACTORY_SUBJECT (offline) and assert on the exit code.',
  },
  {
    keywords: ['go test', ' go ', 'golang'],
    line: '- Go: run `go test ./... -run <Name>` with cwd set to FACTORY_SUBJECT and assert on the exit code.',
  },
];

export function testingRecipes(p: { stack: string; test: string | null }): string[] {
  try {
    const stack = typeof p?.stack === 'string' ? p.stack : '';
    const test = typeof p?.test === 'string' ? p.test : '';
    // Pad and soften punctuation so a bare "Go" or "Node, Go, Redis" matches " go ".
    const text = ` ${stack} ${test} `.toLowerCase().replace(/[,;()/|]/g, ' ');
    return RULES.filter((r) => r.keywords.some((k) => text.includes(k))).map((r) => r.line);
  } catch {
    return [];
  }
}

// Text to insert before "# Deliverable": empty when nothing matches.
export function recipesSection(p: { stack: string; test: string | null }): string {
  const lines = testingRecipes(p);
  return lines.length ? `\n\n# Ways to test this stack\n${lines.join('\n')}` : '';
}

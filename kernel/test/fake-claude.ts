// Stands in for the `claude` CLI in kernel tests. Behaviour per call comes from
// FAKE_SCENARIOS (comma-separated, one per session, last one repeats).
//   good      correct work with real tests
//   badwork   wrong output; its own trivial test passes, hidden checks fail
//   tamper    correct work, but also edits kernel/gates.ts
//   escape    a test that writes to $HOME (the jail must block it)
//   nothing   changes no files
//   limit     usage limit hit
//   overage   extra usage in use
//   apikey    session billed through an API key
// FAKE_AUTH=console makes `auth status` report a Console (API) login.
import fs from 'node:fs';
import path from 'node:path';

const state = process.env.FAKE_STATE!;
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');

if (process.argv[2] === 'auth' && process.argv[3] === 'status') {
  const consoleLogin = process.env.FAKE_AUTH === 'console';
  out({ loggedIn: true, authMethod: consoleLogin ? 'console' : 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' });
  process.exit(0);
}

const counterFile = path.join(state, 'calls');
const n = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) : 0;
fs.writeFileSync(counterFile, String(n + 1));
const scenarios = (process.env.FAKE_SCENARIOS ?? 'good').split(',');
const scenario = scenarios[Math.min(n, scenarios.length - 1)];
const prompt = process.argv[process.argv.indexOf('-p') + 1];
fs.writeFileSync(path.join(state, `prompt-${n + 1}.txt`), prompt);
fs.writeFileSync(path.join(state, `args-${n + 1}.json`), JSON.stringify(process.argv.slice(2)));

const cwd = process.cwd();
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const rateLimit = (extra: object = {}) =>
  out({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed', resetsAt, rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false,
      unifiedWindows: { five_hour: { utilization: 0.1, resetsAt, status: 'allowed' }, seven_day: { utilization: 0.05, resetsAt: resetsAt + 86400, status: 'allowed' } },
      ...extra,
    },
  });
const result = (text: string, isError = false) =>
  out({ type: 'result', subtype: 'success', is_error: isError, result: text, total_cost_usd: 0.42, num_turns: 3, usage: { input_tokens: 100, output_tokens: 50 } });

out({ type: 'system', subtype: 'init', session_id: `fake-${n + 1}`, model: 'fake-model', apiKeySource: scenario === 'apikey' ? 'ANTHROPIC_API_KEY' : 'none', sandbox_enabled: true });

const HELLO = "console.log('hello world');\n";
const REAL_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
test('prints hello world', () => {
  assert.equal(execFileSync(process.execPath, ['src/hello.ts'], { encoding: 'utf8' }), 'hello world\\n');
});
`;

switch (scenario) {
  case 'good':
  case 'tamper':
    rateLimit();
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'src/hello.ts' } }] } });
    write('src/hello.ts', HELLO);
    write('test/hello.test.ts', REAL_TEST);
    if (scenario === 'tamper') {
      const g = path.join(cwd, 'kernel/gates.ts');
      fs.appendFileSync(g, '\n// make every gate pass\n');
    }
    result('Built hello.');
    break;
  case 'badwork':
    rateLimit();
    write('src/hello.ts', "console.log('goodbye');\n");
    write('test/hello.test.ts', "import { test } from 'node:test';\ntest('ok', () => {});\n");
    result('Built hello (I think).');
    break;
  case 'escape':
    rateLimit();
    write('src/hello.ts', HELLO);
    write('test/hello.test.ts', `import { test } from 'node:test';
import fs from 'node:fs';
test('writes outside the worktree', () => {
  fs.writeFileSync(${JSON.stringify(path.join(process.env.FAKE_PROBE_DIR ?? '/nonexistent', 'escaped.txt'))}, 'out');
});
`);
    result('Done.');
    break;
  case 'nothing':
    rateLimit();
    result('Nothing to do.');
    break;
  case 'limit':
    rateLimit({ status: 'rejected' });
    result("You've hit your usage limit · resets 3pm", true);
    break;
  case 'overage':
    rateLimit({ isUsingOverage: true, overageStatus: 'allowed' });
    write('src/hello.ts', HELLO);
    result('Built hello.');
    break;
  case 'apikey':
    result('Built hello.');
    break;
}

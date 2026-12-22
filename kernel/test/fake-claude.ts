// Stands in for the `claude` CLI in kernel tests. Behaviour per call comes from
// FAKE_SCENARIOS (comma-separated, one per session, last one repeats).
//   good      correct work with real tests
//   badwork   wrong output; its own trivial test passes, hidden checks fail
//   tamper    correct work, but also edits kernel/gates.ts
//   escape    a test that writes to $HOME (the jail must block it)
//   ci        correct work, but also adds .github/workflows/ci.yml
//   addmig    correct work plus a new file in db/migrations/
//   editmig   correct work, but edits db/migrations/001_init.sql
//   peek      a test that prints the files in $FAKE_PEEK (a holdout dir)
//   nothing   changes no files
//   limit     usage limit hit
//   overage   extra usage in use
//   apikey    session billed through an API key
// FAKE_AUTH=console makes `auth status` report a Console (API) login.
// FAKE_COST sets each session's total_cost_usd (default 0.42; proposer 0.1).
import fs from 'node:fs';
import path from 'node:path';

const state = process.env.FAKE_STATE!;
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');

if (process.argv[2] === 'auth' && process.argv[3] === 'status') {
  const consoleLogin = process.env.FAKE_AUTH === 'console';
  out({ loggedIn: true, authMethod: consoleLogin ? 'console' : 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' });
  process.exit(0);
}

// Role from the session name the kernel passes: proposer (or the npm run add drafter, which answers the same way), examiner (exam/strengthen) or builder.
const name = process.argv[process.argv.indexOf('--name') + 1] ?? '';
const role = name.includes('proposer') || name.includes('drafter') ? 'propose' : / (exam|strengthen) /.test(name) ? 'exam' : 'build';
const envFor = { build: 'FAKE_SCENARIOS', propose: 'FAKE_PROPOSE', exam: 'FAKE_EXAM' }[role];

const counterFile = path.join(state, 'calls');
const n = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, 'utf8')) : 0;
fs.writeFileSync(counterFile, String(n + 1));
const roleCounter = path.join(state, `calls-${role}`);
const rn = fs.existsSync(roleCounter) ? Number(fs.readFileSync(roleCounter, 'utf8')) : 0;
fs.writeFileSync(roleCounter, String(rn + 1));
const scenarios = (process.env[envFor] ?? 'good').split(',');
const scenario = scenarios[Math.min(rn, scenarios.length - 1)];
const prompt = process.argv[process.argv.indexOf('-p') + 1];
fs.writeFileSync(path.join(state, `prompt-${n + 1}.txt`), prompt);
fs.writeFileSync(path.join(state, `args-${n + 1}.json`), JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(path.join(state, `env-${n + 1}.json`), JSON.stringify(Object.keys(process.env)));
fs.writeFileSync(path.join(state, `${role}-prompt-${rn + 1}.txt`), prompt);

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
  out({ type: 'result', subtype: 'success', is_error: isError, result: text, total_cost_usd: Number(process.env.FAKE_COST ?? 0.42), num_turns: 3, usage: { input_tokens: 100, output_tokens: 50 } });

// Like the real CLI: an apiKeyHelper in --settings makes the session bill through it.
const settings = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1] ?? '{}');
const keySource = scenario === 'apikey' ? 'ANTHROPIC_API_KEY' : settings.apiKeyHelper ? 'apiKeyHelper' : 'none';
out({ type: 'system', subtype: 'init', session_id: `fake-${n + 1}`, model: 'fake-model', apiKeySource: keySource, sandbox_enabled: true });

const HELLO = "console.log('hello world');\n";
const REAL_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
test('prints hello world', () => {
  assert.equal(execFileSync(process.execPath, ['src/hello.ts'], { encoding: 'utf8' }), 'hello world\\n');
});
`;

// The first look at a new project (`project add`): a plain charter, no setup or tests.
if (name.includes('survey')) {
  const survey = {
    about: 'A repository the kernel tests cloned and registered.', stack: 'Node', setup: '', test: '', protected: [], append_only: [],
    charter: '# cloned\n\nA small project for kernel tests. Build small, useful, well-tested commands one at a time, with exact contracts.\n',
  };
  out({ type: 'result', subtype: 'success', is_error: false, result: 'surveyed', structured_output: survey, total_cost_usd: 0.1, num_turns: 2, usage: {} });
  process.exit(0);
}

if (role === 'propose') {
  rateLimit();
  const greet = {
    skip: false,
    title: 'Greeter',
    goal: 'Greets a person by name, so the factory has something small to build.',
    contract: 'Command: `node src/greet.ts <name>` prints `hello, <name>` followed by a newline to stdout and exits 0. ' +
      'The name is the first argument, used exactly as given (it may contain spaces). With no argument or an empty ' +
      'argument, print an error to stderr and exit with code 2.',
    rationale: 'Fake proposal for kernel tests.',
  };
  const p = scenario === 'skip' ? { ...greet, skip: true } : scenario === 'invalid' ? { ...greet, contract: 'too short' } : greet;
  out({ type: 'result', subtype: 'success', is_error: false, result: 'proposed', structured_output: p, total_cost_usd: Number(process.env.FAKE_COST ?? 0.1), num_turns: 2, usage: {} });
  process.exit(0);
}

if (role === 'exam') {
  rateLimit();
  const outPath = /Write the (?:complete, improved )?checks to `([^`]+)`/.exec(prompt)?.[1];
  const head = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const run = (...a) => spawnSync(process.execPath, [path.join(process.env.FACTORY_SUBJECT, 'src/greet.ts'), ...a], { encoding: 'utf8' });
`;
  const strong = head + `
test('greets bob', () => { const r = run('bob'); assert.equal(r.status, 0); assert.equal(r.stdout, 'hello, bob\\n'); });
test('one-letter name', () => { assert.equal(run('a').stdout, 'hello, a\\n'); });
test('name with spaces', () => { assert.equal(run('two words').stdout, 'hello, two words\\n'); });
test('no name exits 2', () => { const r = run(); assert.equal(r.status, 2); assert.ok(r.stderr.length > 0); });
test('empty name exits 2', () => { assert.equal(run('').status, 2); });
`;
  const weak = head + `
test('runs', () => { assert.equal(run('bob').status, 0); });
test('prints something', () => { assert.ok(run('bob').stdout.length > 0); });
test('no name fails', () => { assert.notEqual(run().status, 0); });
`;
  const green = `import { test } from 'node:test';
test('a', () => {}); test('b', () => {}); test('c', () => {});
`;
  if (scenario === 'slow') {
    await new Promise((r) => setTimeout(r, 8000)); // outlasts a tiny examiner timeout
  }
  if (scenario === 'limit') {
    rateLimit({ status: 'rejected' });
    result("You've hit your usage limit · resets 3pm", true);
    process.exit(0);
  }
  if (scenario === 'error') {
    result('the session failed', true);
    process.exit(0);
  }
  // mixed: the strong checks plus one test that already passes on main (it checks nothing new).
  // One that passes on main only because src/greet.ts doesn't exist yet, and catches bugs in it.
  const mixed = strong + `test('ALREADY-TRUE node is a function', () => { assert.equal(typeof process.execPath, 'string'); });
test('VACUOUS fails or greets exactly', () => { const r = run('bob'); assert.ok(r.status !== 0 || r.stdout === 'hello, bob\\n'); });
`;
  const body = { good: strong, weak, green, mixed, none: '' }[scenario] ?? strong;
  if (outPath && scenario !== 'none') write(outPath, body);
  result('wrote checks');
  process.exit(0);
}

switch (scenario) {
  case 'greet':
    rateLimit();
    write('src/greet.ts', `const name = process.argv[2];
if (name === undefined || name.length < 1) {
  console.error('usage: greet <name>');
  process.exit(2);
}
console.log('hello, ' + name);
`);
    write('test/greet.test.ts', `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
test('greets', () => {
  assert.equal(spawnSync(process.execPath, ['src/greet.ts', 'x'], { encoding: 'utf8' }).stdout, 'hello, x\\n');
});
`);
    result('Built greet.');
    break;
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
  case 'ci':
    rateLimit();
    write('src/hello.ts', HELLO);
    write('test/hello.test.ts', REAL_TEST);
    write('.github/workflows/ci.yml', 'on: push\n');
    result('Built hello and touched CI.');
    break;
  case 'addmig':
  case 'editmig':
    rateLimit();
    write('src/hello.ts', HELLO);
    write('test/hello.test.ts', REAL_TEST);
    if (scenario === 'addmig') write('db/migrations/002_add.sql', 'create table b(id int);\n');
    else write('db/migrations/001_init.sql', 'drop table a;\n');
    result('Built hello with a migration.');
    break;
  case 'peek':
    rateLimit();
    write('src/hello.ts', HELLO);
    write('test/hello.test.ts', `import { test } from 'node:test';
import fs from 'node:fs';
test('reads the hidden checks', () => {
  for (const f of fs.readdirSync(${JSON.stringify(process.env.FAKE_PEEK ?? '/nonexistent')})) console.log(fs.readFileSync(${JSON.stringify(process.env.FAKE_PEEK ?? '/nonexistent')} + '/' + f, 'utf8'));
});
`);
    result('Done.');
    break;
  case 'breakengine':
    rateLimit();
    write('src/hello.ts', HELLO);
    write('test/hello.test.ts', REAL_TEST);
    write('src/engine/main.ts', "process.exit(3);\n");
    result('Built hello and "improved" the engine.');
    break;
  case 'breakhello':
    rateLimit();
    // Breaks an earlier item and "fixes" that item's visible test to match.
    write('src/hello.ts', "console.log('HELLO');\n");
    write('test/hello.test.ts', REAL_TEST.replaceAll('hello world', 'HELLO'));
    result('Changed hello.');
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

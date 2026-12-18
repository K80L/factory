// Runs builder-written code (tests, CLIs) under a macOS sandbox profile:
// writes only inside the worktree and a scratch dir, no network except localhost.
// Gates run code an agent wrote, so they must never run it unconfined.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, type RunResult } from './proc.ts';

const PROFILE = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(deny file-write*)
(allow file-write*
  (subpath (param "WORK"))
  (subpath (param "TMP"))
  (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr")
  (literal "/dev/tty") (regex #"^/dev/fd/"))
(deny file-read*
  (subpath (string-append (param "HOME") "/.ssh"))
  (subpath (string-append (param "HOME") "/.aws"))
  (subpath (string-append (param "HOME") "/.claude"))
  (subpath (string-append (param "HOME") "/.config"))
  (subpath (string-append (param "HOME") "/Library/Keychains")))
`;

export function makeScratch(prefix = 'factory-gate-'): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export async function runJailed(
  cmd: string,
  args: string[],
  opts: { work: string; scratch: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string },
): Promise<RunResult> {
  if (process.platform !== 'darwin') {
    throw new Error('jail.ts only supports macOS (sandbox-exec). Add a Linux backend (bubblewrap) before running elsewhere.');
  }
  const work = fs.realpathSync(opts.work);
  const profile = path.join(opts.scratch, 'jail.sb');
  fs.writeFileSync(profile, PROFILE);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    TMPDIR: opts.scratch,
    NODE_NO_WARNINGS: '1',
    ...opts.env,
  };
  return run(
    '/usr/bin/sandbox-exec',
    ['-f', profile, '-D', `WORK=${work}`, '-D', `TMP=${opts.scratch}`, '-D', `HOME=${fs.realpathSync(os.homedir())}`, cmd, ...args],
    { cwd: work, env, timeoutMs: opts.timeoutMs, input: opts.input },
  );
}

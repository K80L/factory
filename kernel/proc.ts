// Run a child process with a timeout, optional line-by-line stdout handling,
// and a way for the line handler to stop the process early.
import { spawn } from 'node:child_process';

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  killed: boolean;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  input?: string;
  /** Return false to stop the process. */
  onLine?: (line: string) => boolean | void;
  keepStdout?: boolean; // default true
  maxOutput?: number; // cap on kept stdout/stderr chars, default 2 MB
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const max = opts.maxOutput ?? 2_000_000;
  const keep = opts.keepStdout ?? true;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let buf = '';
    let timedOut = false;
    let killed = false;

    const stop = () => {
      if (killed) return;
      killed = true;
      child.kill('SIGINT'); // lets Claude Code end its turn cleanly
      setTimeout(() => child.kill('SIGTERM'), 5_000).unref();
      setTimeout(() => child.kill('SIGKILL'), 15_000).unref();
    };

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, opts.timeoutMs)
      : undefined;

    const handle = (line: string) => {
      if (!line.trim() || !opts.onLine) return;
      if (opts.onLine(line) === false) stop();
    };

    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      if (keep && stdout.length < max) stdout += d;
      if (opts.onLine) {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          handle(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      if (stderr.length < max) stderr += d;
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (buf) handle(buf);
      resolve({ code, stdout, stderr, timedOut, killed });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}

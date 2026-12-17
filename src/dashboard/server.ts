// Live dashboard for the factory.
// Usage: node src/dashboard/server.ts --db <path> [--port <n>]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { snapshot } from './state.ts';

const USAGE = 'usage: node src/dashboard/server.ts --db <path> [--port <n>]';
export const DEFAULT_PORT = 4400;
export const PAGE = fs.readFileSync(path.join(import.meta.dirname, 'page.html'), 'utf8');

export function parseArgs(args: string[]): { db: string; port: number } {
  let db: string | undefined;
  let port = DEFAULT_PORT;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--db' && flag !== '--port') throw new Error(`unknown argument: ${flag}`);
    const value = args[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (flag === '--db') db = value;
    else {
      if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error(`invalid --port: ${value}`);
      port = Number(value);
    }
  }
  if (db === undefined) throw new Error('--db is required');
  return { db, port };
}

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function reply(status: number, type: string, body: string, extra: Record<string, string> = {}): Reply {
  return { status, headers: { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra }, body };
}

/** Answers one request (no sockets involved, so it can be tested directly). */
export function handle(dbPath: string, method: string, url: string): Reply {
  const pathname = url.split(/[?#]/, 1)[0];
  if (pathname !== '/' && pathname !== '/api/state') return reply(404, 'text/plain; charset=utf-8', 'not found\n');
  if (method !== 'GET' && method !== 'HEAD') return reply(405, 'text/plain; charset=utf-8', 'method not allowed\n', { allow: 'GET, HEAD' });
  if (pathname === '/') return reply(200, 'text/html; charset=utf-8', PAGE);
  try {
    return reply(200, 'application/json; charset=utf-8', snapshot(dbPath));
  } catch (e) {
    return reply(500, 'application/json; charset=utf-8', JSON.stringify({ error: (e as Error).message }));
  }
}

export function createDashboard(dbPath: string): http.Server {
  return http.createServer((req, res) => {
    const r = handle(dbPath, req.method ?? 'GET', req.url ?? '/');
    res.writeHead(r.status, { ...r.headers, 'content-length': Buffer.byteLength(r.body) });
    res.end(req.method === 'HEAD' ? undefined : r.body);
  });
}

function main(args: string[]): void {
  let opts: { db: string; port: number };
  try {
    opts = parseArgs(args);
    if (!fs.statSync(opts.db, { throwIfNoEntry: false })?.isFile()) throw new Error(`database not found: ${opts.db}`);
  } catch (e) {
    process.stderr.write(`dashboard: ${(e as Error).message}\n${USAGE}\n`);
    process.exit(2);
  }
  const server = createDashboard(opts.db);
  server.on('error', (e) => {
    process.stderr.write(`dashboard: ${e.message}\n`);
    process.exit(1);
  });
  server.listen(opts.port, '127.0.0.1', () => {
    process.stdout.write(`listening on http://127.0.0.1:${(server.address() as AddressInfo).port}\n`);
  });
}

if (import.meta.main) main(process.argv.slice(2));

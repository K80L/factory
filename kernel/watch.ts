// Read-only "factory line" page: node kernel/watch.ts [--port 4500]
// Serves an animated view of what the factory is doing, from .factory/factory.db.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { FactoryDb } from './db.ts';
import { loadBacklog } from './backlog.ts';
import { buildLine } from './line.ts';
import { buildItem } from './item.ts';

const PAGE = path.join(config.kernelDir, 'watch.html');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function snapshot(dbPath = config.dbPath): string {
  if (!fs.existsSync(dbPath)) return JSON.stringify({ error: 'no factory database yet: start the factory once with npm run factory' });
  const db = new FactoryDb(dbPath, { readOnly: true });
  try {
    return JSON.stringify(buildLine(db, loadBacklog(config.backlogDir, config.holdoutDir)));
  } finally {
    db.close();
  }
}

export function itemSnapshot(id: string, dbPath = config.dbPath): { status: number; body: string } {
  if (!fs.existsSync(dbPath)) return { status: 404, body: JSON.stringify({ error: 'no factory database yet' }) };
  const db = new FactoryDb(dbPath, { readOnly: true });
  try {
    const detail = buildItem(db, loadBacklog(config.backlogDir, config.holdoutDir), id);
    return detail ? { status: 200, body: JSON.stringify(detail) } : { status: 404, body: JSON.stringify({ error: `no backlog item ${id}` }) };
  } finally {
    db.close();
  }
}

export function createWatch(dbPath = config.dbPath): http.Server {
  return http.createServer((req, res) => {
    const [url, query = ''] = (req.url ?? '/').split('?');
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    };
    if (req.method !== 'GET') return send(405, 'text/plain', 'read-only\n');
    try {
      if (url === '/') return send(200, 'text/html; charset=utf-8', fs.readFileSync(PAGE, 'utf8'));
      if (url === '/api/line') return send(200, 'application/json; charset=utf-8', snapshot(dbPath));
      if (url === '/api/item') {
        const r = itemSnapshot(new URLSearchParams(query).get('id') ?? '', dbPath);
        return send(r.status, 'application/json; charset=utf-8', r.body);
      }
      send(404, 'text/plain', 'not found\n');
    } catch (e) {
      send(500, 'application/json; charset=utf-8', JSON.stringify({ error: (e as Error).message }));
    }
  });
}

if (import.meta.main) {
  const raw = arg('--port') ?? '4500';
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port > 65535) {
    process.stderr.write(`invalid --port: ${raw}\n`);
    process.exit(2);
  }
  const server = createWatch();
  server.on('error', (e) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    const a = server.address() as { port: number };
    process.stdout.write(`factory line at http://127.0.0.1:${a.port}\n`);
  });
}

// A local HTTPS proxy that lets jailed builds reach package registries and
// nothing else. macOS's sandbox can only filter network by address, not by
// host name, so the jail allows localhost only and package managers are pointed
// here (HTTPS_PROXY). Only CONNECT to an allowed host on port 443 is relayed;
// everything else gets 403.
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

export interface Proxy {
  port: number;
  url: string;
  denied: Map<string, number>; // host → refused attempts
  close: () => Promise<void>;
}

export function startProxy(allow: string[], opts: { ports?: number[] } = {}): Promise<Proxy> {
  const ports = new Set(opts.ports ?? [443]);
  const allowed = new Set(allow.map((h) => h.toLowerCase()));
  const denied = new Map<string, number>();
  const sockets = new Set<net.Socket>();
  const server = http.createServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('factory proxy: only HTTPS to package registries is allowed\n');
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  server.on('connect', (req, client: net.Socket, head: Buffer) => {
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '');
    const host = (m?.[1] ?? '').toLowerCase();
    const port = Number(m?.[2] ?? 0);
    client.on('error', () => {});
    if (!m || !ports.has(port) || !allowed.has(host)) {
      denied.set(host || String(req.url), (denied.get(host) ?? 0) + 1);
      client.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    const upstream = net.connect(port, host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      server.unref();
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        denied,
        close: () =>
          new Promise<void>((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
      });
    });
  });
}

const shared = new Map<string, Promise<Proxy>>();

/** One proxy per allow list per kernel process, started on first use. */
export function registryProxy(allow: string[]): Promise<Proxy> {
  const key = [...new Set(allow.map((h) => h.toLowerCase()))].sort().join(',');
  let p = shared.get(key);
  if (!p) {
    p = startProxy(allow);
    shared.set(key, p);
  }
  return p;
}

/** Environment that sends package managers through the proxy. */
export function proxyEnv(p: Proxy): Record<string, string> {
  return {
    HTTPS_PROXY: p.url, https_proxy: p.url,
    HTTP_PROXY: p.url, http_proxy: p.url,
    npm_config_proxy: p.url, npm_config_https_proxy: p.url,
    NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1',
  };
}

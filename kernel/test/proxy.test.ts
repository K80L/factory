import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startProxy } from '../proxy.ts';

/** Sends a CONNECT through the proxy; resolves with the status line and, if relayed, the echo. */
function connect(proxyPort: number, target: string): Promise<{ status: string; echo?: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let buf = '';
    let status = '';
    s.setEncoding('utf8');
    s.on('data', (d: string) => {
      buf += d;
      if (!status && buf.includes('\r\n\r\n')) {
        status = buf.split('\r\n')[0];
        buf = buf.slice(buf.indexOf('\r\n\r\n') + 4);
        if (status.includes('200')) s.write('ping');
        else return s.end();
      }
      if (status.includes('200') && buf.includes('ping')) {
        s.end();
        resolve({ status, echo: buf });
      }
    });
    s.on('end', () => resolve({ status }));
    s.on('error', reject);
  });
}

test('proxy relays CONNECT to allowed hosts and ports only', async () => {
  const echo = net.createServer((c) => c.pipe(c));
  await new Promise<void>((r) => echo.listen(0, '127.0.0.1', () => r()));
  const echoPort = (echo.address() as net.AddressInfo).port;
  const proxy = await startProxy(['127.0.0.1'], { ports: [echoPort] });
  try {
    const ok = await connect(proxy.port, `127.0.0.1:${echoPort}`);
    assert.match(ok.status, /200/);
    assert.equal(ok.echo, 'ping');
    assert.match((await connect(proxy.port, `localhost:${echoPort}`)).status, /403/, 'host not on the list');
    assert.match((await connect(proxy.port, '127.0.0.1:22')).status, /403/, 'port not allowed');
    assert.equal(proxy.denied.get('localhost'), 1);
    const res = await fetch(`http://127.0.0.1:${proxy.port}/http://example.com/`);
    assert.equal(res.status, 403, 'plain HTTP is refused');
  } finally {
    await proxy.close();
    echo.close();
  }
});

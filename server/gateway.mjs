// Public front door for finished apps: <id>.<domain> goes to the service app-<id>.
// It has no secrets and no access to Kubernetes.
import http from 'node:http';
import { env, validId } from './lib.mjs';

const domain = env('APPS_DOMAIN', 'localhost').toLowerCase();

function targetFor(req) {
  const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  if (!host.endsWith(`.${domain}`)) return null;
  const id = host.slice(0, -domain.length - 1);
  return validId(id) ? `app-${id}.appyard-apps` : null;
}

const forward = (req, target) =>
  http.request({
    host: target,
    port: 3000,
    method: req.method,
    path: req.url,
    headers: { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress },
    agent: false, // A connection kept open would still lead to the old version after an update.
  });

const server = http.createServer((req, res) => {
  const target = targetFor(req);
  if (!target) return void res.writeHead(404).end('No app at this address\n');
  const upstream = forward(req, target);
  upstream.on('response', (reply) => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
  });
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end('This app is not running\n');
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  const target = targetFor(req);
  if (!target) return void socket.destroy();
  const upstream = forward(req, target);
  upstream.on('upgrade', (reply, remote, remoteHead) => {
    remote.on('error', () => socket.destroy());
    socket.on('close', () => remote.destroy());
    const lines = [`HTTP/1.1 101 ${reply.statusMessage}`];
    for (let i = 0; i < reply.rawHeaders.length; i += 2) lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    socket.write(remoteHead);
    remote.write(head);
    remote.pipe(socket).pipe(remote);
  });
  upstream.on('response', () => socket.destroy());
  upstream.on('error', () => socket.destroy());
  upstream.end();
});

server.listen(8081, () => console.log(`gateway: *.${domain}`));

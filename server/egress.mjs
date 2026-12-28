// The only way out to the internet for builds and installs.
// It tunnels HTTPS to an allowlist of hosts (the npm registry by default) and refuses the rest.
import http from 'node:http';
import net from 'node:net';
import { env } from './lib.mjs';

const allowed = new Set(env('ALLOWED_HOSTS', 'registry.npmjs.org').split(',').map((h) => h.trim().toLowerCase()));

const server = http.createServer((_req, res) => {
  res.writeHead(403).end('Only HTTPS to allowed hosts\n');
});

server.on('connect', (req, client, head) => {
  client.on('error', () => client.destroy());
  const [host, port] = req.url.toLowerCase().split(':');
  if (!allowed.has(host) || port !== '443') {
    console.log(`refused ${req.url}`);
    client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const upstream = net.connect(443, host, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.write(head);
    upstream.pipe(client).pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
});

server.listen(3128, () => console.log(`egress proxy: ${[...allowed].join(', ')}`));

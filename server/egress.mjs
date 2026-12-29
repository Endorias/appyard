// The only way out to the internet. It tunnels HTTPS to allowed hosts and refuses the rest.
//   port 3128   builds and installs, to a fixed list of hosts (the npm registry by default)
//   port 3129   finished apps, each to the addresses that its owner allowed
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { ask, env } from './lib.mjs';

const buildHosts = new Set(env('ALLOWED_HOSTS', 'registry.npmjs.org').split(',').map((h) => h.trim().toLowerCase()));
const token = env('STUDIO_TOKEN');

// An allowed name can still point at something inside: this computer, the home network or Kubernetes.
const inside = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) inside.addSubnet(address, bits);
const isPublic = ({ address, family }) => family === 4 && !inside.check(address);

/** Each `route` returns the address to connect to, or null to refuse. */
function serve(port, route) {
  const server = http.createServer((_req, res) => {
    res.writeHead(403).end('Only HTTPS to allowed hosts\n');
  });
  server.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy());
    const [host, to] = req.url.toLowerCase().split(':');
    const address = to === '443' ? await route(host, req).catch((error) => void console.error(error.message)) : null;
    if (client.destroyed) return;
    if (!address) {
      console.log(`refused ${req.url}`);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = net.connect(443, address, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
  });
  server.listen(port, () => console.log(`egress proxy: ${port}`));
}

serve(3128, async (host) => (buildHosts.has(host) ? host : null));

serve(3129, async (host, req) => {
  const [id, given] = Buffer.from((req.headers['proxy-authorization'] ?? '').replace(/^Basic /i, ''), 'base64').toString().split(':');
  const answer = await ask('reach', token, { id, token: given, host });
  if (!answer?.allowed) return null;
  // Connects to the address that was checked, so a second lookup cannot give another one.
  return (await lookup(host, { all: true, family: 4 })).find(isPublic)?.address ?? null;
});

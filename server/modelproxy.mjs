// Holds the model API key. The agent container talks to this proxy with a placeholder key,
// so the real key never enters a container where AI-written code runs.
import http from 'node:http';
import https from 'node:https';
import { env } from './lib.mjs';

const key = env('ANTHROPIC_API_KEY');
const base = new URL(env('MODEL_BASE_URL', 'https://api.anthropic.com'));
const client = base.protocol === 'http:' ? http : https;
const allowedPaths = /^\/v1\/(messages(\/count_tokens)?|models(\/[\w.-]+)?)$/;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://proxy');
  if (!allowedPaths.test(url.pathname)) return void res.writeHead(404).end();

  const headers = { ...req.headers, host: base.host, 'x-api-key': key };
  delete headers.authorization;
  const upstream = client.request(
    new URL(base.pathname.replace(/\/$/, '') + url.pathname + url.search, base),
    { method: req.method, headers },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on('error', (error) => {
    console.error(`model request failed: ${error.message}`);
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}).listen(8787, () => console.log(`model proxy: ${base.origin}`));

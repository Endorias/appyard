// Public front door for finished apps: <id>.<domain> goes to the service app-<id>.
// For an app with a password, it asks the studio whether a visitor may in, and shows the password page.
// It has no access to Kubernetes, and its only secret lets it ask the studio that one question.
import http from 'node:http';
import { ask, env, readBody, validId } from './lib.mjs';

const domain = env('APPS_DOMAIN', 'localhost').toLowerCase();

const token = env('STUDIO_TOKEN');

function appFor(req) {
  const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  if (!host.endsWith(`.${domain}`)) return null;
  const id = host.slice(0, -domain.length - 1);
  return validId(id) ? id : null;
}

const passes = (header) => (header ?? '').split(/;\s*/).filter((cookie) => cookie.startsWith('appyard-app='));
const withoutPasses = (header) => header.split(/;\s*/).filter((cookie) => !cookie.startsWith('appyard-app=')).join('; ');

// Apps without a password stay reachable while the studio restarts. All others wait for it.
const open = new Map();
/** 'open', 'enter', 'choose', 'unknown' for no such app, or 'wait' when the studio does not answer. */
async function doorOf(id, req) {
  const cookies = passes(req.headers.cookie).join('; ');
  if (!cookies && open.get(id) > Date.now() - 2000) return 'open';
  try {
    const state = (await ask('door', token, { id, cookies }))?.state ?? 'unknown';
    if (state === 'open' && !cookies) open.set(id, Date.now());
    else if (state !== 'open') open.delete(id);
    return state;
  } catch (error) {
    console.error(`door: ${error.message}`);
    return open.has(id) ? 'open' : 'wait';
  }
}

// An app's page runs in the visitor's browser, outside the container, so the browser has to keep it off the internet.
// The page can do anything with its own app, but it cannot load from or send to another site. Links still work.
const PAGE_RULES = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'self'; base-uri 'self'";
/** Adds the rules to those of the app itself. A browser follows both, so an app cannot loosen them. */
const withRules = (headers) => ({ ...headers, 'content-security-policy': [headers['content-security-policy'], PAGE_RULES].filter(Boolean).join(', ') });

const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function showPage(res, status, { title, text, key, button, problem }) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'referrer-policy': 'same-origin',
  });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>
  :root { color-scheme: light dark; --line: light-dark(#b9c4c0, #46524e); --accent: light-dark(#0b6b50, #5cc9a4); }
  body { max-width: 340px; margin: 18vh auto; padding: 0 20px; background: light-dark(#f4f6f5, #141817); color: light-dark(#17201d, #e6ebe9); font: 18px/1.5 system-ui, sans-serif; }
  h1 { font-size: 26px; margin: 0 0 8px; } label { display: block; margin: 20px 0 6px; font-weight: 600; }
  input, button { box-sizing: border-box; width: 100%; min-height: 48px; padding: 8px 12px; border: 1px solid var(--line); border-radius: 6px; font: inherit; }
  button { margin-top: 12px; border: 0; background: var(--accent); color: light-dark(#fff, #0c1f18); font-weight: 600; cursor: pointer; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; } .bad { color: light-dark(#a8321f, #f09a88); }
</style>
<h1>${title}</h1><p>${text}</p>${problem ? `<p class="bad" role="alert">${escape(problem)}</p>` : ''}
${button ? `<form method="post" action="/.appyard/password">
<label for="password">Password</label><input id="password" name="password" type="password" maxlength="200" required autofocus autocomplete="${key ? 'new-password' : 'current-password'}"${key ? ' minlength="8"' : ''}>
${key ? `<input type="hidden" name="key" value="${escape(key)}">` : ''}<button>${button}</button></form>` : ''}</html>`);
}

const wait = (res) => showPage(res, 503, { title: 'One moment', text: 'Appyard is starting. Reload this page in a minute.' });

function showDoor(res, state, { key, problem, status = 401 } = {}) {
  if (state === 'enter') return showPage(res, status, { title: 'This app has a password', text: 'Enter it to open the app.', button: 'Open the app', problem });
  if (key) return showPage(res, problem ? status : 200, { title: 'Choose a password', text: 'You need it to open this app from now on. Use at least 8 characters, and write it down somewhere safe.', key, button: 'Save and open the app', problem });
  return showPage(res, status, { title: 'This app has no password yet', text: 'To choose one, open the link that Claude gave you. If you lost it, ask Claude for the link to this app.' });
}

/** The password page itself, under an address that no app gets to see. */
async function passwordPage(req, res, id) {
  if (req.method !== 'POST') {
    const state = await doorOf(id, req);
    if (state === 'wait') return wait(res);
    if (state === 'open') return void res.writeHead(303, { location: '/', 'cache-control': 'no-store' }).end();
    return showDoor(res, state, { key: new URL(req.url, 'http://gateway').searchParams.get('key') ?? '' });
  }
  // Another website, or another app, must not fill in this form.
  let from;
  try { from = new URL(req.headers.origin).host; } catch {}
  if (from !== req.headers.host.toLowerCase()) return void res.writeHead(403).end('Forbidden\n');
  const form = new URLSearchParams((await readBody(req, 4096)).toString());
  const typed = { password: form.get('password') ?? '', key: form.get('key') ?? '' };
  const answer = await ask('door', token, { id, typed }).catch((error) => { console.error(`door: ${error.message}`); });
  if (!answer) return wait(res);
  if (answer.problem) return showDoor(res, answer.state, { ...typed, problem: answer.problem });
  res.writeHead(303, {
    location: '/', 'cache-control': 'no-store',
    ...(answer.cookie && { 'set-cookie': `${answer.cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${answer.secure ? '; Secure' : ''}` }),
  }).end();
}

function forward(req, id) {
  const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress };
  // The app has no use for the visitor's pass.
  if (headers.cookie) headers.cookie = withoutPasses(headers.cookie);
  if (!headers.cookie) delete headers.cookie;
  return http.request({
    host: `app-${id}.appyard-apps`,
    port: 3000,
    method: req.method,
    path: req.url,
    headers,
    agent: false, // A connection kept open would still lead to the old version after an update.
  });
}

async function handle(req, res) {
  const id = appFor(req);
  if (!id) return void res.writeHead(404).end('No app at this address\n');
  if (/^\/\.appyard\/password(\?|$)/.test(req.url)) return passwordPage(req, res, id);
  const state = await doorOf(id, req);
  if (state === 'unknown') return void res.writeHead(404).end('No app at this address\n');
  if (state === 'wait') return wait(res);
  if (state !== 'open') return showDoor(res, state);
  if (res.destroyed) return;
  const upstream = forward(req, id);
  upstream.on('response', (reply) => {
    res.writeHead(reply.statusCode, withRules(reply.headers));
    reply.pipe(res);
  });
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end('This app is not running\n');
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!error.status) console.error(error);
    if (res.headersSent) res.destroy();
    else res.writeHead(error.status ?? 500).end();
  });
});

server.on('upgrade', async (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  const id = appFor(req);
  if (!id || await doorOf(id, req) !== 'open' || socket.destroyed) return void socket.destroy();
  const upstream = forward(req, id);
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

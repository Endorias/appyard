// Talks to Appyard's own API, on this computer or on a server.
import http from 'node:http';
import https from 'node:https';
import { localUrl, peek, prepare } from './local.mjs';

// Claude Desktop gives up on a tool call after about a minute, so nothing here waits longer than this.
export const PATIENCE_MS = 40_000;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// An empty setting can arrive as an empty string or as the unreplaced placeholder.
const setting = (value) => (value && !value.startsWith('${') ? value.trim() : '');
const remoteUrl = setting(process.env.APPYARD_URL).replace(/\/+$/, '');
const base = remoteUrl || localUrl;
export const isLocal = !remoteUrl;

/** A message meant for the person or for Claude, not a bug. `waiting` marks one that is not a failure either. */
export class Notice extends Error {
  constructor(message, { waiting = false } = {}) {
    super(message);
    this.waiting = waiting;
  }
}

let cookie;
let ready = false;

async function send(method, path, body) {
  return fetch(`${base}/api/${path}`, {
    method,
    headers: { 'x-appyard': '1', 'content-type': 'application/json', ...(cookie && { cookie }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(PATIENCE_MS),
  });
}

async function signIn(password) {
  const res = await send('POST', 'login', { password });
  if (!res.ok) return false;
  cookie = res.headers.get('set-cookie').split(';')[0];
  return true;
}

async function probe(password) {
  try {
    if (!(await signIn(password))) return null;
    const res = await send('GET', 'status');
    return res.ok ? (await res.json()).version : 'old';
  } catch {
    return null;
  }
}

async function connect(deadline) {
  if (!isLocal) {
    if (!/^https:\/\//.test(remoteUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(remoteUrl)) {
      throw new Notice('The Appyard address in the extension settings must start with https://, because the password is sent to it.');
    }
    let ok;
    try { ok = await signIn(setting(process.env.APPYARD_PASSWORD)); } catch { throw new Notice(`Appyard at ${remoteUrl} does not answer.`); }
    if (!ok) throw new Notice('Appyard did not accept the password in the extension settings.');
    ready = true;
    return;
  }
  for (;;) {
    const state = await prepare(probe);
    if (state.password) break;
    if (state.stop) throw new Notice(state.stop);
    if (Date.now() > deadline) throw new Notice(`${state.wait} Nothing was created or changed yet. Tell the person, then call the same tool again to continue waiting.`, { waiting: true });
    await sleep(2000);
  }
  ready = true;
}

/** Whether the Appyard on this computer runs, without starting anything. */
export async function reachable() {
  if (!(await peek(probe))) return false;
  ready = true;
  return true;
}

/** Calls the API, first getting Appyard running and signing in if needed. */
export async function api(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    if (!ready) await connect(Date.now() + PATIENCE_MS);
    let res;
    try {
      res = await send(method, path, body);
    } catch (error) {
      ready = false;
      // A change that got no answer may still have been made, so only repeat plain reads.
      if (attempt || method !== 'GET') throw new Notice(`Appyard did not answer. Use list_apps to see what happened. (${error.message})`);
      continue;
    }
    if (res.status === 401 && !attempt) {
      ready = false;
      continue;
    }
    const value = await res.json();
    if (!res.ok) throw new Notice(value.error ?? `Appyard answered ${res.status}`);
    return value;
  }
}

/** Opens one page of an app the way a browser would. */
export function visit(url, path, cookie) {
  const address = new URL(path, url);
  if (address.origin !== new URL(url).origin) throw new Notice('Give a path within the app, such as /about');
  // Older macOS versions cannot look up names ending in .localhost, so connect to this computer directly.
  const local = address.hostname.endsWith('.localhost');
  return new Promise((resolve, reject) => {
    const req = (address.protocol === 'https:' ? https : http).get({
      host: local ? '127.0.0.1' : address.hostname,
      port: address.port,
      path: address.pathname + address.search,
      headers: { host: address.host, ...(cookie && { cookie }) },
      timeout: 10_000,
    }, async (res) => {
      let body = '';
      res.setEncoding('utf8');
      try {
        for await (const chunk of res) {
          body += chunk;
          if (body.length > 20_000) { res.destroy(); break; }
        }
      } catch {}
      resolve({ status: res.statusCode, type: res.headers['content-type'] ?? '', body: body.slice(0, 20_000) });
    });
    req.on('timeout', () => req.destroy(new Error('No answer within 10 seconds')));
    req.on('error', reject);
  });
}

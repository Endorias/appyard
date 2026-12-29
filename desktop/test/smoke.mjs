// Tests the packed extension the way Claude Desktop uses it: an empty computer, then a real app.
// SMOKE_HOST can name another internet address to reach, for a computer without internet.
// It sets up Appyard on this computer, so it only runs on throwaway machines: CI=true node test/smoke.mjs FOLDER
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import http from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

assert(process.env.CI, 'Run this only on a throwaway machine');
const extension = resolve(process.argv[2]);

// Claude Desktop passes on only a few variables, and settings left empty arrive as placeholders.
const keep = ['PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SYSTEMROOT', 'SYSTEMDRIVE', 'TEMP', 'USERNAME', 'DOCKER_HOST', 'BUILD_BASE'];
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.includes(name.toUpperCase())));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(extension, 'server/index.mjs')],
  env: { ...env, APPYARD_URL: '${user_config.address}', APPYARD_PASSWORD: '' },
});
const client = new Client({ name: 'smoke-test', version: '1' });
await client.connect(transport);

async function call(name, args = {}) {
  const started = Date.now();
  const { content: [{ text }], isError } = await client.callTool({ name, arguments: args });
  console.log(`> ${name}, ${Math.round((Date.now() - started) / 1000)} s${isError ? ', error' : ''}\n${text.slice(0, 1500)}\n`);
  return { text, isError };
}

const defaults = { internet: [], size: 'small', backups: 'daily', password: false };
const host = process.env.SMOKE_HOST ?? 'registry.npmjs.org';

/** Opens an address of an app like a browser, with its own cookies. */
const browser = () => {
  let cookie = '';
  return (link, { form, origin } = {}) => new Promise((done, fail) => {
    const url = new URL(link);
    const req = http.request({
      host: '127.0.0.1', port: url.port, path: url.pathname + url.search, method: form ? 'POST' : 'GET',
      headers: { host: url.host, ...(cookie && { cookie }), ...(form && { 'content-type': 'application/x-www-form-urlencoded', origin: origin ?? url.origin }) },
    }, async (res) => {
      let body = '';
      for await (const chunk of res) body += chunk;
      cookie = res.headers['set-cookie']?.[0].split(';')[0] ?? cookie;
      done({ status: res.statusCode, body, rules: res.headers['content-security-policy'] });
    });
    req.on('error', fail);
    req.end(form && String(new URLSearchParams(form)));
  });
};

const internetApp = `
const http = require('node:http');
const https = require('node:https');
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const byModule = (host) => new Promise((done) => https.get('https://' + host, (res) => { res.resume(); done(res.statusCode); }).on('error', () => done('refused')));
const byFetch = (host) => fetch('https://' + host).then((res) => res.status, () => 'refused');
http.createServer(async (req, res) => {
  if (req.url === '/zone') return res.end('zone ' + Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (req.url === '/limit') return res.end('memory ' + process.constrainedMemory());
  if (req.url === '/cookie') return res.end('cookie: ' + (req.headers.cookie ?? 'none'));
  const [, how, host] = req.url.split('/');
  res.setHeader('content-security-policy', 'img-src *');
  res.end(how ? 'result ' + await (how === 'fetch' ? byFetch : byModule)(host) : 'secret page');
}).listen(process.env.PORT);
`;

const appSource = (label) => `
const http = require('node:http');
const net = require('node:net');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.env.DATA_DIR + '/list.db');
db.exec('create table if not exists items (name text)');
const reach = (host, port) => new Promise((done) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  socket.on('connect', () => { socket.destroy(); done('REACHED'); });
  socket.on('error', () => done('blocked'));
  socket.on('timeout', () => { socket.destroy(); done('blocked'); });
});
http.createServer(async (req, res) => {
  if (req.url === '/add') db.exec("insert into items values ('milk')");
  if (req.url === '/reach') return res.end('internet ' + await reach('1.1.1.1', 443) + ', kubernetes ' + await reach('10.43.0.1', 443));
  res.end('${label} ' + db.prepare('select count(*) as n from items').get().n + ' items');
}).listen(process.env.PORT);
`;

try {
  let apps;
  for (let attempt = 0; attempt < 25; attempt++) {
    apps = await call('list_apps');
    assert(!apps.isError, 'setup failed');
    if (apps.text === 'There are no apps yet.') break;
  }
  assert.equal(apps.text, 'There are no apps yet.');

  assert.match((await call('setup_questions')).text, /password[^]*\(default\)/);
  const created = await call('create_app', { title: 'Shopping list', files: [{ path: 'server.js', content: appSource('first') }], settings: defaults });
  const app_id = created.text.match(/\(id ([a-z0-9-]+)\)/)[1];
  let page;
  for (let attempt = 0; attempt < 5 && !/first 1 items/.test(page?.text); attempt++) page = await call('check_app', { app_id, path: '/add' });
  assert.match(page.text, /first 1 items/);
  assert.match((await call('check_app', { app_id, path: '/reach' })).text, /internet blocked, kubernetes blocked/);

  const broken = await call('change_app', { app_id, summary: 'Break it', files: [{ path: 'server.js', content: 'throw new Error("broken")' }] });
  assert.match(broken.text, /previous version is still running/);
  await call('change_app', { app_id, summary: 'Fix it', files: [{ path: 'server.js', content: appSource('second') }] });
  assert.match((await call('check_app', { app_id })).text, /second 1 items/);

  // Every change made a backup by itself, with the data people had entered.
  const { text: saved } = await call('back_up_app', { app_id });
  const oneItem = saved.match(/backup "([^"]+)"/)[1];
  assert.match((await call('list_backups', { app_id })).text, /Before the change|First version/);
  assert((await readdir(join(homedir(), 'Appyard backups', app_id))).includes(`${oneItem}.tar.gz`));
  assert.match((await call('check_app', { app_id, path: '/add' })).text, /second 2 items/);
  const goBack = async (backup) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { text } = await call('restore_app', { app_id, backup });
      if (!/continue waiting/.test(text)) break;
    }
    return (await call('check_app', { app_id })).text;
  };
  assert.match(await goBack(oneItem), /second 1 items/);

  const deleted = await call('delete_app', { app_id });
  assert.match(deleted.text, /are deleted/);
  assert.match((await call('list_apps')).text, /There are no apps yet/);
  assert.match((await call('list_backups')).text, /no longer in Appyard:/);
  assert.match(await goBack(deleted.text.match(/last backup is "([^"]+)"/)[1]), /second 1 items/);
  assert.match((await call('change_app', { app_id, summary: 'Third', files: [{ path: 'server.js', content: appSource('third') }] })).text, /is running/);
  assert.match((await call('check_app', { app_id })).text, /third 1 items/);
  await call('delete_app', { app_id });

  // The settings: a password chosen in the browser, only the allowed internet address, and more memory.
  const safe = await call('create_app', { title: 'Safe', files: [{ path: 'server.js', content: internetApp }], settings: { ...defaults, internet: [host], size: 'medium', password: true } });
  const link = safe.text.match(/http\S+/)[0];
  const id = safe.text.match(/\(id ([a-z0-9-]+)\)/)[1];
  const check = async (path) => {
    for (let attempt = 0; ; attempt++) {
      const { text } = await call('check_app', { app_id: id, path });
      if (attempt === 5 || !/still starting/.test(text)) return text;
    }
  };
  assert.match(await check('/'), /secret page/);
  for (const how of ['fetch', 'module']) {
    assert.match(await check(`/${how}/${host}`), /result [2-4]\d\d/);
    assert.match(await check(`/${how}/example.org`), /result refused/);
  }
  assert.match(await check('/limit'), /memory 536870912/);
  assert((await check('/zone')).includes(`zone ${process.env.SMOKE_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone}\n`));
  const home = new URL('/', link).href;
  const form = new URL('/.appyard/password', link).href;
  const key = new URL(link).searchParams.get('key');
  const [owner, stranger] = [browser(), browser()];
  assert.equal((await stranger(home)).status, 401);
  assert.equal((await stranger(form, { form: { password: 'stranger1' } })).status, 401);
  assert.equal((await stranger(form, { form: { password: 'stranger1', key }, origin: 'http://other.localhost:8081' })).status, 403);
  assert.match((await owner(link)).body, /Choose a password/);
  assert.equal((await owner(form, { form: { password: 'short', key } })).status, 401);
  assert.equal((await owner(form, { form: { password: 'long enough', key } })).status, 303);
  const opened = await owner(home);
  assert.match(opened.body, /secret page/);
  // The browser follows both rules, so the app cannot loosen the one that keeps its pages off the internet.
  assert.match(opened.rules, /^img-src \*, default-src 'self' /);
  assert.match((await owner(new URL('/cookie', link).href)).body, /cookie: none/);
  assert.equal((await stranger(form, { form: { password: 'stranger1', key } })).status, 401);
  assert.doesNotMatch((await stranger(home)).body, /secret page/);
  assert.equal((await stranger(form, { form: { password: 'long enough' } })).status, 303);
  assert.match((await stranger(home)).body, /secret page/);
  assert.doesNotMatch((await call('list_apps')).text, /key=/);

  // A backup brings back the settings too, and a new password signs everyone out.
  const gone = (await call('delete_app', { app_id: id })).text.match(/last backup is "([^"]+)"/)[1];
  const back = await call('restore_app', { app_id: id, backup: gone });
  assert.match(back.text, /password\?key=/);
  assert.equal((await owner(home)).status, 401);
  assert.match((await call('list_apps')).text, new RegExp(`internet only to ${host}; size medium; daily backups; asks for a password`));
  assert.match((await call('change_app_settings', { app_id: id, internet: [], password: false })).text, /no internet; size medium; daily backups; no password/);
  assert.match(await check(`/fetch/${host}`), /result refused/);
  assert.match((await owner(home)).body, /secret page/);
  await call('delete_app', { app_id: id });
  console.log('Everything works.');
} finally {
  await client.close();
}

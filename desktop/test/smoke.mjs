// Tests the packed extension the way Claude Desktop uses it: an empty computer, then a real app.
// It sets up Appyard on this computer, so it only runs on throwaway machines: CI=true node test/smoke.mjs FOLDER
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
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

  const created = await call('create_app', { title: 'Shopping list', files: [{ path: 'server.js', content: appSource('first') }] });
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
  console.log('Everything works.');
} finally {
  await client.close();
}

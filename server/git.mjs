// Git over HTTP, one repository per app. Each token opens one repository, for reading or for writing.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { commitFiles, readFiles, restoreCommit } from './files.mjs';
import { env, gitToken, readJson, sameSecret, sendJson, SOURCE_LIMIT, validId } from './lib.mjs';

const root = env('GIT_ROOT', '/data');
const secret = env('GIT_SECRET');
const internal = env('INTERNAL_TOKEN');

function openRepository(id) {
  const path = `${root}/${id}.git`;
  if (existsSync(path)) return;
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path]);
  const settings = {
    'http.receivepack': 'true',
    'receive.maxInputSize': '100m',
    'receive.fsckObjects': 'true',
    // The pipeline asks for one exact commit.
    'uploadpack.allowReachableSHA1InWant': 'true',
    // Earlier versions stay available even if the agent makes a mess.
    'receive.denyNonFastForwards': 'true',
    'receive.denyDeletes': 'true',
  };
  for (const [key, value] of Object.entries(settings)) execFileSync('git', ['-C', path, 'config', key, value]);
}

function serve(req, res, url) {
  const child = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH,
      INTERNAL_TOKEN: internal,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      REMOTE_USER: 'appyard',
      REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
      GIT_PROTOCOL: req.headers['git-protocol'] ?? '',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  child.on('error', () => res.destroy());
  child.stdin.on('error', () => {});
  res.on('close', () => child.kill());
  req.pipe(child.stdin);

  // The backend answers in CGI form: headers, a blank line, then the body.
  let head = Buffer.alloc(0);
  const onData = (chunk) => {
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0) return;
    child.stdout.off('data', onData);
    let status = 200;
    for (const line of head.subarray(0, end).toString().split('\r\n')) {
      const [name, value] = [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()];
      if (name.toLowerCase() === 'status') status = parseInt(value, 10);
      else res.setHeader(name, value);
    }
    res.writeHead(status);
    res.write(head.subarray(end + 4));
    child.stdout.pipe(res);
  };
  child.stdout.on('data', onData);
  child.stdout.on('end', () => { if (!res.headersSent) res.writeHead(500).end(); });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://git');
    const [, repository, ...rest] = url.pathname.split('/');
    const id = repository.replace(/\.git$/, '');
    if (!validId(id)) return void res.writeHead(404).end();

    // For the studio: delete a repository, read and change files without a Git client, or go back to a commit.
    if (!rest.length) {
      if (!sameSecret(req.headers.authorization, `Bearer ${internal}`)) return void res.writeHead(401).end();
      const path = `${root}/${id}.git`;
      if (req.method === 'DELETE') {
        await rm(path, { recursive: true, force: true });
        return sendJson(res, 200, {});
      }
      if (req.method === 'POST') {
        const change = await readJson(req, SOURCE_LIMIT);
        openRepository(id);
        if (change.restore) {
          return sendJson(res, 200, await restoreCommit(path, { commit: change.restore, message: change.message, bundle: `${root}/restore-${id}.bundle` }));
        }
        return sendJson(res, 200, await commitFiles(path, change));
      }
      if (req.method === 'GET') return sendJson(res, 200, existsSync(path) ? await readFiles(path) : { files: [], skipped: [] });
      return void res.writeHead(405).end();
    }

    const writing = url.pathname.endsWith('/git-receive-pack') || url.searchParams.get('service') === 'git-receive-pack';
    const given = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':')[1];
    const allowed = sameSecret(given, gitToken(secret, 'write', id)) || (!writing && sameSecret(given, gitToken(secret, 'read', id)));
    if (!allowed) return void res.writeHead(401, { 'www-authenticate': 'Basic realm="appyard"' }).end();
    if (!/^\/[a-z0-9-]+\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.test(url.pathname)) return void res.writeHead(404).end();
    openRepository(id);
    serve(req, res, url);
  } catch (error) {
    if (!error.status) console.error(error);
    if (res.headersSent) res.destroy();
    else sendJson(res, error.status ?? 500, { error: error.status ? error.message : 'Git failed' });
  }
}).listen(8080, () => console.log('git: ready'));

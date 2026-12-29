// The page people use, and the steps from prompt to running app:
// agent pod -> git push -> pipeline pod -> image in the registry -> app pod.
// It can manage pods in two namespaces only, and never sees the model API key.
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { env, internetToken, partToken, readJson, sameSecret, sendJson, SOURCE_LIMIT, validId } from './lib.mjs';
import { appOutput, cancelAgent, clearForRestore, isStopped, listApps, prepareStopped, release, removeApp, runAgent, runPipeline, samePod, setRunning, setTimeZone } from './deploy.mjs';
import { answerDoor, choose, door, mayReach, passFor, resetPassword, settingsOf, setupPath } from './settings.mjs';
import { sleep } from './kube.mjs';

const password = env('STUDIO_PASSWORD');
const internal = env('INTERNAL_TOKEN');
const appUrl = env('APP_URL', 'http://{id}.localhost:8081');
const stateFile = env('STATE_FILE', '/data/state.json');
const maxBuilds = Number(env('MAX_BUILDS', '2'));
const secure = process.env.SECURE_COOKIES === 'true';
const cookieName = secure ? '__Host-appyard' : 'appyard';
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// Without a model API key there is no agent here, and apps come from Claude Desktop instead.
const agent = process.env.AGENT_ENABLED === 'true';
const REPAIRS = 2;
const MAX_LOG = 400;

// ---- state ----

let projects = {};
try {
  projects = JSON.parse(readFileSync(stateFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
for (const project of Object.values(projects)) {
  if (['queued', 'building', 'deploying', 'restoring'].includes(project.status)) {
    project.status = 'failed';
    project.log.push({ kind: 'error', text: 'Interrupted by a restart. Send your request again.' });
  }
}

let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    await writeFile(`${stateFile}.tmp`, JSON.stringify(projects));
    await rename(`${stateFile}.tmp`, stateFile);
  }).catch((error) => console.error(`Could not save: ${error.message}`));
  return saving;
}

function log(project, kind, text) {
  project.log.push({ kind, text: String(text).slice(0, 4000) });
  if (project.log.length > MAX_LOG) project.log.splice(0, project.log.length - MAX_LOG);
}

// ---- prompt to app ----

let active = 0;
const waiting = [];
async function takeSlot() {
  if (active >= maxBuilds) await new Promise((resolve) => waiting.push(resolve));
  else active++;
}
function freeSlot() {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

const toolLabels = { Write: 'Writing', Edit: 'Editing', Read: 'Reading', Bash: 'Running' };

function logAgentEvent(project, event) {
  if (event.type === 'assistant') {
    for (const part of event.message?.content ?? []) {
      if (part.type === 'text' && part.text.trim()) log(project, 'agent', part.text.trim());
      if (part.type === 'tool_use') {
        const detail = part.input?.file_path?.replace('/home/node/app/', '') ?? part.input?.description ?? part.input?.command ?? '';
        log(project, 'step', `${toolLabels[part.name] ?? part.name} ${detail}`.trim());
      }
    }
  }
  if (event.type === 'result' && event.is_error) log(project, 'error', event.result ?? 'The agent stopped with an error');
}

/** The agent's progress is JSON and already in the log. What is left are error messages. */
const plainLines = (output) => output.split('\n').filter((line) => line && !line.startsWith('{')).slice(-10).join('\n');

/** Packages the pushed commit and runs it. Returns the output if that does not work. */
async function runCommit(project, commit) {
  project.status = 'deploying';
  log(project, 'step', `Packaging version ${commit.slice(0, 7)} as an image`);
  const packaged = await runPipeline(project.id, commit);
  if (!packaged.ok) return [packaged.reason, packaged.output].filter(Boolean).join('\n') || 'Packaging failed';
  log(project, 'step', 'Starting the app in its own pod');
  const settings = settingsOf(project);
  const released = await release(project.id, { commit, settings }, project.commit && { commit: project.commit, settings });
  if (!released.ok) return released.output;
  project.commit = commit;
  return null;
}

/** Does the work for one request while holding a build slot, and records how it ended. */
async function track(project, work) {
  await takeSlot();
  try {
    if (project.cancelled) throw new Error('Cancelled');
    log(project, 'done', await work());
    project.status = 'ready';
  } catch (error) {
    project.status = 'failed';
    log(project, 'error', project.cancelled ? 'Cancelled' : error.message);
  } finally {
    freeSlot();
    save();
  }
}

const deliver = (project, request) => track(project, async () => {
  let prompt = request;
  for (let attempt = 0; ; attempt++) {
    project.status = 'building';
    project.pushed = null;
    save();
    const agent = await runAgent(project.id, prompt, (line) => {
      try { logAgentEvent(project, JSON.parse(line)); } catch {}
    });
    if (project.cancelled) throw new Error('Cancelled');
    if (!agent.ok) throw new Error([agent.reason || 'The agent stopped before it finished', plainLines(agent.output)].filter(Boolean).join('\n'));
    if (!project.pushed) {
      if (attempt) throw new Error('The agent could not fix the app');
      return 'Finished without changing the app';
    }
    const problem = await runCommit(project, project.pushed);
    if (!problem) return 'Your app is running';
    if (attempt >= REPAIRS) throw new Error(`The app did not start:\n${problem}`);
    log(project, 'step', 'The app did not start, so the agent is fixing it');
    prompt = `The app failed to start after deployment. Find the cause and fix it. Output:\n\n${problem}`;
  }
});

const deployCommit = (project, commit) => track(project, async () => {
  const problem = await runCommit(project, commit);
  if (problem) throw new Error(`The app did not start:\n${problem}`);
  return 'Your app is running';
});

/** Changes what was chosen for an app. Only the size and turning internet on or off take a restart. */
async function changeSettings(project, { newPassword, ...given }) {
  const before = settingsOf(project);
  const settings = choose(before, given);
  if (newPassword && !settings.password) throw Object.assign(new Error('This app has no password'), { status: 400 });
  // First, so that an app never runs without the password that was just asked for.
  if (settings.password && (newPassword || !before.password)) resetPassword(project);
  if (!settings.password) delete project.lock;
  project.settings = settings;
  log(project, 'user', 'Changed the settings');
  // After a change that was cut off, the app may still run the old way.
  if (!project.commit || (samePod(before, settings) && project.status !== 'failed')) return void await save();

  const version = { commit: project.commit, settings };
  project.status = 'queued';
  project.cancelled = false;
  await save();
  track(project, async () => {
    if (await isStopped(project.id)) {
      await prepareStopped(project.id, version);
      return 'The settings are changed. The app is still stopped';
    }
    project.status = 'deploying';
    const released = await release(project.id, version, { commit: project.commit, settings: before });
    if (released.ok) return 'Your app is running';
    project.settings = { ...settings, size: before.size, internet: before.internet };
    throw new Error(`The app did not start with the new settings, so its old size and internet access are back:\n${released.output}`);
  });
}

/** Called for every git push. During a build the build picks it up; otherwise the push starts the pipeline. */
function pushed({ id, commit }) {
  const project = validId(id) && Object.hasOwn(projects, id) ? projects[id] : null;
  if (!project || !/^[0-9a-f]{40}$/.test(commit)) return false;
  project.pushed = commit;
  if (!isBusy(project)) {
    project.status = 'queued';
    project.cancelled = false;
    deployCommit(project, commit);
  }
  return true;
}

/** Starts apps that should be here but are not, such as after moving to a new server. No agent is involved. */
async function restoreMissingApps() {
  const wanted = Object.values(projects).filter((p) => p.commit);
  if (!wanted.length) return;
  const base = await fetch('http://registry:5000/v2/base/tags/list');
  if (!base.ok) throw new Error('the base image is not in the registry yet');
  const present = await listApps();
  for (const project of wanted) {
    if (present[project.id] || isBusy(project)) continue;
    const { commit } = project;
    delete project.commit;
    project.status = 'queued';
    project.cancelled = false;
    deployCommit(project, commit).then(() => { project.commit ??= commit; save(); });
  }
}

function submit(project, prompt) {
  project.status = 'queued';
  project.cancelled = false;
  log(project, 'user', prompt);
  deliver(project, prompt);
}

const isBusy = (project) => ['queued', 'building', 'deploying', 'restoring'].includes(project.status);

function newId(prompt) {
  const words = prompt.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, '').split(/\s+/)
    .filter((w) => w && !['a', 'an', 'the', 'me', 'my', 'build', 'make', 'create', 'app', 'application', 'for', 'with', 'that', 'please'].includes(w));
  const slug = words.slice(0, 3).join('-').slice(0, 24).replace(/-+$/, '') || 'app';
  return `${slug}-${randomBytes(4).toString('hex')}`;
}

// ---- sign-in ----

const sessions = new Map();
const SESSION_MS = 7 * 24 * 3600_000;
let failures = [];

function signedIn(req) {
  const id = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  return sessions.get(id) > Date.now();
}

async function signIn(req, res) {
  failures = failures.filter((time) => time > Date.now() - 60_000);
  if (failures.length >= 10) return sendJson(res, 429, { error: 'Too many attempts. Wait a minute.' });
  if (!sameSecret((await readJson(req)).password, password)) {
    failures.push(Date.now());
    return sendJson(res, 401, { error: 'That password is not right' });
  }
  const id = randomUUID();
  sessions.set(id, Date.now() + SESSION_MS);
  sendJson(res, 200, {}, {
    'set-cookie': `${cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`,
  });
}

// ---- API ----

const summary = (project) => ({
  id: project.id,
  title: project.title,
  status: project.status,
  deployed: !!project.commit,
  commit: project.commit,
  // Until the password is chosen, the link leads to the page for that.
  url: appUrl.replace('{id}', project.id) + setupPath(project),
  settings: settingsOf(project),
  ...(project.status === 'failed' && { problem: project.log.findLast((line) => line.kind === 'error')?.text }),
});

async function git(method, id, body) {
  const res = await fetch(`http://git:8080/${id}.git`, {
    method,
    headers: { authorization: `Bearer ${internal}` },
    body: body && JSON.stringify(body),
  });
  const value = await res.json();
  if (!res.ok) throw Object.assign(new Error(value.error ?? 'Git failed'), { status: res.status });
  return value;
}

function newProject(title, from, given) {
  const project = { id: newId(from), title, status: 'queued', log: [], settings: choose({}, given) };
  if (project.settings.password) resetPassword(project);
  projects[project.id] = project;
  return project;
}

/** Takes finished files from Claude Desktop, commits them, and runs that commit. */
async function saveFiles(project, { files, deleted, note }) {
  const before = project.status;
  project.status = 'queued'; // Holds the project while the commit is made.
  project.cancelled = false;
  let commit;
  try {
    ({ commit } = await git('POST', project.id, { files, deleted, message: note }));
  } catch (error) {
    project.status = before;
    throw error;
  }
  log(project, 'user', note);
  if (commit === project.commit) {
    project.status = 'ready';
    log(project, 'done', 'Nothing changed');
    save();
  } else deployCommit(project, commit);
}

/** First half of putting back a backup: stops the app, or makes room for one that was deleted. */
async function beginRestore(id, { title, settings }) {
  let project = Object.hasOwn(projects, id) ? projects[id] : null;
  if (!project) {
    // A deleted app gets back what was chosen for it. Its password is not in the backup, so that is chosen again.
    project = { id, title: shortText(title, id).slice(0, 80), log: [], settings: choose({}, settings) };
    if (project.settings.password) resetPassword(project);
  }
  // A restore that was cut off can be started again.
  if (isBusy(project) && project.status !== 'restoring') throw Object.assign(new Error('This app is still being built'), { status: 409 });
  project.status = 'restoring';
  projects[id] = project;
  await save();
  await clearForRestore(id);
  return project;
}

/** Second half: the data is in place, so run the code that belongs to it. */
async function finishRestore(project, { commit, note, problem }) {
  if (project.status !== 'restoring') throw Object.assign(new Error('This app is not being restored'), { status: 409 });
  project.cancelled = false;
  if (problem) {
    log(project, 'error', `Restoring did not work: ${shortText(problem, '')}`);
    if (project.commit) {
      project.status = 'queued';
      deployCommit(project, project.commit);
    } else {
      project.status = 'failed';
      save();
    }
    return;
  }
  const restored = await git('POST', project.id, { restore: commit, message: note });
  log(project, 'user', note);
  // The version that ran before does not belong to this data, so it is not kept as a fallback.
  delete project.commit;
  project.status = 'queued';
  deployCommit(project, restored.commit);
}

const shortText = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback).slice(0, 2000);

function checkPrompt(prompt) {
  if (!agent) throw Object.assign(new Error('No API key is set, so describe your app in Claude Desktop instead'), { status: 400 });
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20_000) {
    throw Object.assign(new Error('Describe what you want in up to 20,000 characters'), { status: 400 });
  }
  return prompt.trim();
}

async function api(req, res, [resource, id, action]) {
  if (resource === 'status') return sendJson(res, 200, { version, agent });
  if (resource !== 'projects') return sendJson(res, 404, { error: 'Not found' });
  if (!id) {
    if (req.method === 'GET') return sendJson(res, 200, Object.values(projects).reverse().map(summary));
    if (req.method === 'POST') {
      const body = await readJson(req, SOURCE_LIMIT);
      let project;
      if (body.files) {
        const title = shortText(body.title, 'New app').split('\n')[0].slice(0, 80);
        project = newProject(title, title, body.settings);
        try {
          await saveFiles(project, { ...body, note: shortText(body.note, title) });
        } catch (error) {
          delete projects[project.id];
          throw error;
        }
      } else {
        const prompt = checkPrompt(body.prompt);
        project = newProject(prompt.split('\n')[0].slice(0, 80), prompt);
        submit(project, prompt);
      }
      return sendJson(res, 201, summary(project));
    }
  }
  if (id === 'usage' && req.method === 'GET') return sendJson(res, 200, await listApps());

  if (action === 'restore' && req.method === 'POST' && validId(id)) {
    return sendJson(res, 200, summary(await beginRestore(id, await readJson(req))));
  }
  const project = validId(id) && Object.hasOwn(projects, id) ? projects[id] : null;
  if (!project) return sendJson(res, 404, { error: 'Not found' });
  const route = `${req.method} ${action ?? ''}`;
  if (route === 'GET ') return sendJson(res, 200, { ...summary(project), log: project.log });
  if (route === 'GET files') return sendJson(res, 200, await git('GET', id));
  if (route === 'GET logs') return sendJson(res, 200, { logs: await appOutput(id) });
  // Lets Claude look at an app that asks for a password, for a minute.
  if (route === 'POST pass') return sendJson(res, 200, { cookie: project.lock ? passFor(project, 60) : '' });
  if (route === 'POST cancel') {
    project.cancelled = true;
    await cancelAgent(id);
    return sendJson(res, 200, {});
  }

  if (route === 'POST restored') {
    const body = await readJson(req);
    await finishRestore(project, { ...body, note: shortText(body.note, 'Restored a backup') });
    return sendJson(res, 200, summary(project));
  }

  if (isBusy(project)) {
    return sendJson(res, 409, { error: project.status === 'restoring' ? 'A backup of this app is being put back. If that was cut off, restore it again' : 'This app is still being built' });
  }
  if (route === 'POST messages') {
    submit(project, checkPrompt((await readJson(req)).prompt));
    return sendJson(res, 200, summary(project));
  }
  if (route === 'POST files') {
    const body = await readJson(req, SOURCE_LIMIT);
    if (isBusy(project)) return sendJson(res, 409, { error: 'This app is still being built' });
    await saveFiles(project, { ...body, note: shortText(body.note, 'Changed') });
    return sendJson(res, 200, summary(project));
  }
  if (route === 'POST settings') {
    const body = await readJson(req);
    if (isBusy(project)) return sendJson(res, 409, { error: 'This app is still being built' });
    await changeSettings(project, body);
    return sendJson(res, 200, summary(project));
  }
  if (route === 'POST start' || route === 'POST stop') {
    await setRunning(id, action === 'start');
    return sendJson(res, 200, {});
  }
  if (route === 'DELETE ') {
    await removeApp(id);
    await git('DELETE', id);
    delete projects[id];
    await save();
    return sendJson(res, 200, {});
  }
  sendJson(res, 404, { error: 'Not found' });
}

const page = await readFile(new URL('./studio.html', import.meta.url));

http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://studio');
    if (pathname === '/' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      });
      return res.end(page);
    }
    if (!pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    // A page on another origin, such as a generated app, cannot send this header.
    if (req.method !== 'GET' && req.headers['x-appyard'] !== '1') return sendJson(res, 403, { error: 'Forbidden' });
    if (pathname === '/api/login' && req.method === 'POST') return await signIn(req, res);
    if (!signedIn(req)) return sendJson(res, 401, { error: 'Sign in first' });
    await api(req, res, pathname.slice('/api/'.length).split('/'));
  } catch (error) {
    if (!error.status) console.error(error);
    if (res.headersSent) res.destroy();
    else sendJson(res, error.status ?? 502, { error: error.message });
  }
}).listen(8080, () => console.log('studio: ready'));

// Only Appyard's own parts can reach this port, and each can ask only its own question.
const questions = {
  '/pushed': { token: internal, answer: (body) => (pushed(body) ? {} : null) },
  '/door': {
    token: partToken(internal, 'gateway'),
    async answer({ id, cookies, typed }) {
      const project = validId(id) && Object.hasOwn(projects, id) ? projects[id] : null;
      if (!project) return null;
      if (!typed) return { state: door(project, cookies) };
      const { changed, ...result } = await answerDoor(project, typed);
      if (changed) await save();
      return { ...result, secure, state: door(project, cookies) };
    },
  },
  '/reach': {
    token: partToken(internal, 'egress'),
    answer({ id, token, host }) {
      const project = validId(id) && Object.hasOwn(projects, id) ? projects[id] : null;
      return { allowed: !!project && sameSecret(token, internetToken(internal, id)) && mayReach(project, host) };
    },
  },
};
http.createServer(async (req, res) => {
  try {
    const question = Object.hasOwn(questions, req.url) ? questions[req.url] : null;
    if (!question || !sameSecret(req.headers.authorization, `Bearer ${question.token}`)) return sendJson(res, 401, {});
    const answer = await question.answer(await readJson(req));
    sendJson(res, answer ? 200 : 404, answer ?? {});
  } catch (error) {
    sendJson(res, error.status ?? 500, {});
  }
}).listen(8090);

for (;;) {
  try {
    await restoreMissingApps();
    for (const { id } of Object.values(projects)) await setTimeZone(id);
    break;
  } catch (error) {
    console.log(`Not restoring apps yet: ${error.message}`);
    await sleep(3000);
  }
}

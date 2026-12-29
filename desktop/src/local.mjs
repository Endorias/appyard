// Finds, starts and sets up Appyard on this computer, so that nobody has to open a terminal.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docker as runDocker, dockerEnv, portProblem, readSettings, serverBuild, setup } from '../../install/setup.mjs';

const home = join(homedir(), '.appyard');
const source = fileURLToPath(new URL('../appyard', import.meta.url));
const progressFile = join(home, 'setup.json');
export const version = JSON.parse(readFileSync(join(source, 'server/package.json'), 'utf8')).version;
// Not "localhost", which can also lead to another program that listens on the IPv6 address.
export const localUrl = 'http://127.0.0.1:8080';

export const env = dockerEnv();
const docker = (args, options) => runDocker(args, { env, timeout: 20_000, ...options });

// Claude Desktop can start this extension more than once, so the progress is shared through a file.
const report = (progress) => writeFileSync(progressFile, JSON.stringify({ ...progress, at: Date.now() }), { mode: 0o600 });
const progress = () => { try { return JSON.parse(readFileSync(progressFile, 'utf8')); } catch { return {}; } };
const setupRunning = () => { const { step, at } = progress(); return !!step && Date.now() - at < 15_000; };

/** Compares versions such as 0.10.0 and 0.9.2. */
const older = (a, b) => (a ?? '0').localeCompare(b, 'en', { numeric: true }) < 0;

/** Runs in the background. It stops if Claude Desktop closes; the next request then starts it again. */
async function startSetup() {
  await mkdir(home, { recursive: true, mode: 0o700 });
  let step = 'Starting';
  report({ step });
  const heartbeat = setInterval(() => report({ step }), 5000);
  cp(source, home, { recursive: true, force: true })
    .then(() => setup({ folder: home, onStep: (text) => { step = text; report({ step }); } }))
    .then(() => ({ done: true }), (error) => ({ problem: error.message }))
    .then((result) => { clearInterval(heartbeat); report(result); });
}

/** Opens Docker Desktop. Returns whether that was possible. */
async function openDocker() {
  const candidates = process.platform === 'win32'
    ? [`${env.LOCALAPPDATA}\\Programs\\DockerDesktop\\Docker Desktop.exe`, `${env.ProgramFiles}\\Docker\\Docker\\Docker Desktop.exe`]
    : ['/Applications/Docker.app'];
  const app = process.platform === 'linux' ? undefined : candidates.find(existsSync);
  if (!app) return false;
  const [file, args] = process.platform === 'win32' ? [app, []] : ['open', ['-ga', app]];
  const child = spawn(file, args, { env, detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return true;
}

/** Finds the running Appyard: { running, startedAt, folder, own, password }. */
async function findAppyard() {
  // Someone may have set Appyard up by hand in another folder. Use that one instead of replacing it.
  const container = await docker(['inspect', 'appyard-k3s', '--format',
    '{{.State.Running}}\t{{.State.StartedAt}}\t{{index .Config.Labels "com.docker.compose.project.working_dir"}}']);
  const [running, startedAt, folder] = container.code ? [] : container.output.split('\t');
  const own = !folder || folder === home || !existsSync(join(folder, '.env'));
  return { running, startedAt, folder, own, password: readSettings(own ? home : folder).STUDIO_PASSWORD };
}

/** The password of an Appyard that runs and is up to date, or null. Starts and changes nothing. */
export async function peek(probe) {
  const { running, password } = await findAppyard();
  if (running !== 'true' || !password || setupRunning()) return null;
  const answer = await probe(password);
  return answer && answer !== 'old' && !older(answer, version) ? password : null;
}

/** Makes the image for backups again, after someone cleaned up Docker. */
export async function buildServer() {
  const { folder, own } = await findAppyard();
  await docker(serverBuild, { cwd: own ? home : folder, timeout: 600_000 });
}

let restartedAt = 0;
let dockerOpenedAt = 0;

/**
 * Takes the next step towards a running Appyard.
 * `probe(password)` returns the version that answers, 'old' for one without a version, or null.
 * Returns { password } when it is ready, { wait } while something is happening, or { stop } when the person must act.
 */
export async function prepare(probe) {
  if (setupRunning()) return { wait: `Appyard is being set up on this computer. Now at step ${progress().step}. The first time takes a few minutes.` };

  const info = await docker(['info', '--format', '{{.ServerVersion}} {{.OSType}}']);
  if (info.missing) {
    return { stop: 'Appyard needs Docker Desktop, which is not installed. Get it from https://www.docker.com/products/docker-desktop/, open it once, and then ask again.' };
  }
  if (info.code || !info.output) {
    if (Date.now() - dockerOpenedAt < 180_000) return { wait: 'Docker Desktop is starting.' };
    if (!dockerOpenedAt && await openDocker()) {
      dockerOpenedAt = Date.now();
      return { wait: 'Docker Desktop is starting.' };
    }
    dockerOpenedAt = 0;
    return { stop: 'Docker Desktop is not running. Open it, wait until it says it is running, and then ask again. If it shows a message, follow that first.' };
  }
  if (info.output.endsWith('windows')) {
    return { stop: 'Docker Desktop is set to Windows containers. Right-click the Docker icon next to the clock, choose "Switch to Linux containers", and then ask again.' };
  }

  const { running, startedAt, folder, own, password } = await findAppyard();

  // A setup that failed or was cut off must be finished first, even if parts of Appyard already answer.
  const { step, problem, retry } = progress();
  if (own && problem) {
    report({ retry: true });
    return { stop: `Setting up Appyard did not work. Asking again tries once more. The error was:\n${problem}` };
  }
  if (own && (step || retry)) return beginSetup();

  if (running && running !== 'true') {
    const started = await docker(['start', 'appyard-k3s']);
    // Without this, a port that is taken would look like an Appyard that keeps starting.
    if (started.code && started.errors) return { stop: portProblem(started.errors) ?? `Appyard could not start. The error was:\n${started.errors}` };
    restartedAt = Date.now();
    return { wait: 'Appyard is starting.' };
  }
  if (running && password) {
    const answer = await probe(password);
    if (answer && answer !== 'old' && !older(answer, version)) return { password };
    if (!answer && Date.now() - Math.max(restartedAt, Date.parse(startedAt)) < 120_000) return { wait: 'Appyard is starting.' };
    if (!own) {
      return { stop: answer
        ? `The Appyard in ${folder} is older than this extension. Update that folder and run setup.sh there.`
        : `The Appyard in ${folder} does not answer. Run setup.sh in that folder.` };
    }
  }

  return beginSetup();
}

async function beginSetup() {
  await startSetup();
  return { wait: 'Appyard is being set up on this computer. The first time takes a few minutes.' };
}

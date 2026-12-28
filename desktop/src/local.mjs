// Finds, starts and sets up Appyard on this computer, so that nobody has to open a terminal.
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = join(homedir(), '.appyard');
const source = fileURLToPath(new URL('../appyard', import.meta.url));
const logFile = join(home, 'setup.log');
const pidFile = join(home, 'setup.pid');
export const version = JSON.parse(readFileSync(join(source, 'server/package.json'), 'utf8')).version;
export const localUrl = 'http://localhost:8080';

// Apps opened from the Dock or Finder do not get the PATH that a terminal has.
const env = { ...process.env, PATH: [process.env.PATH, '/usr/local/bin', '/opt/homebrew/bin', join(homedir(), '.docker/bin')].filter(Boolean).join(':') };
const command = (file, args) => new Promise((resolve) => {
  execFile(file, args, { env, timeout: 20_000 }, (error, stdout) => resolve({ ok: !error, missing: error?.code === 'ENOENT', stdout: stdout.trim() }));
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const setupPid = () => { try { return Number(readFileSync(pidFile, 'utf8')); } catch { return 0; } };
const setupLog = () => { try { return readFileSync(logFile, 'utf8'); } catch { return ''; } };
const setupRunning = () => { const pid = setupPid(); return pid > 0 && alive(pid); };

/** Compares versions such as 0.10.0 and 0.9.2. */
const older = (a, b) => (a ?? '0').localeCompare(b, 'en', { numeric: true }) < 0;

async function startSetup() {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await cp(source, home, { recursive: true, force: true });
  const log = openSync(logFile, 'w', 0o600);
  // Detached, so that closing Claude Desktop does not leave the setup half done.
  const child = spawn('bash', ['setup.sh'], { cwd: home, env, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  child.on('error', () => {});
  if (child.pid) writeFileSync(pidFile, String(child.pid));
  child.unref();
}

const step = () => setupLog().match(/^\d\/4 .*$/gm)?.at(-1) ?? 'Starting';

/** Setup leaves its last lines in the log. The final line of a finished setup is the password, which stays here. */
function setupProblem() {
  const log = setupLog();
  if (!log || /^Password: /m.test(log)) return null;
  return log.trim().split('\n').slice(-12).join('\n');
}

let restartedAt = 0;
let reportedProblem = false;

/**
 * Takes the next step towards a running Appyard.
 * `probe(password)` returns the version that answers, 'old' for one without a version, or null.
 * Returns { password } when it is ready, { wait } while something is happening, or { stop } when the person must act.
 */
export async function prepare(probe) {
  if (setupRunning()) return { wait: `Appyard is being set up on this computer. Now at step ${step()}. The first time takes a few minutes.` };

  const docker = await command('docker', ['info', '--format', '{{.ServerVersion}}']);
  if (docker.missing) {
    return { stop: 'Appyard needs Docker Desktop, which is not installed. Get it from https://www.docker.com/products/docker-desktop/, open it once, and then ask again.' };
  }
  if (!docker.ok) {
    if (process.platform === 'darwin' && (await command('open', ['-ga', 'Docker'])).ok) return { wait: 'Docker Desktop is starting.' };
    return { stop: 'Docker Desktop is not running. Open it, wait until it says it is running, and then ask again.' };
  }

  // Someone may have set Appyard up by hand in another folder. Use that one instead of replacing it.
  const container = await command('docker', ['inspect', 'appyard-k3s', '--format',
    '{{.State.Running}}\t{{.State.StartedAt}}\t{{index .Config.Labels "com.docker.compose.project.working_dir"}}']);
  const [running, startedAt, folder] = container.ok ? container.stdout.split('\t') : [];
  const own = !folder || folder === home || !existsSync(join(folder, '.env'));
  const password = passwordIn(own ? home : folder);

  if (container.ok && running !== 'true') {
    await command('docker', ['start', 'appyard-k3s']);
    restartedAt = Date.now();
    return { wait: 'Appyard is starting.' };
  }
  if (container.ok && password) {
    const answer = await probe(password);
    if (answer && answer !== 'old' && !older(answer, version)) return { password };
    if (!answer && Date.now() - Math.max(restartedAt, Date.parse(startedAt)) < 120_000) return { wait: 'Appyard is starting.' };
    if (!own) {
      return { stop: answer
        ? `The Appyard in ${folder} is older than this extension. Update that folder and run setup.sh there.`
        : `The Appyard in ${folder} does not answer. Run setup.sh in that folder.` };
    }
  }

  const problem = setupProblem();
  if (problem && !reportedProblem) {
    reportedProblem = true;
    return { stop: `Setting up Appyard did not work. Asking again tries once more. The end of the setup log:\n${problem}` };
  }
  reportedProblem = false;
  await startSetup();
  return { wait: 'Appyard is being set up on this computer. The first time takes a few minutes.' };
}

function passwordIn(folder) {
  try {
    return readFileSync(join(folder, '.env'), 'utf8').match(/^STUDIO_PASSWORD=(.+)$/m)?.[1];
  } catch {
    return undefined;
  }
}

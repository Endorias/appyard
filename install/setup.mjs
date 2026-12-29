// Sets up Appyard in a folder: secrets, images, Kubernetes, services. Safe to run again, for example after
// changing .env or updating the code. Uses only the docker command, so it is the same on every system.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The environment for running docker. Programs started from the Dock, Finder or the Start menu miss parts
 * that a terminal has: the folder of the docker command, and on Windows the folders where it finds "compose".
 */
export function dockerEnv(base = process.env, platform = process.platform, home = homedir()) {
  const env = { ...base };
  if (platform !== 'win32') {
    env.PATH = [env.PATH, '/usr/local/bin', '/opt/homebrew/bin', `${home}/.docker/bin`].filter(Boolean).join(':');
    return env;
  }
  // Windows does not care about upper and lower case in these names, but a copied object does.
  const take = (name, fallback) => {
    const keys = Object.keys(env).filter((key) => key.toLowerCase() === name.toLowerCase());
    const value = keys.map((key) => env[key]).find(Boolean) ?? fallback;
    for (const key of keys) delete env[key];
    env[name] = value;
    return value;
  };
  const drive = take('SystemDrive', 'C:');
  const windows = take('SystemRoot', `${drive}\\Windows`);
  take('ProgramData', `${drive}\\ProgramData`);
  const programs = take('ProgramFiles', `${drive}\\Program Files`);
  const local = take('LOCALAPPDATA', `${home}\\AppData\\Local`);
  env.Path = [
    take('Path', ''),
    `${local}\\Programs\\DockerDesktop\\resources\\bin`,
    `${programs}\\Docker\\Docker\\resources\\bin`,
    `${windows}\\System32`,
  ].filter(Boolean).join(';');
  return env;
}

/** Runs docker with fixed arguments and no shell. Resolves with { code, output, missing }. */
export function docker(args, { env, cwd, input, timeout } = {}) {
  return new Promise((resolve) => {
    // windowsHide keeps black console windows from flashing up on Windows.
    const child = spawn('docker', args, { env, cwd, timeout, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { errors = (errors + d).slice(-20_000); });
    child.on('error', (error) => resolve({ code: 1, output: '', errors: error.message, missing: error.code === 'ENOENT' }));
    child.on('close', (code) => resolve({ code: code ?? 1, output: output.trim(), errors: errors.trim(), missing: false }));
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

/** Explains in plain words that Appyard cannot get its ports, or returns null for any other problem. */
export function portProblem(errors) {
  const port = errors.match(/\b808[01]\b/)?.[0];
  if (!port) return null;
  if (/forbidden by its access permissions/i.test(errors)) {
    return `Windows does not let Appyard use port ${port}. Restart the computer, open Docker Desktop, and then ask again.`;
  }
  if (!/address already in use|port is already allocated|only one usage of each socket address|ports are not available/i.test(errors)) return null;
  return `Another program on this computer already uses port ${port}, and Appyard needs it. Close that program, or restart the computer if you don't know which one it is, and then ask again.`;
}

export function readSettings(folder) {
  let text = '';
  try { text = readFileSync(join(folder, '.env'), 'utf8'); } catch {}
  return Object.fromEntries([...text.matchAll(/^([A-Z_]+)=(.+?)\r?$/gm)].map(([, name, value]) => [name, value]));
}

function createSettings(folder, apiKey) {
  const secret = (bytes) => randomBytes(bytes).toString('hex');
  writeFileSync(join(folder, '.env'), `${readFileSync(join(folder, 'env.example'), 'utf8')}
ANTHROPIC_API_KEY=${apiKey}
STUDIO_PASSWORD=${secret(8)}
INTERNAL_TOKEN=${secret(32)}
GIT_SECRET=${secret(32)}
`, { mode: 0o600 });
}

const base = process.env.BUILD_BASE ? ['--build-arg', `BASE=${process.env.BUILD_BASE}`] : [];
/** Builds the image of Appyard's own services, from Appyard's folder. */
export const serverBuild = ['build', '-q', '-t', 'appyard-server:local', ...base, 'server'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `onStep` is called with a short text as the setup moves along. Returns the settings. */
export async function setup({ folder, apiKey = '', onStep = () => {} }) {
  const env = dockerEnv();
  const run = async (args, options) => {
    const result = await docker(args, { env, cwd: folder, ...options });
    if (result.code) throw new Error(portProblem(result.errors) ?? `docker ${args.slice(0, 5).join(' ')}:\n${(result.errors || result.output).split('\n').slice(-12).join('\n')}`);
    return result.output;
  };
  const kubectl = (args, options) => run(['exec', '-i', 'appyard-k3s', 'kubectl', ...args], options);
  /** Copies images into a command, such as an import, without a file in between. */
  const pipe = (images, args) => new Promise((resolve, reject) => {
    const from = spawn('docker', ['save', ...images], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const to = spawn('docker', args, { env, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '';
    for (const child of [from, to]) {
      child.stderr.on('data', (d) => { errors = (errors + d).slice(-4000); });
      child.on('error', reject);
    }
    to.stdin.on('error', () => {});
    from.stdout.pipe(to.stdin);
    const closed = (child) => new Promise((done) => child.on('close', done));
    Promise.all([closed(from), closed(to)]).then((codes) => {
      if (codes.some(Boolean)) reject(new Error(`Loading ${images.join(', ')}:\n${errors.trim()}`));
      else resolve();
    });
  });

  if (!existsSync(join(folder, '.env'))) createSettings(folder, apiKey);
  const settings = readSettings(folder);
  const agent = !!settings.ANTHROPIC_API_KEY;

  onStep('1/4 Building the images (a few minutes the first time)');
  await run(serverBuild);
  await run(['build', '-q', '-t', 'appyard-app-base:local', 'app']);
  if (agent) await run(['build', '-q', '-t', 'appyard-agent:local', ...base, 'agent']);

  onStep('2/4 Starting Kubernetes');
  await run(['compose', 'up', '-d']);
  for (let attempt = 0; ; attempt++) {
    const { output } = await docker(['exec', 'appyard-k3s', 'kubectl', 'get', 'nodes'], { env });
    if (/ Ready/.test(output)) break;
    if (attempt === 90) throw new Error('Kubernetes did not start. See: docker logs appyard-k3s');
    await sleep(2000);
  }
  await run(['exec', 'appyard-k3s', 'chmod', '755', '/var/lib/rancher/k3s/storage']);
  await pipe(['appyard-server:local', ...(agent ? ['appyard-agent:local'] : [])],
    ['exec', '-i', 'appyard-k3s', 'ctr', '-n', 'k8s.io', 'images', 'import', '-']);

  onStep('3/4 Starting Appyard');
  const pick = (names) => Object.fromEntries(names.filter((name) => settings[name]).map((name) => [name, settings[name]]));
  const object = (kind, name, values) => ({
    apiVersion: 'v1', kind, metadata: { namespace: 'appyard', name },
    ...(kind === 'Secret' ? { stringData: values } : { data: values }),
  });
  // Each part gets only the secrets it needs.
  const objects = [
    { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'appyard', labels: { 'pod-security.kubernetes.io/enforce': 'restricted' } } },
    object('ConfigMap', 'settings', {
      AGENT_ENABLED: String(agent),
      TIME_ZONE: settings.TIME_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...pick(['MODEL', 'MODEL_BASE_URL', 'APP_MEMORY', 'APP_MEMORY_MEDIUM', 'APP_MEMORY_LARGE', 'BUILD_MEMORY', 'BUILD_MINUTES', 'MAX_BUILDS', 'ALLOWED_HOSTS', 'APPS_DOMAIN', 'APP_URL', 'SECURE_COOKIES']),
    }),
    object('Secret', 'model', pick(['ANTHROPIC_API_KEY'])),
    object('Secret', 'studio', pick(['STUDIO_PASSWORD'])),
    // The same as partToken in server/lib.mjs.
    ...['gateway', 'egress'].map((part) => object('Secret', part, { STUDIO_TOKEN: createHmac('sha256', settings.INTERNAL_TOKEN).update(`part:${part}`).digest('hex') })),
    object('Secret', 'internal', pick(['INTERNAL_TOKEN', 'GIT_SECRET'])),
  ];
  await kubectl(['apply', '-f', '-'], { input: objects.map((o) => JSON.stringify(o)).join('\n---\n') });
  await kubectl(['apply', '-f', '-'], { input: readFileSync(join(folder, 'k8s/appyard.yaml'), 'utf8') });
  await kubectl(['-n', 'appyard', 'scale', 'deployment', 'modelproxy', `--replicas=${agent ? 1 : 0}`]);
  await kubectl(['-n', 'appyard', 'rollout', 'restart', 'deployment', 'studio', 'git', 'modelproxy', 'egress', 'gateway']);
  for (const name of ['registry', 'git', 'modelproxy', 'egress', 'gateway', 'studio']) {
    await kubectl(['-n', 'appyard', 'rollout', 'status', 'deployment', name, '--timeout=240s']);
  }

  onStep('4/4 Loading the base image for apps');
  await pipe(['appyard-app-base:local'], ['exec', '-i', 'appyard-k3s', 'kubectl', '-n', 'appyard', 'exec', '-i', 'deploy/studio', '--',
    'sh', '-c', 'cat > /tmp/base.tar && crane push --insecure /tmp/base.tar registry:5000/base:latest >/dev/null && rm /tmp/base.tar']);
  return settings;
}

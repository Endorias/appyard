// What runs in Kubernetes for each app: the agent's pod, the pipeline's pod, and the app itself.
import { lookup } from 'node:dns/promises';
import { createInterface } from 'node:readline';
import { env, gitToken, internetToken } from './lib.mjs';
import { apply, kube, logStream, logTail, pathOf, remove, sleep } from './kube.mjs';

const gitSecret = env('GIT_SECRET');
const internal = env('INTERNAL_TOKEN');
const appMemory = { small: env('APP_MEMORY', '256Mi'), medium: env('APP_MEMORY_MEDIUM', '512Mi'), large: env('APP_MEMORY_LARGE', '1Gi') };
const buildMemory = env('BUILD_MEMORY', '2Gi');
const buildMinutes = Number(env('BUILD_MINUTES', '20'));
const timeZone = env('TIME_ZONE', 'UTC');
const model = process.env.MODEL ?? '';
const BUILD = 'appyard-build';
const APPS = 'appyard-apps';

const podSecurity = { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } };
const containerSecurity = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } };
const basicAuth = (access, id) => Buffer.from(`appyard:${gitToken(gitSecret, access, id)}`).toString('base64');
const envList = (values) => Object.entries(values).map(([name, value]) => ({ name, value: String(value) }));
const limits = (memory, cpu) => ({ requests: { memory: '64Mi', cpu: '50m' }, limits: { memory, cpu } });

/** Settings every pod shares. Pods get no DNS, because DNS lookups can carry data out. */
async function sharedSpec(services) {
  const hostAliases = await Promise.all(services.map(async (name) => ({ ip: (await lookup(name)).address, hostnames: [name] })));
  return {
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    dnsPolicy: 'None',
    dnsConfig: { nameservers: ['127.0.0.1'] },
    hostAliases,
    securityContext: podSecurity,
  };
}

/** The first step of every pod. FORBIDDEN is the Kubernetes API, which no build or app may reach. */
async function waitForRules(allowed = []) {
  return {
    name: 'wait-for-rules',
    image: 'appyard-server:local', imagePullPolicy: 'Never',
    command: ['node', '/srv/pipeline/wait-for-rules.mjs'],
    env: envList({ FORBIDDEN: `${(await lookup('kubernetes.default.svc')).address}:443`, ALLOWED: allowed.join() }),
    resources: { requests: { memory: '32Mi', cpu: '10m' }, limits: { memory: '128Mi', cpu: '1' } },
    securityContext: containerSecurity,
  };
}

/** Runs a pod to its end. Returns { ok, reason, output }. */
async function runPod(pod, onLine) {
  const { namespace, name } = pod.metadata;
  await remove('Pod', namespace, name);
  await kube('POST', pathOf('Pod', namespace), pod);
  try {
    let current;
    let followed = false;
    for (;;) {
      current = await kube('GET', pathOf('Pod', namespace, name));
      if (!current) return { ok: false, reason: 'Cancelled', output: '' };
      const { phase } = current.status;
      if (onLine && !followed && phase !== 'Pending') {
        followed = true;
        for await (const line of createInterface({ input: await logStream(namespace, name) })) onLine(line);
        continue;
      }
      if (phase === 'Succeeded') return { ok: true };
      if (phase === 'Failed') break;
      await sleep(500);
    }
    const statuses = [...(current.status.initContainerStatuses ?? []), ...(current.status.containerStatuses ?? [])];
    const failed = statuses.find((s) => s.state.terminated?.exitCode);
    const output = failed ? await logTail(namespace, name, `&container=${failed.name}`) : '';
    const reason = current.status.reason === 'DeadlineExceeded' ? 'It took too long and was stopped'
      : failed?.state.terminated.reason === 'OOMKilled' ? 'It ran out of memory' : '';
    return { ok: false, reason, output };
  } finally {
    await remove('Pod', namespace, name);
  }
}

export const cancelAgent = (id) => remove('Pod', BUILD, `agent-${id}`);

/** The agent clones the repository, does the work, and pushes. That push is all that comes out. */
export async function runAgent(id, prompt, onLine) {
  return runPod({
    apiVersion: 'v1', kind: 'Pod',
    metadata: { namespace: BUILD, name: `agent-${id}`, labels: { 'appyard/role': 'agent' } },
    spec: {
      ...await sharedSpec(['git', 'modelproxy', 'egress']),
      restartPolicy: 'Never',
      activeDeadlineSeconds: buildMinutes * 60,
      initContainers: [await waitForRules(['git:8080', 'modelproxy:8787', 'egress:3128'])],
      containers: [{
        name: 'agent',
        image: 'appyard-agent:local', imagePullPolicy: 'Never',
        env: envList({ APP_ID: id, PROMPT: prompt, MODEL: model, GIT_AUTH: basicAuth('write', id) }),
        resources: limits(buildMemory, '2'),
        securityContext: containerSecurity,
        volumeMounts: [{ name: 'home', mountPath: '/home/node' }, { name: 'tmp', mountPath: '/tmp' }],
      }],
      volumes: [{ name: 'home', emptyDir: { sizeLimit: '3Gi' } }, { name: 'tmp', emptyDir: { sizeLimit: '1Gi' } }],
    },
  }, onLine);
}

/** Turns one commit into an image in the registry. */
export async function runPipeline(id, commit) {
  const step = (name, script, extra = {}) => ({
    name,
    image: 'appyard-server:local', imagePullPolicy: 'Never',
    command: [`/srv/pipeline/${script}`],
    env: envList({ APP_ID: id, COMMIT: commit, HOME: '/tmp', ...extra }),
    resources: limits('1Gi', '2'),
    securityContext: containerSecurity,
    volumeMounts: [{ name: 'work', mountPath: '/work' }, { name: 'tmp', mountPath: '/tmp' }],
  });
  return runPod({
    apiVersion: 'v1', kind: 'Pod',
    metadata: { namespace: BUILD, name: `pipeline-${id}`, labels: { 'appyard/role': 'pipeline' } },
    spec: {
      ...await sharedSpec(['git', 'registry', 'egress']),
      restartPolicy: 'Never',
      activeDeadlineSeconds: 600,
      initContainers: [await waitForRules(['git:8080', 'registry:5000', 'egress:3128']), step('package', 'package.sh', { GIT_AUTH: basicAuth('read', id) })],
      containers: [step('publish', 'publish.sh')],
      volumes: [{ name: 'work', emptyDir: { sizeLimit: '1Gi' } }, { name: 'tmp', emptyDir: { sizeLimit: '1Gi' } }],
    },
  });
}

/** The part of an app's settings that its pod is made with. Changing it takes a restart. */
const podLabels = ({ commit, settings }) => ({
  'appyard/commit': commit, 'appyard/size': settings.size, 'appyard/internet': settings.internet.length ? 'some' : 'none',
});
export const samePod = (a, b) => JSON.stringify(podLabels({ commit: '', settings: a })) === JSON.stringify(podLabels({ commit: '', settings: b }));
const runsVersion = (pod, version) => Object.entries(podLabels(version)).every(([name, value]) => pod.metadata.labels[name] === value);

/** What an app needs besides its code when it may reach some internet addresses. The way out checks each address. */
async function internetAccess(id, settings) {
  if (!settings.internet.length) return { firstStep: await waitForRules(), variables: {}, hostAliases: [] };
  return {
    firstStep: await waitForRules(['egress:3129']),
    variables: { HTTPS_PROXY: `http://${id}:${internetToken(internal, id)}@egress:3129`, NO_PROXY: 'localhost,127.0.0.1', NODE_USE_ENV_PROXY: 1 },
    hostAliases: [{ ip: (await lookup('egress')).address, hostnames: ['egress'] }],
  };
}

const deployment = (id, version, { firstStep, variables, hostAliases }, replicas = 1) => ({
  apiVersion: 'apps/v1', kind: 'Deployment',
  metadata: { namespace: APPS, name: `app-${id}` },
  spec: {
    replicas,
    revisionHistoryLimit: 1,
    // The old version keeps answering until the new one is ready.
    strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
    selector: { matchLabels: { 'appyard/app': id } },
    template: {
      metadata: { labels: { 'appyard/app': id, ...podLabels(version) } },
      spec: {
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        dnsPolicy: 'None',
        dnsConfig: { nameservers: ['127.0.0.1'] },
        hostAliases,
        securityContext: podSecurity,
        terminationGracePeriodSeconds: 5,
        initContainers: [firstStep],
        containers: [{
          name: 'app',
          // The node pulls through the registry's NodePort, so this address is the same on every machine.
          image: `localhost:30500/app-${id}:${version.commit}`,
          env: envList({ PORT: 3000, DATA_DIR: '/data', TZ: timeZone, ...variables }),
          ports: [{ containerPort: 3000 }],
          resources: { requests: { memory: '32Mi', cpu: '10m' }, limits: { memory: appMemory[version.settings.size], cpu: '1' } },
          securityContext: containerSecurity,
          readinessProbe: { httpGet: { path: '/', port: 3000 }, periodSeconds: 2, timeoutSeconds: 3 },
          volumeMounts: [{ name: 'data', mountPath: '/data' }, { name: 'tmp', mountPath: '/tmp' }],
        }],
        volumes: [
          { name: 'data', persistentVolumeClaim: { claimName: `app-${id}` } },
          { name: 'tmp', emptyDir: { sizeLimit: '64Mi' } },
        ],
      },
    },
  },
});

async function podsOf(id) {
  const { items } = await kube('GET', `${pathOf('Pod', APPS)}?labelSelector=${encodeURIComponent(`appyard/app=${id}`)}`);
  return items.sort((a, b) => b.metadata.creationTimestamp.localeCompare(a.metadata.creationTimestamp));
}

/**
 * Runs a version: { commit, settings }. If it does not become ready, puts the previous one back and returns
 * the output of the new one.
 */
export async function release(id, version, previous) {
  await apply({
    apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { namespace: APPS, name: `app-${id}` },
    spec: { storageClassName: 'appyard', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
  });
  await apply({
    apiVersion: 'v1', kind: 'Service', metadata: { namespace: APPS, name: `app-${id}` },
    spec: { selector: { 'appyard/app': id }, ports: [{ port: 3000 }] },
  });
  await apply(deployment(id, version, await internetAccess(id, version.settings)));
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const { metadata, spec, status } = await kube('GET', pathOf('Deployment', APPS, `app-${id}`));
    const settled = status.observedGeneration >= metadata.generation && status.updatedReplicas === spec.replicas;
    const [newest, ...others] = await podsOf(id);
    // Only done when the old version is gone, because until then it can still answer.
    if (settled && status.availableReplicas === spec.replicas && !others.length) return { ok: true };
    if (newest && runsVersion(newest, version) && newest.status.containerStatuses?.[0].restartCount >= 2) break;
    await sleep(1000);
  }
  const newest = (await podsOf(id)).find((pod) => runsVersion(pod, version));
  const container = newest?.status.containerStatuses?.[0];
  const output = newest && (await logTail(APPS, newest.metadata.name) || await logTail(APPS, newest.metadata.name, '&previous=true'));
  if (previous) await apply(deployment(id, previous, await internetAccess(id, previous.settings)));
  else await remove('Deployment', APPS, `app-${id}`);
  return { ok: false, output: output || container?.state.waiting?.message || 'The app did not answer GET / on port 3000' };
}

export async function listApps() {
  const { items } = await kube('GET', pathOf('Deployment', APPS));
  // Memory figures are extra: Kubernetes needs a minute after starting before it has them.
  const metrics = await kube('GET', `/apis/metrics.k8s.io/v1beta1/namespaces/${APPS}/pods`).catch(() => null);
  const memory = {};
  for (const pod of metrics?.items ?? []) {
    memory[pod.metadata.labels?.['appyard/app']] = `${Math.round(parseInt(pod.containers[0]?.usage.memory ?? '0', 10) / 1024)} MB`;
  }
  return Object.fromEntries(items.map(({ metadata, spec, status }) => {
    const id = metadata.name.slice('app-'.length);
    const state = spec.replicas === 0 ? 'stopped' : status.availableReplicas ? 'running' : 'starting';
    return [id, { state, memory: state === 'running' ? memory[id] : undefined }];
  }));
}

export async function isStopped(id) {
  return (await kube('GET', pathOf('Deployment', APPS, `app-${id}`)))?.spec.replicas === 0;
}

/** Prepares a stopped app for its next start. */
export const prepareStopped = async (id, version) => apply(deployment(id, version, await internetAccess(id, version.settings), 0));

/** Gives an app from before this setting, or from another time zone, the present one. Changes nothing if it has it. */
export const setTimeZone = (id) => kube('PATCH', pathOf('Deployment', APPS, `app-${id}`),
  { spec: { template: { spec: { containers: [{ name: 'app', env: [{ name: 'TZ', value: timeZone }] }] } } } }, 'application/strategic-merge-patch+json');

export const setRunning = (id, on) =>
  kube('PATCH', pathOf('Deployment', APPS, `app-${id}`), { spec: { replicas: on ? 1 : 0 } }, 'application/merge-patch+json');

export async function appOutput(id) {
  const [pod] = await podsOf(id);
  return pod ? logTail(APPS, pod.metadata.name) : '';
}

/** Stops an app and waits until nothing uses its data, so that a backup can take its place. */
export async function clearForRestore(id) {
  await remove('Deployment', APPS, `app-${id}`);
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const claim = await kube('GET', pathOf('PersistentVolumeClaim', APPS, `app-${id}`));
    const { items } = await kube('GET', '/api/v1/persistentvolumes');
    const volume = items.some(({ spec }) => spec.claimRef?.namespace === APPS && spec.claimRef.name === `app-${id}`);
    // After deleting an app, its folder is removed a little later. Data put back before that would be lost.
    const deleting = claim ? !!claim.metadata.deletionTimestamp : volume;
    if (!deleting && !(await podsOf(id)).length) return;
    await sleep(500);
  }
  throw new Error('The app is still being stopped. Try again in a minute.');
}

export async function removeApp(id) {
  await remove('Deployment', APPS, `app-${id}`);
  await remove('Service', APPS, `app-${id}`);
  await remove('PersistentVolumeClaim', APPS, `app-${id}`);
}

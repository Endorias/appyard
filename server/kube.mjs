// The few Kubernetes API calls Appyard needs, made as the studio's own limited account.
import https from 'node:https';
import { readFileSync } from 'node:fs';

const account = '/var/run/secrets/kubernetes.io/serviceaccount';
const ca = readFileSync(`${account}/ca.crt`);

function open(method, path, body, type = 'application/json') {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: 'kubernetes.default.svc', path, method, ca,
      headers: {
        authorization: `Bearer ${readFileSync(`${account}/token`, 'utf8')}`,
        ...(body && { 'content-type': type }),
      },
    }, resolve);
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

async function text(res) {
  res.setEncoding('utf8');
  let value = '';
  for await (const chunk of res) value += chunk;
  return value;
}

/** Returns the parsed answer, or null when the object does not exist. */
export async function kube(method, path, body, type) {
  const res = await open(method, path, body, type);
  const answer = await text(res);
  if (res.statusCode === 404) return null;
  if (res.statusCode >= 300) {
    let message = answer;
    try { message = JSON.parse(answer).message; } catch {}
    throw new Error(`Kubernetes: ${message}`);
  }
  return JSON.parse(answer);
}

const plural = { Pod: 'pods', Service: 'services', PersistentVolumeClaim: 'persistentvolumeclaims', Deployment: 'deployments' };
export const pathOf = (kind, namespace, name = '') =>
  `/${kind === 'Deployment' ? 'apis/apps/v1' : 'api/v1'}/namespaces/${namespace}/${plural[kind]}${name && `/${name}`}`;

/** Creates the object or updates it to match. */
export const apply = (object) =>
  kube('PATCH', `${pathOf(object.kind, object.metadata.namespace, object.metadata.name)}?fieldManager=appyard&force=true`,
    object, 'application/apply-patch+yaml');

export async function remove(kind, namespace, name) {
  await kube('DELETE', `${pathOf(kind, namespace, name)}?gracePeriodSeconds=0&propagationPolicy=Background`);
  while (kind === 'Pod' && await kube('GET', pathOf(kind, namespace, name))) await sleep(300);
}

export async function logStream(namespace, pod) {
  const res = await open('GET', `${pathOf('Pod', namespace, pod)}/log?follow=true`);
  if (res.statusCode !== 200) throw new Error(`Could not read the output: ${await text(res)}`);
  return res;
}

export async function logTail(namespace, pod, query = '') {
  const res = await open('GET', `${pathOf('Pod', namespace, pod)}/log?tailLines=120&limitBytes=20000${query}`);
  const value = await text(res);
  return res.statusCode === 200 ? value.trim() : '';
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

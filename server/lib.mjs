import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const env = (name, fallback) => {
  const value = process.env[name] || fallback;
  if (value === undefined) {
    console.error(`Missing setting: ${name}. Run ./setup.sh first.`);
    process.exit(1);
  }
  return value;
};

/** Compares two secrets without leaking their length or content through timing. */
export const sameSecret = (a, b) => {
  const hash = (s) => createHash('sha256').update(String(s ?? '')).digest();
  return timingSafeEqual(hash(a), hash(b));
};

export const validId = (id) => /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/.test(id ?? '');

export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request is too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 256 * 1024) {
  const text = (await readBody(req, limit)).toString();
  try {
    const value = JSON.parse(text || '{}');
    if (value && typeof value === 'object') return value;
  } catch {}
  throw Object.assign(new Error('Invalid JSON'), { status: 400 });
}

/** Largest request that carries an app's files. */
export const SOURCE_LIMIT = 6 * 1024 * 1024;

export function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
}

/** A token that opens a single repository. Nothing needs to be stored to check it. */
export const gitToken = (secret, access, id) => createHmac('sha256', secret).update(`${access}:${id}`).digest('hex');

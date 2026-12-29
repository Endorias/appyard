// What people can choose for each app. An app made before these settings existed has the defaults.
import { createHmac, randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { sameSecret } from './lib.mjs';

const DAY_S = 24 * 3600;
const COOKIE = 'appyard-app';
export const defaults = { internet: [], size: 'small', backups: 'daily', password: false };
const choices = { size: ['small', 'medium', 'large'], backups: ['daily', 'hourly', 'weekly'] };

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

/** One exact name on the public internet: no IP address, port, path or wildcard. */
function hostname(value) {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const fine = name.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name)
    && !/\.(localhost|local|internal|lan|home|arpa)$/.test(name);
  if (!fine) throw invalid(`"${String(value).slice(0, 100)}" is not an internet address that an app can be allowed to reach. Give only the name, such as api.example.com`);
  return name;
}

/** Checks chosen settings and lays them over the present ones. Anything left out stays as it is. */
export function choose(present, given = {}) {
  if (!given || typeof given !== 'object') throw invalid('Settings are not readable');
  const settings = { ...defaults, ...present };
  for (const [name, allowed] of Object.entries(choices)) {
    if (given[name] === undefined) continue;
    if (!allowed.includes(given[name])) throw invalid(`Choose ${allowed.join(', ')} for ${name}`);
    settings[name] = given[name];
  }
  if (given.internet !== undefined) {
    if (!Array.isArray(given.internet) || given.internet.length > 10) throw invalid('Give at most 10 internet addresses');
    settings.internet = [...new Set(given.internet.map(hostname))].sort();
  }
  if (given.password !== undefined) {
    if (typeof given.password !== 'boolean') throw invalid('Choose true or false for password');
    settings.password = given.password;
  }
  return settings;
}

export const settingsOf = (project) => ({ ...defaults, ...project.settings });

// ---- the password of an app ----
// The person chooses it on a page in the browser, so it never appears in a chat. That page opens only with the
// key in the link that Claude gives, so nobody else can choose the password first.

const slowHash = promisify(scrypt);
const hashOf = async (password, salt) => (await slowHash(password, salt, 32)).toString('hex');

/** Asks for a new password. Everyone who was signed in has to sign in again. */
export function resetPassword(project) {
  project.lock = { key: randomBytes(32).toString('hex'), setup: randomBytes(16).toString('hex') };
}

const signature = (project, until) => createHmac('sha256', project.lock.key).update(`${project.id}:${until}`).digest('hex');

/** A cookie that opens one app for a while. */
export function passFor(project, seconds) {
  const until = Math.floor(Date.now() / 1000) + seconds;
  return `${COOKIE}=${until}.${signature(project, until)}`;
}

function hasPass(project, cookies) {
  // An app can set a cookie of the same name itself, so any of them may be the right one.
  return String(cookies ?? '').split(/;\s*/).filter((cookie) => cookie.startsWith(`${COOKIE}=`)).slice(0, 5).some((cookie) => {
    const [until, given] = cookie.slice(COOKIE.length + 1).split('.');
    return Number(until) > Date.now() / 1000 && sameSecret(given, signature(project, until));
  });
}

export const setupPath = (project) => (settingsOf(project).password && project.lock?.setup ? `/.appyard/password?key=${project.lock.setup}` : '');

/** Whether a visitor may in: 'open', 'enter' to ask for the password, or 'choose' when there is none yet. */
export function door(project, cookies) {
  if (!settingsOf(project).password || hasPass(project, cookies)) return 'open';
  return project.lock.setup ? 'choose' : 'enter';
}

const failures = new Map();

/** Handles what someone typed on the password page. Returns { cookie, changed } or { problem }. */
export async function answerDoor(project, { password, key }) {
  if (!settingsOf(project).password) return { cookie: '' };
  if (typeof password !== 'string' || password.length > 200) return { problem: 'That password is too long.' };
  const { lock } = project;
  if (lock.setup) {
    if (!sameSecret(key, lock.setup)) return { problem: 'To choose the password, open the link that Claude gave you.' };
    if (password.length < 8) return { problem: 'Use at least 8 characters.' };
    const salt = randomBytes(16).toString('hex');
    const hash = await hashOf(password, salt);
    // Someone may have chosen one, or asked for a new one, in the meantime.
    if (project.lock !== lock || !lock.setup) return { problem: 'This link was used already.' };
    Object.assign(lock, { salt, hash });
    delete lock.setup;
    return { cookie: passFor(project, 30 * DAY_S), changed: true };
  }
  const recent = (failures.get(project.id) ?? []).filter((time) => time > Date.now() - 60_000);
  if (recent.length >= 10) return { problem: 'Too many attempts. Wait a minute.' };
  // Counted before the slow check, so that many attempts at once do not slip through.
  failures.set(project.id, [...recent, Date.now()]);
  if (!sameSecret(await hashOf(password, lock.salt), lock.hash) || project.lock !== lock) return { problem: 'That password is not right.' };
  failures.delete(project.id);
  return { cookie: passFor(project, 30 * DAY_S) };
}

/** Whether an app may reach an address. Asked for every connection, so a change works at once. */
export const mayReach = (project, host) => settingsOf(project).internet.includes(host);

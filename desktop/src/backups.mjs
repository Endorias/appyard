// Saves apps to a normal folder on this computer, outside Docker, and puts them back.
// Copying in and out happens in a short-lived container that reaches only that one app (see server/backup.mjs).
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { constants, gunzipSync } from 'node:zlib';
import { api, isLocal, Notice, reachable, sleep } from './client.mjs';
import { buildServer, env } from './local.mjs';

// Not in Documents: macOS asks for permission there, and iCloud or OneDrive may upload what is in it.
export const backupFolder = join(homedir(), 'Appyard backups');
const DAY_MS = 24 * 3600_000;
const SWEEP_MS = 15 * 60_000;
// What people can choose for an app. An older Appyard on this computer has no choice and gets the default.
const plans = {
  hourly: { every: DAY_MS / 24, newest: 48, days: 30, label: 'Hourly' },
  daily: { every: DAY_MS, newest: 20, days: 30, label: 'Daily' },
  weekly: { every: 7 * DAY_MS, newest: 20, days: 91, label: 'Weekly' },
};
const planOf = (app) => plans[app.settings?.backups] ?? plans.daily;
const KEEP_AT_LEAST = 3;
const MAX_BYTES = 2 * 1024 ** 3;
const UNCHANGED = 3;
const extension = '.tar.gz';

// ---- the files ----

/** Reads app.json, the first entry of a backup, without unpacking the rest. Null when it is not a backup. */
async function readAbout(path) {
  let file;
  try {
    file = await open(path);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0);
    const tar = gunzipSync(buffer.subarray(0, bytesRead), { finishFlush: constants.Z_SYNC_FLUSH });
    if (tar.toString('latin1', 0, 9) !== 'app.json\0') return null;
    const about = JSON.parse(tar.toString('utf8', 512, 512 + parseInt(tar.toString('latin1', 124, 136), 8)));
    return about.format === 1 ? about : null;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

/** The backups of one app, newest first. */
export async function backupsOf(id) {
  const folder = join(backupFolder, id);
  const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(extension));
  const found = await Promise.all(names.map(async (name) => {
    const path = join(folder, name);
    const about = await readAbout(path);
    return about?.id === id && { ...about, name: name.slice(0, -extension.length), path, bytes: (await stat(path)).size };
  }));
  return found.filter(Boolean).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function appsWithBackups() {
  const entries = await readdir(backupFolder, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && /^[a-z0-9-]+$/.test(entry.name)).map((entry) => entry.name);
}

const two = (number) => String(number).padStart(2, '0');
/** The time on this computer, in a form that sorts and that every system accepts as a file name. */
const fileTime = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}.${two(date.getMinutes())}.${two(date.getSeconds())}`;

/** Which backups may go: keeps the newest ones and the last of each recent day, within a total size. */
export function outdated(backups, { newest, days: keepDays } = plans.daily, now = Date.now()) {
  const days = new Set();
  let bytes = 0;
  return backups.filter(({ savedAt, bytes: size }, index) => {
    const day = fileTime(new Date(savedAt)).slice(0, 10);
    const lastOfDay = !days.has(day) && now - Date.parse(savedAt) < keepDays * DAY_MS;
    days.add(day);
    const keep = index < KEEP_AT_LEAST || ((index < newest || lastOfDay) && bytes + size <= MAX_BYTES);
    if (keep) bytes += size;
    return !keep;
  });
}

// ---- the container ----

const mount = (from, to, extra = '') => ['--mount', `type=volume,src=appyard_files,dst=${to},volume-subpath=${from}${extra}`];
const inContainer = (options, command) => ['run', '--rm', '-i', '--pull', 'never', '--network', 'none', '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges', '--memory', '1g', ...options, 'appyard-server:local', ...command];

/** Runs docker, if needed with its input or output connected to a file. Resolves with { code, errors }. */
async function stream(args, { input, output } = {}) {
  const child = spawn('docker', args, { env, windowsHide: true, stdio: [input ? 'pipe' : 'ignore', output ? 'pipe' : 'ignore', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (d) => { errors = (errors + d).slice(-4000); });
  const closed = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (code) => resolve(code ?? 1)); });
  const [code] = await Promise.all([
    closed,
    input && pipeline(createReadStream(input), child.stdin).catch(() => {}), // The exit code tells what went wrong.
    output && pipeline(child.stdout, createWriteStream(output, { mode: 0o600 })),
  ]);
  return { code, errors: errors.trim() };
}

async function run(args, files) {
  const result = await stream(args, files);
  // Docker's clean-up removes images that no container uses, and this one is only used now and then.
  if (!result.code || !/no such image|unable to find image/i.test(result.errors)) return result;
  await buildServer();
  return stream(args, files);
}

// ---- saving ----

let queue = Promise.resolve();
/** One at a time, so that backups never compete with each other for the computer. */
const inTurn = (work) => (queue = queue.then(work, work));
/** Apps whose last backup failed: id -> { title, message, at }. */
const problems = new Map();
const checked = new Map();

async function save(id, reason) {
  const app = await api('GET', `projects/${id}`);
  // An app that never ran has nothing worth keeping yet.
  if (!app.commit) return null;
  const now = new Date();
  const folder = join(backupFolder, id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const [last] = await backupsOf(id);
  const about = { id, title: app.title, commit: app.commit, reason: reason.slice(0, 300), savedAt: now.toISOString(), settings: app.settings };
  // A deleted app gets its settings back from its newest backup, so changed settings need a new one.
  const sameSettings = (backup) => JSON.stringify(backup.settings) === JSON.stringify(app.settings);
  const partial = join(folder, `.${process.pid}-${now.getTime()}.partial`);
  try {
    const { code, errors } = await run(inContainer([
      '--user', '1000:1000', '-e', `ABOUT=${JSON.stringify(about)}`, '-e', `LAST=${last && sameSettings(last) ? `${last.commit}:${last.data}` : ''}`,
      ...mount(`appyard-apps/app-${id}`, '/data'), ...mount(`appyard/git/${id}.git`, '/repository', ',readonly'),
    ], ['node', 'backup.mjs', 'save']), { output: partial });
    if (code && code !== UNCHANGED) throw new Error(errors || `Docker stopped with code ${code}`);
    checked.set(id, Date.now());
    if (code === UNCHANGED) return last;
    const file = await open(partial, 'r+');
    try { await file.sync(); } finally { await file.close(); }
    const saved = await readAbout(partial);
    if (!saved) throw new Error('The backup file is not complete');
    // Claude Desktop can run this extension twice, and then both may have made the same backup.
    const [newest] = await backupsOf(id);
    if (newest?.commit === saved.commit && newest.data === saved.data && sameSettings(newest)) return newest;
    let name = fileTime(now);
    for (let n = 2; existsSync(join(folder, name + extension)); n++) name = `${fileTime(now)} (${n})`;
    await rename(partial, join(folder, name + extension));
    for (const { path } of outdated(await backupsOf(id), planOf(app))) await rm(path, { force: true });
    return { ...saved, name };
  } finally {
    await rm(partial, { force: true });
  }
}

/** Saves an app unless nothing changed since its last backup. Returns the newest backup, or null if it never ran. */
export function backUp(id, reason) {
  return inTurn(async () => {
    try {
      const saved = await save(id, reason);
      problems.delete(id);
      return saved;
    } catch (error) {
      if (error.waiting) throw error; // Appyard itself is still starting.
      // An app that was deleted in the meantime is not a problem.
      const apps = await api('GET', 'projects').catch(() => null);
      const app = apps?.find((one) => one.id === id);
      if (apps && !app) {
        problems.delete(id);
        return null;
      }
      problems.set(id, { title: app?.title ?? id, message: error.message, at: Date.now() });
      throw new Notice(`The backup did not work: ${error.message}`);
    }
  });
}

/** A line for the person for each app whose last backup failed. It stays until a backup of that same app works. */
export const backupProblem = () => [...problems.values()]
  .map(({ title, message }) => `\nTell the person: the last backup of "${title}" did not work. ${message}`).join('');

/** For an app that is deleted. */
export const forgetProblem = (id) => problems.delete(id);

const busy = (app) => ['queued', 'building', 'deploying', 'restoring'].includes(app.status);

/** Saves a new version once it runs, without keeping anyone waiting. */
export async function backUpWhenRunning(id, reason) {
  if (!isLocal) return;
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      const app = await api('GET', `projects/${id}`);
      if (app.status === 'ready') await backUp(id, reason);
      if (!busy(app)) return;
      await sleep(2000);
    }
  } catch (error) {
    console.error(error.message);
  }
}

/** Saves versions that came about in another way, and the data that people entered as often as they chose. */
async function sweep() {
  if (!(await reachable())) return;
  const apps = await api('GET', 'projects');
  for (const id of problems.keys()) if (!apps.some((app) => app.id === id)) problems.delete(id);
  for (const app of apps) {
    if (busy(app) || !app.commit) continue;
    const [last] = await backupsOf(app.id);
    // Claude Desktop can run this extension twice, and the other one may have made the backup.
    if (last && Date.parse(last.savedAt) > problems.get(app.id)?.at) problems.delete(app.id);
    const newVersion = last?.commit !== app.commit;
    if (!newVersion && Date.now() - Math.max(Date.parse(last.savedAt), checked.get(app.id) ?? 0) < planOf(app).every) continue;
    await backUp(app.id, newVersion ? 'This version' : planOf(app).label).catch((error) => console.error(error.message));
  }
}

export function startSweeping() {
  if (!isLocal) return;
  const again = () => sweep().catch((error) => console.error(error.message)).finally(() => setTimeout(again, SWEEP_MS).unref());
  setTimeout(again, 60_000).unref();
}

// ---- putting back ----

/** Puts back the code and the data of a backup and starts the app. Also works for an app that was deleted. */
export async function restore(id, name) {
  const backup = (await backupsOf(id)).find((b) => b.name === name);
  await api('POST', `projects/${id}/restore`, { title: backup.title, settings: backup.settings });
  try {
    // After deleting an app its folder is gone. The apps' folder itself belongs to root.
    const folder = await run(inContainer(['--user', '0', '-v', 'appyard_files:/files'], ['mkdir', '-p', '-m', '0777', `/files/appyard-apps/app-${id}`]));
    if (folder.code) throw new Error(folder.errors);
    const { code, errors } = await run(inContainer([
      '--user', '1000:1000', '-e', `APP_ID=${id}`, ...mount(`appyard-apps/app-${id}`, '/data'), ...mount('appyard/git', '/git'),
    ], ['node', 'backup.mjs', 'restore']), { input: backup.path });
    if (code) throw new Error(errors || `Docker stopped with code ${code}`);
  } catch (error) {
    await api('POST', `projects/${id}/restored`, { problem: error.message });
    throw new Notice(`The backup was not put back, and the app stays as it was. ${error.message}`);
  }
  return api('POST', `projects/${id}/restored`, { commit: backup.commit, note: `Went back to the backup of ${name}` });
}

// Packs one app into a single file, or puts it back. The Claude Desktop extension runs this in a container of
// its own: no network, and only this app's folder in reach. An app decides what its files are called and what
// they contain, so nothing here follows links, and no code of the app runs.
//   backup.mjs save      /data, /repository -> archive on stdout, or exit code 3 when nothing changed
//   backup.mjs restore   archive on stdin   -> /data, /git/restore-ID.bundle
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { backup as copyDatabase, DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

const UNCHANGED = 3;
const work = await mkdtemp('/tmp/backup-');
const git = (...args) => execFileSync('git', ['-c', 'safe.directory=*', '-C', '/repository', ...args], { maxBuffer: 1 << 30 });

async function isDatabase(path) {
  const file = await open(path);
  try {
    const { buffer } = await file.read(Buffer.alloc(16), 0, 16, 0);
    return buffer.toString('latin1') === 'SQLite format 3\0';
  } finally {
    await file.close();
  }
}

const statOf = (path) => lstat(path, { bigint: true }).catch((error) => { if (error.code !== 'ENOENT') throw error; });

/**
 * Copies files that belong together, again if one was written to meanwhile. Returns whether that worked out.
 * This takes no locks, because an app that finds its database locked can fail.
 */
async function copySteady(from, to, names) {
  const look = () => Promise.all(names.map((name) => statOf(`${from}/${name}`)));
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(200);
    const before = await look();
    const now = BigInt(Date.now()) * 1_000_000n;
    for (const [index, name] of names.entries()) {
      await rm(`${to}/${name}`, { force: true });
      // A file can disappear while the app runs.
      if (before[index]?.isFile()) await copyFile(`${from}/${name}`, `${to}/${name}`).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
    const after = await look();
    // File times are not exact, so a file that was changed just now could change again without showing it.
    const same = names.every((_, n) => before[n]?.mtimeNs === after[n]?.mtimeNs && before[n]?.size === after[n]?.size && before[n]?.ino === after[n]?.ino);
    if (same && before.every((file) => !file || now - file.mtimeNs > 50_000_000n)) return true;
  }
  return false;
}

/** Copies a database that never rests, as it is at one moment. */
async function snapshot(from, to) {
  const database = new DatabaseSync(from, { readOnly: true, timeout: 5000 });
  try {
    await copyDatabase(database, to, { rate: 1000 });
  } finally {
    database.close();
  }
}

/** Copies files and folders, and skips links and anything else. */
async function copyFolder(from, to) {
  await mkdir(to, { recursive: true });
  const entries = await readdir(from, { withFileTypes: true });
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  for (const entry of entries) if (entry.isDirectory()) await copyFolder(`${from}/${entry.name}`, `${to}/${entry.name}`);
  for (const name of [...files]) {
    if (!(await isDatabase(`${from}/${name}`).catch(() => false))) continue;
    // Recent changes can still be in a file next to the database.
    const extra = [`${name}-wal`, `${name}-journal`];
    if (!(await copySteady(from, to, [name, ...extra]))) {
      for (const file of extra) await rm(`${to}/${file}`, { force: true });
      await rm(`${to}/${name}`, { force: true });
      await snapshot(`${from}/${name}`, `${to}/${name}`);
    }
    for (const done of [name, `${name}-shm`, ...extra]) files.delete(done);
  }
  for (const name of files) await copySteady(from, to, [name]);
}

async function addToHash(hash, folder, name = '') {
  const entries = await readdir(folder, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${folder}/${entry.name}`;
    hash.update(JSON.stringify([`${name}/${entry.name}`, entry.isDirectory()]));
    if (entry.isDirectory()) await addToHash(hash, path, `${name}/${entry.name}`);
    else for await (const chunk of createReadStream(path)) hash.update(chunk);
  }
}

async function save() {
  const about = JSON.parse(process.env.ABOUT);
  await mkdir(`${work}/data`);
  if (existsSync('/data')) await copyFolder('/data', `${work}/data`);
  const hash = createHash('sha256');
  await addToHash(hash, `${work}/data`);
  const data = hash.digest('hex');
  if (process.env.LAST === `${about.commit}:${data}`) return UNCHANGED;

  writeFileSync(`${work}/app.json`, JSON.stringify({ format: 1, ...about, data }, null, 2));
  git('bundle', 'create', '-q', `${work}/history.bundle`, 'refs/heads/main');
  await mkdir(`${work}/code`);
  execFileSync('tar', ['-xf', '-', '-C', `${work}/code`], { input: git('archive', '--format=tar', about.commit) });
  // app.json comes first, so that it can be read without unpacking everything.
  return spawnSync('tar', ['-C', work, '-czf', '-', 'app.json', 'code', 'data', 'history.bundle'], { stdio: ['ignore', 'inherit', 'inherit'] }).status ?? 1;
}

async function restore() {
  const { status } = spawnSync('tar', ['-C', work, '--no-same-owner', '-xzf', '-'], { stdio: 'inherit' });
  if (status) throw new Error('This backup file is damaged');
  if (JSON.parse(readFileSync(`${work}/app.json`, 'utf8')).id !== process.env.APP_ID) throw new Error('This backup is of another app');
  execFileSync('git', ['bundle', 'list-heads', `${work}/history.bundle`], { stdio: 'ignore' });

  // Everything is unpacked and looks right, so only now replace what is there.
  const bundle = `/git/restore-${process.env.APP_ID}.bundle`;
  await copyFile(`${work}/history.bundle`, `${bundle}.new`);
  await rename(`${bundle}.new`, bundle);
  for (const name of await readdir('/data')) await rm(`/data/${name}`, { recursive: true, force: true });
  await copyFolder(`${work}/data`, '/data');
  return 0;
}

// An app could try to keep this busy forever.
setTimeout(() => { console.error('It took too long'); process.exit(1); }, 15 * 60_000).unref();
try {
  process.exitCode = await { save, restore }[process.argv[2]]();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

// Reads and commits files in a bare repository. Nothing is ever checked out, so a file's name or content
// cannot touch this server's own files.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';

const MAX_FILES = 200;
const MAX_FILE_READ = 200_000;
const MAX_TOTAL_READ = 1_000_000;
const identity = {
  GIT_AUTHOR_NAME: 'Appyard', GIT_AUTHOR_EMAIL: 'appyard@localhost',
  GIT_COMMITTER_NAME: 'Appyard', GIT_COMMITTER_EMAIL: 'appyard@localhost',
};

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

function run(repository, args, { input, env, allowFailure } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', repository, ...args], { env: { PATH: process.env.PATH, HOME: '/tmp', ...identity, ...env } });
    const out = [];
    let errors = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { errors += d; });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (code) => {
      if (code && !allowFailure) reject(new Error(`git ${args[0]}: ${errors.trim()}`));
      else resolve(code ? null : Buffer.concat(out));
    });
    child.stdin.end(input);
  });
}
const line = async (...args) => (await run(...args))?.toString().trim();

function checkPath(path) {
  const parts = typeof path === 'string' ? path.split('/') : [];
  const fine = parts.length && path.length <= 200 && !/[\x00-\x1f\\]/.test(path)
    && parts.every((part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && part !== 'node_modules');
  if (!fine) throw invalid(`"${path}" is not a usable file path. Use paths like public/style.css, without node_modules`);
  return path;
}

/** Adds, replaces and deletes files on top of the latest version. Returns the resulting commit. */
export async function commitFiles(repository, { files = [], deleted = [], message }) {
  if (!Array.isArray(files) || !Array.isArray(deleted) || files.length + deleted.length > MAX_FILES) {
    throw invalid(`Send at most ${MAX_FILES} files`);
  }
  for (const file of files) {
    checkPath(file?.path);
    if (typeof file.content !== 'string') throw invalid(`"${file.path}" has no content`);
  }
  deleted.forEach(checkPath);

  const parent = await line(repository, ['rev-parse', '-q', '--verify', 'refs/heads/main'], { allowFailure: true });
  const index = `/tmp/index-${randomUUID()}`;
  const env = { GIT_INDEX_FILE: index };
  try {
    if (parent) await run(repository, ['read-tree', parent], { env });
    const entries = deleted.map((path) => `0 ${'0'.repeat(40)}\t${path}\n`);
    for (const { path, content, encoding } of files) {
      const blob = await line(repository, ['hash-object', '-w', '--stdin'], { input: Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8') });
      entries.push(`100644 ${blob}\t${path}\n`);
    }
    await run(repository, ['update-index', '--add', '--replace', '--index-info'], { env, input: entries.join('') });
    const tree = await line(repository, ['write-tree'], { env });
    if (parent && tree === await line(repository, ['rev-parse', `${parent}^{tree}`])) return { commit: parent };
    if (!(await run(repository, ['ls-tree', tree])).length) throw invalid('An app needs at least one file');
    const commit = await line(repository, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], { input: message });
    await run(repository, ['update-ref', 'refs/heads/main', commit, parent ?? '0'.repeat(40)]);
    return { commit };
  } finally {
    await rm(index, { force: true });
  }
}

/**
 * Makes an earlier commit the latest version again, as a new commit on top. A repository that was deleted gets
 * its history back first, from the bundle that a backup contains.
 */
export async function restoreCommit(repository, { commit, message, bundle }) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw invalid('Not a commit');
  if (existsSync(bundle)) {
    await run(repository, ['-c', 'fetch.fsckObjects=true', 'fetch', '-q', bundle, 'refs/heads/main:refs/restored']);
  }
  let latest = await line(repository, ['rev-parse', '-q', '--verify', 'refs/heads/main'], { allowFailure: true });
  if (!latest) {
    latest = await line(repository, ['rev-parse', '--verify', 'refs/restored']);
    await run(repository, ['update-ref', 'refs/heads/main', latest, '0'.repeat(40)]);
  }
  const tree = await line(repository, ['rev-parse', '--verify', `${commit}^{tree}`]);
  if (tree !== await line(repository, ['rev-parse', `${latest}^{tree}`])) {
    const restored = await line(repository, ['commit-tree', tree, '-p', latest], { input: message });
    await run(repository, ['update-ref', 'refs/heads/main', restored, latest]);
    latest = restored;
  }
  await run(repository, ['update-ref', '-d', 'refs/restored']);
  await rm(bundle, { force: true });
  return { commit: latest };
}

/** The latest version's text files. Large and binary files are only named. */
export async function readFiles(repository) {
  const files = [];
  const skipped = [];
  const listing = await run(repository, ['ls-tree', '-r', '-l', '-z', 'main'], { allowFailure: true });
  let total = 0;
  for (const entry of (listing ?? '').toString().split('\0').filter(Boolean)) {
    const [meta, path] = [entry.slice(0, entry.indexOf('\t')), entry.slice(entry.indexOf('\t') + 1)];
    const [, type, blob, size] = meta.split(/\s+/);
    const small = type === 'blob' && Number(size) <= MAX_FILE_READ && total + Number(size) <= MAX_TOTAL_READ;
    const content = small ? await run(repository, ['cat-file', 'blob', blob]) : null;
    if (!content || content.includes(0)) {
      skipped.push(path);
      continue;
    }
    total += content.length;
    files.push({ path, content: content.toString() });
  }
  return { files, skipped };
}

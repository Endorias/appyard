// Builds appyard.mcpb in the top folder: the extension plus the Appyard files that it sets up on the computer.
// The result is committed so that people can download it. Build and commit it again after changing the code.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { build } from 'esbuild';

process.chdir(import.meta.dirname);
const bundle = 'dist/bundle';
await rm('dist', { recursive: true, force: true });
await mkdir(`${bundle}/server`, { recursive: true });

await build({
  entryPoints: ['src/index.mjs'], outfile: `${bundle}/server/index.mjs`,
  bundle: true, platform: 'node', format: 'esm', target: 'node20',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});

// Only files that Git knows, so a local .env with keys can never end up in the bundle.
const files = execFileSync('git', ['ls-files', '-z', '--', ':!desktop', ':!README.md', ':!DEVELOPERS.md', ':!appyard.mcpb', ':!.gitignore', ':!.gitattributes', ':!.github'], { cwd: '..' })
  .toString().split('\0').filter(Boolean);
for (const file of files) {
  await mkdir(dirname(`${bundle}/appyard/${file}`), { recursive: true });
  await cp(`../${file}`, `${bundle}/appyard/${file}`);
}

const { version } = JSON.parse(await readFile('../server/package.json', 'utf8'));
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
await writeFile(`${bundle}/manifest.json`, JSON.stringify({ ...manifest, version }, null, 2));
await cp('icon.png', `${bundle}/icon.png`);
execFileSync('npx', ['mcpb', 'pack', bundle, '../appyard.mcpb'], { stdio: 'inherit' });

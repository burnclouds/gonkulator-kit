// Copies the kit into an app: node tools/vendor.mjs <app/kit folder> [--force]
// Writes KIT_HASH, which the app's tests compare. Refuses when KIT_VERSION and records.js differ, when the target was
// edited by hand (unless --force), and in a git repository when the kit has uncommitted changes.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'));
// The app's copy is flat, so no two of these folders may hold a file of the same name.
const CORE = join(ROOT, 'kit', 'core');
const FOLDERS = ['core', 'ui', 'offline'].map(name => join(ROOT, 'kit', name));
const HASH = 'KIT_HASH';

const stop = message => {
  console.error(message);
  process.exit(1);
};

// The same as `kitHash` in the app's tests: every file but KIT_HASH, by name, length and bytes.
function kitHash(folder) {
  const hash = createHash('sha256');
  for (const name of readdirSync(folder).filter(f => f !== HASH).sort()) {
    const bytes = readFileSync(join(folder, name));
    hash.update(`${name}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return hash.digest('hex');
}

// The commit the kit is at, or null where the kit is not itself a git repository.
function commit() {
  const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    if (realpathSync(git('rev-parse', '--show-toplevel')) !== ROOT) return null;
  } catch {
    return null;
  }
  if (git('status', '--porcelain', '--', 'kit', 'KIT_VERSION')) stop('The kit has uncommitted changes. Commit them first.');
  return git('rev-parse', 'HEAD');
}

const args = process.argv.slice(2);
const force = args.includes('--force');
const folders = args.filter(arg => arg !== '--force');
if (folders.length !== 1 || folders[0].startsWith('-')) stop('Use: node tools/vendor.mjs <app/kit folder> [--force]');
const target = resolve(folders[0]);

const sources = new Map();
for (const folder of FOLDERS) {
  for (const name of readdirSync(folder).filter(f => /\.m?js$/.test(f))) {
    if (sources.has(name)) stop(`The kit holds two files named ${name}. Nothing was copied.`);
    sources.set(name, join(folder, name));
  }
}
const names = [...sources.keys(), 'KIT_VERSION'];

const version = readFileSync(join(ROOT, 'KIT_VERSION'), 'utf8').trim();
const { KIT_VERSION } = await import(pathToFileURL(join(CORE, 'records.js')));
if (KIT_VERSION !== version) stop(`KIT_VERSION says ${version} and records.js says ${KIT_VERSION}. Nothing was copied.`);
const at = commit();

const held = existsSync(target) ? readdirSync(target, { withFileTypes: true }) : [];
if (held.some(entry => !entry.isFile())) stop(`${target} holds folders, so it is not a copy of the kit.`);
const clean = held.some(entry => entry.name === HASH)
  && readFileSync(join(target, HASH), 'utf8').trim() === kitHash(target);
if (held.length && !clean && !force) {
  stop(`${target} was edited by hand: its files do not match ${HASH}. Use --force to overwrite.`);
}

mkdirSync(target, { recursive: true });
for (const [name, from] of sources) copyFileSync(from, join(target, name));
copyFileSync(join(ROOT, 'KIT_VERSION'), join(target, 'KIT_VERSION'));
const others = held.map(entry => entry.name).filter(name => name !== HASH && !names.includes(name));
// An unedited copy holds only what was vendored, so what the kit no longer has goes. Otherwise nothing is deleted.
if (clean) for (const name of others) rmSync(join(target, name));
else if (others.length) console.log(`Left in place, and counted in ${HASH}: ${others.join(', ')}`);
writeFileSync(join(target, HASH), `${kitHash(target)}\n`);

console.log(`Kit ${version} copied to ${target}.`);
console.log(at ? `Source commit ${at}.` : 'The kit is not a git repository, so there is no commit to name.');

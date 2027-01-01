// tools/vendor.mjs, run on a copy of the kit so that the version can be spoiled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILES = [
  'KIT_HASH', 'KIT_VERSION', 'backends.js', 'envelopes.js', 'help-build.mjs', 'helptext.js', 'helpview.js', 'merge.js',
  'records.js', 'store.js', 'sw-stamp.mjs', 'sw-template.js', 'theme.js', 'update.js', 'updatebox.js',
];

// The algorithm of the app's `kitHash`.
function kitHash(folder) {
  const hash = createHash('sha256');
  for (const name of readdirSync(folder).filter(f => f !== 'KIT_HASH').sort()) {
    const bytes = readFileSync(join(folder, name));
    hash.update(`${name}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return hash.digest('hex');
}

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'vendor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['kit', 'tools', 'KIT_VERSION', 'package.json']) {
    cpSync(join(ROOT, name), join(dir, 'source', name), { recursive: true });
  }
  const target = join(dir, 'app', 'kit');
  const run = (...args) => spawnSync(process.execPath, [join(dir, 'source', 'tools', 'vendor.mjs'), target, ...args], { encoding: 'utf8' });
  return { dir, target, run };
}

test('it copies the kit and writes the hash the app checks', t => {
  const { target, run } = sandbox(t);
  const done = run();
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(readdirSync(target).sort(), FILES);
  assert.equal(readFileSync(join(target, 'KIT_HASH'), 'utf8').trim(), kitHash(target));
  assert.equal(readFileSync(join(target, 'merge.js'), 'utf8'), readFileSync(join(ROOT, 'kit/core/merge.js'), 'utf8'));
  assert.equal(run().status, 0);
});

test('it refuses when the constant and KIT_VERSION differ, forced or not', t => {
  const { dir, target, run } = sandbox(t);
  writeFileSync(join(dir, 'source', 'KIT_VERSION'), '9.9.9\n');
  for (const args of [[], ['--force']]) {
    const done = run(...args);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /9\.9\.9/);
  }
  assert.equal(existsSync(target), false);
});

test('it refuses a target edited by hand, unless forced', t => {
  const { target, run } = sandbox(t);
  run();
  writeFileSync(join(target, 'merge.js'), 'edited');
  const done = run();
  assert.equal(done.status, 1);
  assert.match(done.stderr, /edited/);
  assert.equal(readFileSync(join(target, 'merge.js'), 'utf8'), 'edited');
  assert.equal(run('--force').status, 0);
  assert.equal(readFileSync(join(target, 'KIT_HASH'), 'utf8').trim(), kitHash(target));
});

test('a folder with files and no hash counts as edited; forced, other files are left alone', t => {
  const { target, run } = sandbox(t);
  run();
  rmSync(join(target, 'KIT_HASH'));
  writeFileSync(join(target, 'mine.txt'), 'keep');
  assert.equal(run().status, 1);
  const forced = run('--force');
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /mine\.txt/);
  assert.equal(readFileSync(join(target, 'mine.txt'), 'utf8'), 'keep');
});

test('a module the kit no longer has is removed from an unedited copy', t => {
  const { target, run } = sandbox(t);
  run();
  writeFileSync(join(target, 'old.js'), 'was vendored');
  writeFileSync(join(target, 'KIT_HASH'), `${kitHash(target)}\n`);
  assert.equal(run().status, 0);
  assert.deepEqual(readdirSync(target).sort(), FILES);
});

test('two files of one name in the kit are refused, as the copy is flat', t => {
  const { dir, target, run } = sandbox(t);
  writeFileSync(join(dir, 'source', 'kit', 'ui', 'update.js'), 'clash');
  const done = run();
  assert.equal(done.status, 1);
  assert.match(done.stderr, /update\.js/);
  assert.equal(existsSync(target), false);
});

test('the copied stamp tool works from inside an app, and the copied modules load', async t => {
  const { dir, run } = sandbox(t);
  assert.equal(run().status, 0);
  const app = join(dir, 'app');
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(app, 'index.html'), '<!DOCTYPE html>');
  const at = name => import(pathToFileURL(join(app, 'kit', name)));
  const { checkApp, stampApp } = await at('sw-stamp.mjs');
  await at('update.js');
  await at('updatebox.js');
  stampApp({ app, id: 'example-app' });
  assert.deepEqual(checkApp({ app, id: 'example-app' }), []);
  // As the adoption steps write it, with a URL for the folder.
  mkdirSync(join(dir, 'tools'));
  writeFileSync(join(dir, 'tools', 'sw-version.mjs'), `import { stampApp } from '../app/kit/sw-stamp.mjs';
console.log(stampApp({ app: new URL('../app/', import.meta.url), id: 'example-app', skip: [] }));
`);
  const script = spawnSync(process.execPath, [join(dir, 'tools', 'sw-version.mjs')], { encoding: 'utf8' });
  assert.equal(script.status, 0, script.stderr);
  assert.deepEqual(checkApp({ app: pathToFileURL(`${app}/`), id: 'example-app' }), []);
  const worker = readFileSync(join(app, 'sw.js'), 'utf8');
  for (const name of ['kit/update.js', 'kit/updatebox.js', 'kit/merge.js']) assert.ok(worker.includes(`"${name}"`), name);
  for (const name of ['kit/sw-stamp.mjs', 'kit/sw-template.js', 'kit/KIT_HASH']) assert.ok(!worker.includes(`"${name}"`), name);
});

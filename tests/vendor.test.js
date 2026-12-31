// tools/vendor.mjs, run on a copy of the kit so that the version can be spoiled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILES = ['KIT_HASH', 'KIT_VERSION', 'backends.js', 'envelopes.js', 'merge.js', 'records.js', 'store.js'];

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

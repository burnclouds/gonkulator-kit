// The offline copy of an app: a small made-up app is stamped by kit/offline/sw-stamp.mjs, and the worker it writes
// is run against made-up caches and a made-up server (0.6.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

import { checkApp, stampApp } from '../kit/offline/sw-stamp.mjs';

const ID = 'example-app';
const SCOPE = 'https://example.test/thing/';
const SHIPPED = ['css/app.css', 'index.html', 'js/build.js', 'js/main.js', 'js/other.js'];
const NOT_SHIPPED = ['kit/KIT_HASH', 'kit/KIT_VERSION', 'kit/sw-template.js', 'kit/sw-stamp.mjs', 'local.json'];

const put = (app, path, text) => {
  mkdirSync(dirname(join(app, path)), { recursive: true });
  writeFileSync(join(app, path), text);
};
function fixture() {
  const app = mkdtempSync(join(tmpdir(), 'offline-'));
  process.on('exit', () => rmSync(app, { recursive: true, force: true }));
  for (const path of [...SHIPPED.filter(p => p !== 'js/build.js'), ...NOT_SHIPPED]) put(app, path, `/* ${path} */\n`);
  return app;
}
const OPTIONS = app => ({ app, id: ID, skip: ['local.json'] });
const APP = fixture();
stampApp(OPTIONS(APP));
const content = (app, path) => readFileSync(join(app, path === './' ? 'index.html' : path));
const versionOf = app => readFileSync(join(app, 'sw.js'), 'utf8').match(/const VERSION = "([^"]*)"/)[1];
const listOf = app => JSON.parse(readFileSync(join(app, 'sw.js'), 'utf8').match(/const FILES = (\[[\s\S]*?\]);/)[1]);

function run({ missing = [], existing = [], altered = [], app = APP, source = readFileSync(join(app, 'sw.js'), 'utf8') } = {}) {
  const stores = new Map(existing.map(name => [name, new Map()]));
  const listeners = {};
  const state = { skipped: false, claimed: false, fetched: [], offline: false, altered };
  const response = url => {
    const path = url.slice(SCOPE.length) || './';
    const ok = !missing.includes(path);
    let body = ok ? content(app, path) : Buffer.from('not found');
    if (state.altered.includes(path)) body = Buffer.concat([body, Buffer.from('changed')]);
    return {
      url, ok, status: ok ? 200 : 404, body, clone() { return this; },
      async arrayBuffer() { return Uint8Array.from(body).buffer; },
    };
  };
  const key = r => (typeof r === 'string' ? new URL(r, SCOPE).href : r.url);
  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(r, res) { map.set(key(r), res); },
      async match(r) { return map.get(key(r)); },
      async delete(r) { return map.delete(key(r)); },
    };
  };
  const fetch = async request => {
    const url = key(request);
    state.fetched.push(url);
    if (state.offline) throw new TypeError('offline');
    return response(url);
  };
  class Request {
    constructor(url, init = {}) { this.url = new URL(url, SCOPE).href; this.cache = init.cache; this.method = 'GET'; }
  }
  const self = {
    registration: { scope: SCOPE }, location: new URL('sw.js', SCOPE),
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => { state.skipped = true; },
    clients: { claim: () => { state.claimed = true; } },
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async name => stores.delete(name) };
  vm.runInNewContext(source, {
    self, caches, fetch, Request, URL, Promise, TextEncoder, crypto: globalThis.crypto,
  });

  const dispatch = async (type, event = {}) => {
    const waits = [];
    let answer;
    listeners[type]({ waitUntil: p => waits.push(p), respondWith: p => { answer = p; }, ...event });
    const result = answer === undefined ? undefined : await answer;
    await Promise.all(waits);
    return result;
  };
  const get = (url, extra = {}) => dispatch('fetch', { request: { url: new URL(url, SCOPE).href, method: 'GET', ...extra } });
  const drop = path => { for (const map of stores.values()) map.delete(new URL(path, SCOPE).href); };
  return { stores, state, dispatch, get, drop };
}

const cached = stores => [...stores.values()].flatMap(m => [...m.keys()]).sort();
const under = paths => paths.map(p => new URL(p, SCOPE).href).sort();

test('the list of cached files is what the app ships, less what is skipped', () => {
  assert.deepEqual(listOf(APP), ['./', ...SHIPPED]);
});

test('the same files give the same stamp, a changed one a new stamp, and the build file names it', () => {
  const app = fixture();
  const first = stampApp(OPTIONS(app));
  assert.match(first.version, /^[0-9a-f]{12}$/);
  assert.deepEqual(first.added, SHIPPED);
  assert.equal(readFileSync(join(app, 'js/build.js'), 'utf8'), `export const BUILD = '${first.version}';\n`);
  assert.deepEqual(stampApp(OPTIONS(app)), { version: first.version, added: [], removed: [] });
  rmSync(join(app, 'js/build.js'));
  assert.equal(stampApp(OPTIONS(app)).version, first.version);
  put(app, 'js/main.js', 'changed');
  assert.notEqual(stampApp(OPTIONS(app)).version, first.version);
  rmSync(join(app, 'js/other.js'));
  assert.deepEqual(stampApp(OPTIONS(app)).removed, ['js/other.js']);
});

test('an app can see that its stamp is out of date, without anything being written', () => {
  const app = fixture();
  assert.notDeepEqual(checkApp(OPTIONS(app)), []);
  assert.equal(existsSync(join(app, 'sw.js')), false);
  assert.equal(existsSync(join(app, 'js/build.js')), false);
  stampApp(OPTIONS(app));
  assert.deepEqual(checkApp(OPTIONS(app)), []);
  put(app, 'js/main.js', 'changed');
  assert.deepEqual(checkApp(OPTIONS(app)), ['sw.js', 'js/build.js']);
});

test('the build file can be elsewhere', async () => {
  const app = fixture();
  stampApp({ ...OPTIONS(app), build: 'gen/stamp.js' });
  assert.ok(listOf(app).includes('gen/stamp.js'));
  const sw = run({ app });
  await sw.dispatch('install');
  assert.equal(cached(sw.stores).length, SHIPPED.length + 1);
});

test('an id is needed, and the build file cannot be skipped', () => {
  const app = fixture();
  assert.throws(() => stampApp({ app }), /id/);
  assert.throws(() => stampApp({ ...OPTIONS(app), skip: ['js/build.js'] }), /build/);
});

test('two apps at one address do not delete each other’s copies', async () => {
  const app = fixture();
  stampApp({ ...OPTIONS(app), id: 'other-example' });
  const mine = `other-example:${SCOPE}:shell:old`;
  const sw = run({ existing: [mine] });
  await sw.dispatch('install');
  await sw.dispatch('activate');
  assert.ok(sw.stores.has(mine));
  const other = run({ app, existing: [mine] });
  await other.dispatch('install');
  await other.dispatch('activate');
  assert.ok(!other.stores.has(mine));
});

test('the cache is named for the app, the folder and the version', async () => {
  const sw = run();
  await sw.dispatch('install');
  const version = versionOf(APP);
  assert.deepEqual([...sw.stores.keys()], [`${ID}:${SCOPE}:shell:${version}`]);
});

test('install caches every file, without taking over', async () => {
  const sw = run();
  await sw.dispatch('install');
  assert.deepEqual(cached(sw.stores), under(['./', ...SHIPPED]));
  await sw.dispatch('activate');
  assert.equal(sw.state.skipped, false);
  assert.equal(sw.state.claimed, false);
});

test('install fails without a file, or with one that is not this version, and keeps none', async () => {
  for (const bad of [{ missing: ['js/main.js'] }, { altered: ['js/main.js'] }, { altered: ['./'] },
    { altered: ['js/build.js'] }]) {
    const sw = run(bad);
    await assert.rejects(sw.dispatch('install'));
    assert.deepEqual(cached(sw.stores), [], JSON.stringify(bad));
  }
});

test('activate deletes only old caches of this app and folder', async () => {
  const others = [
    'other-app', `${ID}:https://example.test/other/:shell:old`, `other:${SCOPE}:shell:old`,
    `${ID}:${SCOPE}sub/:shell:old`,
  ];
  const old = `${ID}:${SCOPE}:shell:old`;
  const sw = run({ existing: [...others, old] });
  await sw.dispatch('install');
  await sw.dispatch('activate');
  const names = [...sw.stores.keys()];
  assert.ok(others.every(n => names.includes(n)), names.join());
  assert.ok(!names.includes(old));
});

test('cached files answer offline', async () => {
  const sw = run();
  await sw.dispatch('install');
  sw.state.offline = true;
  for (const path of ['./', ...SHIPPED]) assert.ok((await sw.get(path)).ok, path);
  for (const path of ['./?x=1', './#a/1', 'index.html?x']) assert.ok((await sw.get(path, { mode: 'navigate' })).ok, path);
});

test('nothing else is answered or stored', async () => {
  const sw = run();
  await sw.dispatch('install');
  const before = cached(sw.stores);
  for (const url of [
    'data.json', 'sw.js', 'kit/KIT_HASH', 'kit/sw-stamp.mjs', 'local.json', '../spike/', 'js/main.js?x', 'https://elsewhere.test/thing/js/main.js',
    'https://www.googleapis.com/drive/v3/files',
  ]) assert.equal(await sw.get(url), undefined, url);
  for (const method of ['POST', 'HEAD', 'PUT']) assert.equal(await sw.get('js/main.js', { method }), undefined, method);
  assert.deepEqual(cached(sw.stores), before);
});

test('it takes over only when told', async () => {
  const sw = run();
  await sw.dispatch('message', { data: 'something' });
  assert.equal(sw.state.skipped, false);
  await sw.dispatch('message', { data: 'skip-waiting' });
  assert.equal(sw.state.skipped, true);
});

test('a file gone from the cache brings the whole set back', async () => {
  const sw = run();
  await sw.dispatch('install');
  for (const path of ['js/main.js', 'js/other.js']) sw.drop(path);
  assert.ok((await sw.get('js/main.js')).ok);
  assert.deepEqual(cached(sw.stores), under(['./', ...SHIPPED]));
});

test('if the server has moved on, the old set is dropped rather than mixed', async () => {
  const sw = run();
  await sw.dispatch('install');
  sw.drop('js/other.js');
  sw.state.altered = ['js/main.js'];
  assert.ok((await sw.get('./', { mode: 'navigate' })).ok);
  assert.deepEqual(cached(sw.stores), []);
  assert.ok((await sw.get('js/main.js')).body.toString().endsWith('changed'));
});

test('offline, an incomplete set is kept for what it can still do', async () => {
  const sw = run();
  await sw.dispatch('install');
  sw.drop('js/other.js');
  sw.state.offline = true;
  assert.ok((await sw.get('./', { mode: 'navigate' })).ok);
  assert.ok(cached(sw.stores).includes(new URL('js/main.js', SCOPE).href));
});

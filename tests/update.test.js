// Taking a new version of the app: only when asked, and never over something typed (0.6.0).
import test from 'node:test';
import assert from 'node:assert/strict';

import { openUpdates } from '../kit/core/update.js';
import { container, tick, worker } from './update-fakes.js';

function open(options, blocked = () => '') {
  const sw = container(options);
  const done = { reloads: 0 };
  const updates = openUpdates({ serviceWorker: sw, reload: () => { done.reloads += 1; }, blocked });
  return { sw, done, updates };
}

test('the worker is registered by a relative path, never from the HTTP cache', async () => {
  const { sw, updates } = open();
  await tick();
  assert.deepEqual(sw.asked, [{ url: 'sw.js', options: { updateViaCache: 'none' } }]);
  assert.equal(updates.state().kind, '');
});

test('no service worker, or one that will not register, is not an error', async () => {
  const none = openUpdates({ serviceWorker: undefined, reload: () => {}, blocked: () => '' });
  none.apply();
  const { updates } = open({ fails: true });
  await tick();
  assert.equal(none.state().kind, '');
  assert.equal(updates.state().kind, '');
});

test('a first install says nothing', async () => {
  const { sw, updates } = open({ active: null });
  await tick();
  const first = sw.arrive();
  assert.equal(updates.state().kind, '');
  first.to('activated');
  assert.equal(updates.state().kind, '');
});

test('a waiting version is ready, whether found now or already there, controlled page or not', async () => {
  const already = open({ waiting: worker('installed') });
  await tick();
  assert.equal(already.updates.state().kind, 'ready');
  const hard = container({ waiting: worker('installed') });
  hard.controller = null;
  const updates = openUpdates({ serviceWorker: hard, reload: () => {}, blocked: () => '' });
  await tick();
  assert.equal(updates.state().kind, 'ready');
  const { sw, updates: found, done } = open();
  await tick();
  let changes = 0;
  found.onChange(() => { changes += 1; });
  const next = sw.arrive();
  assert.equal(found.state().kind, 'ready');
  assert.ok(changes);
  assert.deepEqual(next.posted, []);
  assert.equal(done.reloads, 0);
});

test('one still installing when the page asks is watched', async () => {
  const installing = worker('installing');
  const { sw, updates } = open({ installing });
  await tick();
  sw.registration.waiting = installing;
  installing.to('installed');
  assert.equal(updates.state().kind, 'ready');
});

test('pressing it tells that worker to take over, and reloads once when it has', async () => {
  const waiting = worker('installed');
  const { sw, done, updates } = open({ waiting });
  await tick();
  updates.apply();
  assert.deepEqual(waiting.posted, ['skip-waiting']);
  assert.equal(done.reloads, 0);
  waiting.to('activating');
  assert.equal(done.reloads, 0);
  waiting.to('activated');
  sw.fire('controllerchange');
  assert.equal(done.reloads, 1);
});

test('taken over in another tab, this one is told and not reloaded until asked', async () => {
  const waiting = worker('installed');
  const { sw, done, updates } = open({ waiting });
  await tick();
  waiting.to('activating');
  sw.fire('controllerchange');
  waiting.to('activated');
  assert.equal(updates.state().kind, 'elsewhere');
  assert.equal(done.reloads, 0);
  updates.apply();
  assert.equal(done.reloads, 1);
  assert.deepEqual(waiting.posted, []);
});

test('a tab that never saw it waiting is told as well', async () => {
  const { sw, done, updates } = open();
  await tick();
  sw.fire('controllerchange');
  assert.equal(updates.state().kind, 'elsewhere');
  assert.equal(done.reloads, 0);
});

test('a newer version replacing the waiting one is the one then asked for', async () => {
  const waiting = worker('installed');
  const { sw, updates } = open({ waiting });
  await tick();
  const next = sw.arrive();
  waiting.to('redundant');
  assert.equal(updates.state().kind, 'ready');
  updates.apply();
  assert.deepEqual(next.posted, ['skip-waiting']);
});

test('blocked, nothing is asked of the worker, and the reason is given', async () => {
  const waiting = worker('installed');
  let reason = 'Finish first.';
  const { done, updates } = open({ waiting }, () => reason);
  await tick();
  updates.apply();
  assert.deepEqual(waiting.posted, []);
  assert.deepEqual(updates.state(), { kind: 'ready', message: 'Finish first.' });
  reason = '';
  updates.apply();
  assert.deepEqual(waiting.posted, ['skip-waiting']);
  assert.equal(done.reloads, 0);
});

test('something begun while it was taking over stops the reload', async () => {
  const waiting = worker('installed');
  let reason = '';
  const { done, updates } = open({ waiting }, () => reason);
  await tick();
  updates.apply();
  reason = 'Finish first.';
  waiting.to('activated');
  assert.equal(done.reloads, 0);
  assert.deepEqual(updates.state(), { kind: 'elsewhere', message: 'Finish first.' });
  reason = '';
  updates.apply();
  assert.equal(done.reloads, 1);
});

test('the worker script can be named', async () => {
  const sw = container();
  openUpdates({ serviceWorker: sw, script: 'worker.js', reload: () => {}, blocked: () => '' });
  await tick();
  assert.equal(sw.asked[0].url, 'worker.js');
});

// ---------------------------------------------------------------- checking when asked

// `server` is what the next check finds: null (nothing new), 'new', 'broken' or 'down'.
function checking({ server = null, waiting = null, online = true, controlled = true } = {}) {
  const made = { sw: container({ waiting }), done: { reloads: 0 } };
  if (!controlled) made.sw.controller = null;
  const { registration } = made.sw;
  const at = { server, online, checks: 0, found: null };
  registration.update = async () => {
    at.checks += 1;
    if (at.server === 'down') throw new TypeError('Failed to fetch');
    if (!at.server) return registration;
    const next = worker('installing');
    at.found = next;
    registration.installing = next;
    registration.fire('updatefound');
    const good = at.server === 'new';
    setTimeout(() => {
      registration.installing = null;
      if (good) registration.waiting = next;
      next.to(good ? 'installed' : 'redundant');
    }, 10);
    return registration;
  };
  const updates = openUpdates({
    serviceWorker: made.sw, reload: () => { made.done.reloads += 1; }, blocked: () => '',
    online: () => at.online,
  });
  const seen = [];
  updates.onChange(() => { if (seen.at(-1) !== updates.checked()) seen.push(updates.checked()); });
  return { ...made, at, updates, seen };
}

test('a check asks the server, says it is checking, and then that this is the latest', async () => {
  const { at, updates, seen } = checking();
  await tick();
  assert.equal(updates.checked(), '');
  await updates.check();
  assert.equal(at.checks, 1);
  assert.deepEqual(seen, ['checking', 'latest']);
});

test('a check that finds a new version waits for it to install, then it is ready', async () => {
  const { at, done, updates, seen } = checking({ server: 'new' });
  await tick();
  await updates.check();
  assert.deepEqual(seen, ['checking', 'installing', 'found']);
  assert.equal(updates.state().kind, 'ready');
  assert.deepEqual(at.found.posted, []);
  assert.equal(done.reloads, 0);
});

test('a new version that fails to install is not called the latest', async () => {
  const { updates, seen } = checking({ server: 'broken' });
  await tick();
  await updates.check();
  assert.deepEqual(seen, ['checking', 'installing', 'install-failed']);
  assert.equal(updates.state().kind, '');
});

test('one already waiting is reported, and a newer broken one leaves it usable', async () => {
  const waiting = worker('installed');
  const { at, updates } = checking({ waiting });
  await tick();
  await updates.check();
  assert.equal(updates.checked(), 'found');
  at.server = 'broken';
  await updates.check();
  assert.equal(updates.checked(), 'install-failed');
  assert.equal(updates.state().kind, 'ready');
});

test('offline and a failed check are said, and a later check can succeed', async () => {
  const { at, updates } = checking({ server: 'down', online: false });
  await tick();
  await updates.check();
  assert.equal(updates.checked(), 'offline');
  at.online = true;
  await updates.check();
  assert.equal(updates.checked(), 'failed');
  at.server = null;
  await updates.check();
  assert.equal(updates.checked(), 'latest');
});

test('without a service worker, a check says it cannot be made', async () => {
  const updates = openUpdates({ serviceWorker: undefined, reload: () => {}, blocked: () => '' });
  await updates.check();
  assert.equal(updates.checked(), 'unavailable');
});

test('a worker that would not register is tried again by a check', async () => {
  const sw = container({ fails: true });
  const updates = openUpdates({ serviceWorker: sw, reload: () => {}, blocked: () => '', online: () => true });
  await tick();
  await updates.check();
  assert.equal(sw.asked.length, 2);
  assert.equal(updates.checked(), 'failed');
});

test('a new version already in use is not checked past', async () => {
  const { sw, at, updates } = checking();
  await tick();
  sw.fire('controllerchange');
  await updates.check();
  assert.equal(updates.checked(), 'found');
  assert.equal(at.checks, 0);
});

test('a page no worker controls learns that the one it checked for is in use', async () => {
  const { at, updates } = checking({ server: 'new', controlled: false });
  await tick();
  const done = updates.check();
  await tick();
  at.found.to('installed');
  at.found.to('activated');
  await done;
  assert.equal(updates.state().kind, 'elsewhere');
});

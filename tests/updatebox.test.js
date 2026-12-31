// The word that a new version is here, and the version line that asks for one (0.6.0).
import './dom-stub.js';
import test from 'node:test';
import assert from 'node:assert/strict';

import { openUpdates } from '../kit/core/update.js';
import { updateNotice, versionBox, versionLine } from '../kit/ui/updatebox.js';
import { container, tick, worker } from './update-fakes.js';

async function made({ waiting = null, blocked = () => '', update } = {}, words) {
  const sw = container({ waiting });
  sw.registration.update = update ?? (async () => sw.registration);
  const done = { reloads: 0 };
  const updates = openUpdates({ serviceWorker: sw, reload: () => { done.reloads += 1; }, blocked, online: () => true });
  const notice = updateNotice(updates, words);
  const box = versionBox(updates, versionLine('1.2.3', 'abc'), words);
  await tick();
  return {
    sw, done, updates, notice, box,
    line: box.node.find('.version'),
    status: () => box.node.find('.version-status').textContent,
    problem: () => box.node.find('.problem').textContent,
    apply: box.node.find('.version-apply'),
  };
}

test('the version line is the version and the build', () => {
  assert.equal(versionLine('1.2.3', 'abc'), 'Version 1.2.3.abc');
});

test('nothing is shown until there is something to say', async () => {
  const t = await made();
  assert.equal(t.notice.hidden, true);
  assert.equal(t.line.textContent, 'Version 1.2.3.abc');
  assert.equal(t.line.tagName, 'BUTTON');
  assert.equal(t.status(), '');
  assert.equal(t.apply.hidden, true);
});

test('a waiting version is announced, and its button asks for it', async () => {
  const waiting = worker('installed');
  const t = await made({ waiting });
  assert.equal(t.notice.hidden, false);
  assert.match(t.notice.textContent, /new version/);
  const press = t.notice.find('button');
  assert.equal(press.textContent, 'Update ready');
  press.click();
  assert.deepEqual(waiting.posted, ['skip-waiting']);
  assert.match(t.notice.textContent, /Updating/);
  assert.equal(t.notice.find('button'), null);
  waiting.to('activated');
  assert.equal(t.done.reloads, 1);
});

test('tapping the line checks and says the result, and reset forgets it', async () => {
  const t = await made();
  t.line.click();
  assert.match(t.status(), /Checking/);
  await tick();
  assert.equal(t.status(), 'This is the latest version.');
  t.box.reset();
  assert.equal(t.status(), '');
});

test('reset leaves a check that is still going', async () => {
  let finish;
  const t = await made({ update: () => new Promise(resolve => { finish = resolve; }) });
  t.line.click();
  await tick();
  t.box.reset();
  assert.match(t.status(), /Checking/);
  finish();
  await tick();
  assert.match(t.status(), /latest/);
});

test('a version found by the tap is applied from the box, under the same rules', async () => {
  const waiting = worker('installed');
  let reason = 'Close the open window first.';
  const t = await made({ waiting, blocked: () => reason });
  assert.equal(t.apply.hidden, true);
  t.line.click();
  await tick();
  assert.equal(t.status(), 'A new version is ready.');
  assert.equal(t.apply.hidden, false);
  assert.equal(t.apply.textContent, 'Update ready');
  t.apply.click();
  assert.deepEqual(waiting.posted, []);
  assert.equal(t.problem(), reason);
  assert.match(t.notice.textContent, /Close the open window/);
  reason = '';
  t.apply.click();
  assert.deepEqual(waiting.posted, ['skip-waiting']);
});

test('the wording can be changed, one line at a time', async () => {
  const t = await made({}, { checks: { latest: 'Nothing newer.' } });
  t.line.click();
  assert.match(t.status(), /Checking/);
  await tick();
  assert.equal(t.status(), 'Nothing newer.');
});

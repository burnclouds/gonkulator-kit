import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend, databaseName } from '../kit/core/store.js';
import { createEnvelope, serializeCopy } from '../kit/core/envelopes.js';
import { editRecord, deleteRecord, liveIds } from '../kit/core/merge.js';
import { manifest, data, rec, t, NOW } from './fixtures.js';

const spec = manifest.collections.items;
const json = d => JSON.stringify(d);
const start = () => data({ items: [rec('i1', 5, { name: 'one' }), rec('i2', 5, { name: 'two' })] });

async function setup(initial = start(), clock = () => NOW) {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: clock });
  if (initial) await store.create(initial);
  return { backend, store };
}
const dump = backend => JSON.stringify(backend.dump());
const items = async store => (await store.load()).data.items;
const edit = (id, changes, time = NOW) => d => {
  d.items = d.items.map(r => (r.id === id ? editRecord(r, changes, spec, time) : r));
  return d;
};

test('empty, ready, and create never overwrites', async () => {
  const { store, backend } = await setup(null);
  assert.equal((await store.load()).state, 'empty');
  await store.create(start());
  assert.equal((await store.load()).state, 'ready');
  const before = dump(backend);
  assert.equal((await store.create(createEnvelope(manifest, { fileId: 'z' }))).ok, false);
  assert.equal(dump(backend), before);
});

test('unreadable, newer and other-app data are read-only with the raw text', async () => {
  for (const raw of ['{broken', json(data({ schemaVersion: 9 })), json(data({ app: 'else' })), '']) {
    const backend = memoryBackend({ data: raw });
    const store = openStore({ manifest, backend, now: () => NOW });
    const state = await store.load();
    assert.equal(state.state, 'readonly');
    assert.equal(state.raw, raw);
    const before = dump(backend);
    const calls = [store.create(start()), store.change(d => d), store.previewMerge(json(start())),
      store.compareBackup(json(start())), store.previewRestore(json(start()), [])];
    for (const call of calls) assert.equal((await call).ok, false);
    assert.equal(dump(backend), before);
  }
});

test('a failed upgrade leaves the stored text alone and read-only', async () => {
  const raw = json(start());
  const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: () => { throw new Error('boom'); } } };
  const backend = memoryBackend({ data: raw });
  const store = openStore({ manifest: v2, backend, now: () => NOW });
  assert.equal((await store.load()).code, 'upgrade-failed');
  assert.equal((await store.change(d => d)).ok, false);
  assert.deepEqual(backend.dump(), { data: raw });
});

test('a failing read is an error, not an empty store', async () => {
  const fail = async () => { throw new Error('disk'); };
  const store = openStore({ manifest, backend: { get: fail, transact: fail } });
  await assert.rejects(store.load(), /disk/);
  await assert.rejects(store.create(start()), /disk/);
});

test('preview, cancel, refusal and failed apply write nothing', async () => {
  const { store, backend } = await setup();
  const before = dump(backend);
  const review = await store.previewMerge(json(data({ items: [rec('i3'), rec('i1', 5, { name: 'clash' })] })));
  assert.equal(review.ok, true);
  assert.equal(dump(backend), before);
  assert.equal((await store.applyMerge(review)).code, 'unresolved-conflicts');
  assert.equal((await store.previewMerge('{x')).code, 'malformed');
  assert.equal((await store.previewMerge(json(data({ fileId: 'other' })))).code, 'different-file');
  assert.equal((await store.previewMerge(json(data({ items: [rec('a'), rec('a')] })))).code, 'duplicate-id');
  assert.equal((await store.applyMerge({ ...review })).code, 'unknown-review');
  assert.equal(dump(backend), before);
});

test('apply writes exactly what was reviewed, keeps undo, and ignores later mutation', async () => {
  const { store, backend } = await setup();
  const review = await store.previewMerge(json(data({ items: [rec('i3', 2, { name: 'three' })] })));
  review.result.items.length = 0;
  review.report.conflicts.length = 0;
  const original = backend.dump().data;
  assert.equal((await store.applyMerge(review)).written, true);
  assert.equal((await items(store)).length, 3);
  assert.equal(backend.dump().undo.before, original);
  assert.equal((await store.undo()).ok, true);
  assert.equal(backend.dump().data, original);
});

test('a stale mark refuses apply', async () => {
  const { store, backend } = await setup();
  const review = await store.previewMerge(json(data({ items: [rec('i3')] })));
  await store.change(edit('i1', { name: 'changed' }));
  const before = dump(backend);
  assert.equal((await store.applyMerge(review)).code, 'changed');
  assert.equal(dump(backend), before);
});

test('a throwing backend write leaves everything as it was', async () => {
  const { store, backend } = await setup();
  const review = await store.previewMerge(json(data({ items: [rec('i3')] })));
  const before = dump(backend);
  backend.failWrites = true;
  await assert.rejects(store.applyMerge(review));
  await assert.rejects(store.change(edit('i1', { name: 'x' })));
  const swap = await store.previewReplace(json(start()));
  await assert.rejects(store.replace(swap, { backup: backend.dump().data }));
  assert.equal(dump(backend), before);
});

test('conflict choices and their times are fixed at review', async () => {
  let clock = NOW;
  const { store } = await setup(start(), () => clock);
  const first = await store.previewMerge(json(data({ items: [rec('i1', 5, { name: 'clash' })] })));
  const { key } = first.report.conflicts[0];
  const chosen = store.chooseConflicts(first, { [key]: 'incoming' });
  clock = t(99_000_000);
  assert.equal((await store.applyMerge(chosen)).ok, true);
  const item = (await items(store))[0];
  assert.deepEqual([item.name, item.updatedAt], ['clash', NOW]);
});

test('a merge with nothing to change writes nothing and keeps the undo copy', async () => {
  const { store, backend } = await setup();
  await store.applyMerge(await store.previewMerge(json(data({ items: [rec('i3')] }))));
  const before = dump(backend);
  const review = await store.previewMerge(json(start()));
  assert.equal(review.nothingToChange, true);
  assert.equal((await store.applyMerge(review)).written, false);
  assert.equal(dump(backend), before);
});

test('a mixed record that would be invalid waits for a choice and writes nothing', async () => {
  const items2 = { ...manifest.collections.items, validate: r => (r.fromStatus && r.name === 'locked' ? ['locked'] : []) };
  const m = { ...manifest, collections: { ...manifest.collections, items: items2 } };
  const backend = memoryBackend();
  const store = openStore({ manifest: m, backend, now: () => NOW });
  await store.create(data({ items: [rec('i1', 2, { name: 'locked' })] }));
  const before = dump(backend);
  const review = await store.previewMerge(json(data({ items: [rec('i1', 1, { fromStatus: 'x', fromUpdatedAt: t(3) })] })));
  assert.deepEqual([review.errors.length, review.report.conflicts[0].group], [0, '*']);
  assert.equal((await store.applyMerge(review)).code, 'unresolved-conflicts');
  assert.equal(dump(backend), before);
});

test('an empty store adopts the file, and undo empties it again', async () => {
  const { store } = await setup(null);
  await store.applyMerge(await store.previewMerge(json(start())));
  assert.equal((await store.load()).data.fileId, 'file-1');
  await store.undo();
  assert.equal((await store.load()).state, 'empty');
});

test('a blank store adopts the identity', async () => {
  const { store } = await setup(createEnvelope(manifest, { fileId: 'blank' }));
  const review = await store.previewMerge(json(start()));
  assert.equal(review.kind, 'adopt');
  await store.applyMerge(review);
  assert.equal((await store.load()).data.fileId, 'file-1');
});

test('change refuses a missing record, a time not moved on, and a new identity', async () => {
  const { store, backend } = await setup();
  const before = dump(backend);
  const bad = [
    d => ({ ...d, items: d.items.slice(1) }),
    d => { d.items[0].name = 'quiet'; return d; },
    d => { d.items[0].deletedAt = t(1); return d; },
    d => ({ ...d, fileId: 'new' }),
    d => { d.items[0].total = 1.5; d.items[0].updatedAt = NOW; return d; },
  ];
  for (const fn of bad) assert.equal((await store.change(fn)).ok, false);
  assert.equal((await store.change(() => null)).written, false);
  assert.equal(dump(backend), before);
});

test('a slow clock does not lose an edit', async () => {
  const { store } = await setup(start(), () => t(0));
  assert.equal((await store.change(edit('i1', { name: 'later' }, t(0)))).ok, true);
  assert.equal((await items(store))[0].updatedAt, t(6));
});

test('undo refuses once the data has changed again', async () => {
  const { store, backend } = await setup();
  await store.applyMerge(await store.previewMerge(json(data({ items: [rec('i3')] }))));
  await store.change(edit('i1', { name: 'after' }));
  const before = dump(backend);
  assert.equal((await store.undo()).code, 'changed');
  assert.equal(dump(backend), before);
});

test('replace needs the exact backup, also over unreadable data', async () => {
  const { store, backend } = await setup();
  const before = dump(backend);
  const other = json(data({ fileId: 'other' }));
  const review = await store.previewReplace(other);
  assert.equal((await store.replace(review, {})).code, 'backup-required');
  assert.equal((await store.replace(review, { backup: `${backend.dump().data} ` })).code, 'backup-required');
  assert.equal(dump(backend), before);
  assert.equal((await store.replace(review, { backup: backend.dump().data })).ok, true);
  assert.equal((await store.load()).data.fileId, 'other');
  const broken = memoryBackend({ data: '{broken' });
  const second = openStore({ manifest, backend: broken, now: () => NOW });
  const over = await second.previewReplace(other);
  assert.equal(over.unreadable, true);
  assert.equal((await second.replace(over, { backup: '{broken' })).ok, true);
  assert.equal(broken.dump().undo.before, '{broken');
});

test('restore brings back deleted and older records, and survives the next merge', async () => {
  const backup = json(start());
  const { store } = await setup(start(), () => t(0));
  await store.change(edit('i2', { name: 'newer', added: 1 }, t(0)));
  await store.change(d => {
    d.items = d.items.map(r => (r.id === 'i1' ? deleteRecord(r, spec, t(0)) : r));
    return d;
  });
  const other = (await store.exportText()).text;
  const diff = await store.compareBackup(backup);
  assert.deepEqual(diff.differences.map(x => x.id), ['i1', 'i2']);
  const review = await store.previewRestore(backup, [{ collection: 'items', id: 'i1' }, { collection: 'items', id: 'i2' }]);
  assert.deepEqual(review.report.restored.map(c => c.id), ['i1']);
  assert.ok(review.report.warnings.some(w => w.type === 'fieldsRemoved' && w.fields.includes('added')));
  await store.applyMerge(review);
  await store.applyMerge(await store.previewMerge(other));
  const after = (await store.load()).data;
  assert.equal(after.items[1].name, 'two');
  assert.equal(liveIds(after, manifest).get('items').has('i1'), true);
});

test('restore refuses unknown selections, a deleted backup record and another file', async () => {
  const { store, backend } = await setup();
  const before = dump(backend);
  const pick = [{ collection: 'items', id: 'i1' }];
  assert.equal((await store.previewRestore(json(data()), pick)).code, 'not-in-backup');
  assert.equal((await store.previewRestore(json(data({ items: [rec('i1', 1, { deletedAt: t(2) })] })), pick)).code, 'deleted-in-backup');
  assert.equal((await store.previewRestore(json(data({ fileId: 'other' })), pick)).code, 'different-file');
  assert.equal(dump(backend), before);
});

test('restore can add back a record that the current data does not have', async () => {
  const { store } = await setup(data());
  await store.applyMerge(await store.previewRestore(json(start()), [{ collection: 'items', id: 'i1' }]));
  assert.equal((await items(store))[0].updatedAt, NOW);
});

test('last saved is per destination and file, calculator state is separate', async () => {
  const { store, backend } = await setup();
  const { text } = await store.exportText();
  await store.setLastSaved('drive:abc', text);
  assert.equal((await store.getLastSaved('drive:abc', 'file-1')).text, text);
  assert.equal(await store.getLastSaved('device', 'file-1'), null);
  assert.equal(await store.getLastSaved('drive:abc', 'other'), null);
  await store.setCalculatorState({ calc: 'kept-apart' });
  assert.deepEqual(await store.getCalculatorState(), { calc: 'kept-apart' });
  assert.ok(!backend.dump().data.includes('kept-apart'));
});

test('writing over older-version data keeps the original', async () => {
  const raw = json(start());
  const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: d => d } };
  const backend = memoryBackend({ data: raw });
  const store = openStore({ manifest: v2, backend, now: () => NOW });
  await store.load();
  assert.equal(backend.dump().data, raw);
  await store.change(edit('i1', { name: 'x' }));
  const backup = { text: raw, version: 1, at: new Date(NOW).toISOString() };
  assert.deepEqual(await store.getBackup(), backup);
  assert.equal(JSON.parse(backend.dump().data).schemaVersion, 2);
  await store.change(edit('i1', { name: 'y' }));
  assert.deepEqual(await store.getBackup(), backup);
  await store.clearBackup();
  assert.equal(await store.getBackup(), null);
});

test('a failed upgrade write leaves both keys untouched and deletion clears the retry backup', async () => {
  const raw = json(start());
  const backend = memoryBackend({ data: raw });
  const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: d => d } };
  const store = openStore({ manifest: v2, backend, now: () => NOW });
  assert.equal(await store.getBackup(), null);
  backend.failWrites = true;
  await assert.rejects(store.change(edit('i1', { name: 'x' })), /write failed/);
  assert.deepEqual(backend.dump(), { data: raw });
  backend.failWrites = false;
  await store.change(edit('i1', { name: 'x' }));
  assert.equal((await store.getBackup()).text, raw);
  await store.deleteDatabase({ backup: backend.dump().data });
  assert.equal(await store.getBackup(), null);
});

test('editing current data creates no upgrade backup', async () => {
  const { store } = await setup();
  await store.change(edit('i1', { name: 'x' }));
  assert.equal(await store.getBackup(), null);
});

test('database names are per app and folder', () => {
  assert.notEqual(databaseName('a', '/x/'), databaseName('a', '/y/'));
  assert.notEqual(databaseName('a', '/x/'), databaseName('b', '/x/'));
});

test('a restore never deletes a live record', async () => {
  const parts = [{ labelId: 'l1' }];
  const label = over => rec('l1', 1, { name: 'x', ...over });
  const { store } = await setup(data({ labels: [label()], items: [rec('i1', 1, { parts })] }));
  const backup = json(data({ labels: [label({ deletedAt: t(3) })], items: [rec('i1', 1, { parts })] }));
  const review = await store.previewRestore(backup, [{ collection: 'labels', id: 'l1' }]);
  assert.equal(review.result.labels[0].deletedAt, undefined);
  assert.equal(review.nothingToChange, true);
});

test('change refuses to drop or alter createdAt', async () => {
  const { store, backend } = await setup();
  const before = dump(backend);
  assert.equal((await store.change(d => { delete d.items[0].createdAt; return d; })).ok, false);
  assert.equal((await store.change(d => { d.items[0].createdAt = t(3); return d; })).ok, false);
  assert.equal(dump(backend), before);
});

test('an open conflict is never "nothing to change", even when the shown version is the stored one', async () => {
  const { store } = await setup();
  const review = await store.previewMerge(json(data({ items: [rec('i1', 5, { name: 'zzz' })] })));
  assert.equal(review.result.items[0].name, 'one');
  assert.equal(review.nothingToChange, false);
  assert.equal((await store.applyMerge(review)).code, 'unresolved-conflicts');
  const chosen = store.chooseConflicts(review, { [review.report.conflicts[0].key]: 'base' });
  assert.equal((await store.applyMerge(chosen)).written, true);
  assert.equal((await items(store))[0].updatedAt, NOW);
});

test('restore into a blank store with another identity is refused', async () => {
  const { store, backend } = await setup(createEnvelope(manifest, { fileId: 'blank' }));
  const before = dump(backend);
  assert.equal((await store.previewRestore(json(start()), [{ collection: 'items', id: 'i1' }])).ok, false);
  assert.equal(dump(backend), before);
});

// ---------------------------------------------------------------- replace with device values, baselines and discard

// Everything a store can hold, beside data that is about to be replaced.
async function crowded() {
  const old = json(start());
  const backend = memoryBackend({
    data: old, undo: { before: 'x', after: old }, preUpgrade: 'x', beforeRepair: 'x', calculatorState: { n: 1 },
    'lastSaved:["a","old"]': { text: old }, 'device:files': { n: 1 }, 'device:download': { text: old },
  });
  const store = openStore({ manifest, backend, now: () => NOW });
  return { backend, store, old };
}
const incomingText = () => json(data({ fileId: 'new', items: [rec('n1')] }));

test('replace with discard leaves only the new data, the device values and the baselines', async () => {
  const { backend, store, old } = await crowded();
  const text = incomingText();
  const review = await store.previewReplace(text);
  const handle = { name: 'n.json', isSameEntry: async () => true };
  const done = await store.replace(review, {
    backup: old, discard: true, device: { files: { handle }, gone: undefined },
    lastSaved: [{ destination: 'target:t', text }],
  });
  assert.equal(done.ok, true, done.message);
  const held = backend.dump();
  assert.deepEqual(Object.keys(held).sort(), ['data', 'device:files', 'lastSaved:["target:t","new"]']);
  assert.equal(JSON.parse(held.data).fileId, 'new');
  assert.equal(held['device:files'].handle, handle);
  assert.equal((await store.getLastSaved('target:t', 'new')).text, text);
  assert.equal((await store.undoInfo()).code, 'nothing-to-undo');
  assert.equal((await store.load()).data.fileId, 'new');
});

test('discard is only as asked: another fileId alone keeps undo and what was there', async () => {
  for (const discard of [undefined, false, 'yes']) {
    const { backend, store, old } = await crowded();
    const text = incomingText();
    const done = await store.replace(await store.previewReplace(text), {
      backup: old, discard, device: { opened: { text }, download: undefined },
      lastSaved: [{ destination: 'target:t', text }],
    });
    assert.equal(done.ok, true, done.message);
    assert.deepEqual(Object.keys(backend.dump()).sort(), [
      'beforeRepair', 'calculatorState', 'data', 'device:files', 'device:opened', 'lastSaved:["a","old"]',
      'lastSaved:["target:t","new"]', 'preUpgrade', 'undo',
    ]);
    assert.equal(backend.dump().undo.before, old);
  }
});

test('any refusal of replace writes nothing', async () => {
  const { backend, store, old } = await crowded();
  const text = incomingText();
  const review = await store.previewReplace(text);
  // What the caller can change does not change what a baseline is checked against.
  review.incoming.fileId = 'f';
  const before = dump(backend);
  const good = { destination: 'target:t', text };
  const cases = [
    [{ backup: 'other' }, 'backup-required'],
    [{ lastSaved: [good, { destination: 'b', text: '{x' }] }, 'malformed'],
    [{ lastSaved: [{ destination: 'b', text: old }] }, 'different-file'],
    [{ lastSaved: [{ destination: 'b', text: serializeCopy(JSON.parse(text), { at: NOW }) }] }, 'is-copy'],
    [{ device: { '': 1 } }, 'bad-key'],
  ];
  for (const discard of [true, false]) {
    for (const [options, code] of cases) {
      const result = await store.replace(review, { backup: old, discard, ...options });
      assert.equal(result.code, code, code);
      assert.equal(dump(backend), before);
    }
  }
  assert.equal((await store.replace({ ...review }, { backup: old, discard: true })).code, 'unknown-review');
  await store.change(edit('i1', { name: 'moved on' }, t(100)));
  const moved = dump(backend);
  assert.equal((await store.replace(review, { backup: old, discard: true })).code, 'changed');
  assert.equal(dump(backend), moved);
});

test('a failed discarding replace keeps everything', async () => {
  const { backend, store, old } = await crowded();
  const review = await store.previewReplace(incomingText());
  const before = dump(backend);
  backend.failWrites = true;
  await assert.rejects(store.replace(review, { backup: old, discard: true }), /write failed/);
  backend.failWrites = false;
  assert.equal(dump(backend), before);
});

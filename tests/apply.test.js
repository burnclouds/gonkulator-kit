// One-step apply and replace, what undo puts back, guarded device values and versions (0.5.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend, indexedDBBackend } from '../kit/core/store.js';
import { parse } from '../kit/core/envelopes.js';
import { editRecord } from '../kit/core/merge.js';
import { KIT_VERSION, shapeOf } from '../kit/core/records.js';
import { readFileSync } from 'node:fs';
import { manifest, data, rec, t, NOW } from './fixtures.js';

const spec = manifest.collections.items;
const json = d => JSON.stringify(d);
const file = (over = {}) => JSON.stringify(data(over));
const start = () => data({ items: [rec('i1', 5, { name: 'one' })] });
const second = () => file({ items: [rec('i2', 5, { name: 'two' })] });
const addItem = (id, more = {}) => d => ({ ...d, items: [...d.items, rec(id, 9, more)] });

async function setup(initial = start()) {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  if (initial) await store.create(initial);
  return { backend, store };
}
const ids = async store => (await store.load()).data.items.map(r => r.id).sort();
const lastSaved = text => [{ destination: 'file:a', text }];
const key = 'lastSaved:["file:a","file-1"]';

test('applyMerge writes the edit, device values, baseline and label in one step', async () => {
  const { store, backend } = await setup();
  const review = await store.previewMerge(second());
  let writes = 0;
  const transact = backend.transact;
  backend.transact = (...args) => { writes += 1; return transact.apply(backend, args); };
  const done = await store.applyMerge(review, {
    edit: addItem('i3'), device: { list: { n: 1 } }, lastSaved: lastSaved(second()), label: 'Opened x',
  });
  assert.deepEqual(done, { ok: true, written: true });
  assert.equal(writes, 1);
  assert.deepEqual(await ids(store), ['i1', 'i2', 'i3']);
  assert.deepEqual(await store.getDevice('list'), { n: 1 });
  assert.equal((await store.getLastSaved('file:a', 'file-1')).text, second());
  const shown = await store.undoInfo();
  assert.equal(typeof shown.id, 'string');
  assert.deepEqual({ ...shown, id: undefined }, { ok: true, kind: 'merge', at: NOW, label: 'Opened x', id: undefined });
  assert.equal((await store.undo()).ok, true);
  assert.deepEqual(await ids(store), ['i1']);
  // Undo of a merge leaves what was written beside it.
  assert.deepEqual(await store.getDevice('list'), { n: 1 });
  assert.equal((await store.getLastSaved('file:a', 'file-1')).text, second());
});

test('a failing write, edit or check writes none of them', async () => {
  const { store, backend } = await setup();
  const review = await store.previewMerge(second());
  const before = json(backend.dump());
  const more = { device: { list: 1 }, lastSaved: lastSaved(second()), label: 'x' };
  for (const [options, code] of [
    [{ edit: d => ({ ...d, items: [] }) }, 'bad-edit'],
    [{ edit: async d => d }, 'bad-edit'],
    [{ edit: d => ({ ...d, items: 'x' }) }, 'malformed'],
    [{ edit: addItem('i3', { total: 1.5 }) }, 'invalid-record'],
    [{ device: { '': 1 } }, 'bad-key'],
    [{ lastSaved: [{ destination: 'a', text: '{x' }] }, 'malformed'],
    [{ lastSaved: lastSaved(file({ fileId: 'other' })) }, 'different-file'],
  ]) {
    const done = await store.applyMerge(review, { ...more, ...options });
    assert.equal(done.code, code, code);
    assert.equal(json(backend.dump()), before, code);
  }
  await assert.rejects(store.applyMerge(review, { ...more, edit: () => { throw new Error('no'); } }), /no/);
  backend.failWrites = true;
  await assert.rejects(store.applyMerge(review, more), /write failed/);
  backend.failWrites = false;
  assert.equal(json(backend.dump()), before);
  // The review is not spoiled by an edit that changed its copy and failed.
  await store.applyMerge(review, { edit: d => { d.items.length = 0; return d; } });
  assert.deepEqual((await store.applyMerge(review, { edit: d => null })), { ok: true, written: true });
  assert.deepEqual(await ids(store), ['i1', 'i2']);
});

test('unchanged data still writes device and lastSaved, and keeps the earlier undo', async () => {
  const { store, backend } = await setup();
  await store.applyMerge(await store.previewMerge(second()), { label: 'first' });
  const undo = json(backend.dump().undo);
  const done = await store.applyMerge(await store.previewMerge(second()), {
    device: { list: 2 }, lastSaved: lastSaved(second()), label: 'second',
  });
  assert.deepEqual(done, { ok: true, written: false });
  assert.equal(await store.getDevice('list'), 2);
  assert.ok(backend.dump()[key]);
  assert.equal(json(backend.dump().undo), undo);
});

test('"unchanged" is judged after the edit', async () => {
  const { store } = await setup();
  const review = await store.previewMerge(file(start()));
  assert.equal(review.nothingToChange, true);
  assert.deepEqual(await store.applyMerge(review, { edit: addItem('i3') }), { ok: true, written: true });
  assert.deepEqual(await ids(store), ['i1', 'i3']);
  assert.equal((await store.undo()).ok, true);
  assert.deepEqual(await ids(store), ['i1']);
});

test('undo of an adopt on an empty store leaves nothing at all', async () => {
  const { store, backend } = await setup(null);
  await store.applyMerge(await store.previewMerge(second()), {
    device: { list: 1 }, lastSaved: lastSaved(second()),
  });
  await store.setCalculatorState({ n: 1 });
  await store.load();
  assert.equal((await store.undo()).ok, true);
  assert.deepEqual(backend.dump(), {});
  assert.equal((await store.load()).state, 'empty');
});

test('undo of an adopt over a blank register puts back what that step wrote', async () => {
  const { store, backend } = await setup(data({ fileId: 'blank' }));
  await store.setDevice('list', 'old');
  const before = json(backend.dump());
  await store.applyMerge(await store.previewMerge(second()), {
    device: { list: 'new', added: 1 }, lastSaved: lastSaved(second()),
  });
  assert.equal((await store.undo()).ok, true);
  assert.equal(json(backend.dump()), before);
});

test('undo of a replace restores the data, device values, handles and baselines', async () => {
  const { store, backend } = await setup();
  const handle = { name: 'n.json', isSameEntry: async () => true };
  await store.setDevice('target', { handle });
  await store.setDevice('gone', 1);
  await store.setLastSaved('file:a', (await store.exportText()).text);
  const before = backend.dump();
  const text = second();
  const review = await store.previewReplace(text);
  const done = await store.replace(review, {
    backup: before.data, device: { target: { handle: { close() {} } }, gone: undefined, added: 2 },
    lastSaved: lastSaved(text), edit: addItem('i3'), label: 'Replaced',
  });
  assert.equal(done.ok, true, done.message);
  assert.deepEqual(await ids(store), ['i2', 'i3']);
  assert.equal((await store.undoInfo()).label, 'Replaced');
  assert.equal((await store.undo()).ok, true);
  assert.deepEqual(backend.dump(), before);
  assert.equal(backend.dump()['device:target'].handle, handle);
});

test('a refused or failed edit of a replace writes nothing', async () => {
  const { store, backend } = await setup();
  const before = json(backend.dump());
  const review = await store.previewReplace(second());
  const backup = backend.dump().data;
  assert.equal((await store.replace(review, { backup, edit: d => ({ ...d, items: [] }) })).code, 'bad-edit');
  assert.equal(json(backend.dump()), before);
});

test('replace keeps the old-version and short text when it keeps an undo', async () => {
  const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: d => d } };
  const short = (({ labels, ...rest }) => rest)(start());
  const backend = memoryBackend({ data: json(short) });
  const store = openStore({ manifest: v2, backend, now: () => NOW });
  const review = await store.previewReplace(second());
  assert.equal((await store.replace(review, { backup: json(short) })).ok, true);
  assert.equal(backend.dump().preUpgrade.text, json(short));
  assert.equal(backend.dump().beforeRepair, json(short));
});

test('setDevice with a fileId, and updateDevice', async () => {
  const { store, backend } = await setup();
  assert.equal((await store.setDevice('k', 1, { fileId: 'file-1' })).ok, true);
  assert.equal((await store.setDevice('k', 2, { fileId: 'other' })).code, 'different-file');
  assert.equal((await store.setDevice('k', undefined, { fileId: 'other' })).code, 'different-file');
  assert.equal(await store.getDevice('k'), 1);
  assert.equal((await store.updateDevice('k', n => n + 1, { fileId: 'file-1' })).ok, true);
  assert.equal(await store.getDevice('k'), 2);
  await Promise.all([1, 2, 3].map(() => store.updateDevice('k', n => n + 1)));
  assert.equal(await store.getDevice('k'), 5);
  let ran = false;
  assert.equal((await store.updateDevice('k', () => { ran = true; }, { fileId: 'other' })).code, 'different-file');
  assert.equal(ran, false);
  assert.equal((await store.updateDevice('', n => n)).code, 'bad-key');
  assert.equal((await store.updateDevice('k', async n => n)).code, 'bad-edit');
  assert.equal(await store.getDevice('k'), 5);
  await store.updateDevice('k', () => undefined);
  assert.equal('device:k' in backend.dump(), false);
  await store.updateDevice('k', was => ({ was }));
  assert.deepEqual(await store.getDevice('k'), { was: null });

  const empty = (await setup(null)).store;
  assert.equal((await empty.updateDevice('k', () => 1)).code, 'empty');
  assert.equal((await empty.setDevice('k', 1, { fileId: 'file-1' })).code, 'empty');
  assert.equal((await empty.updateDevice('k', () => undefined, { fileId: 'file-1' })).ok, true);
});

test('transact with no keys still calls work in IndexedDB', async () => {
  const factory = {
    open: () => {
      const opened = {};
      const db = {
        transaction: () => {
          const transaction = { objectStore: () => ({}) };
          setTimeout(() => transaction.oncomplete());
          return transaction;
        },
      };
      queueMicrotask(() => { opened.result = db; opened.onsuccess(); });
      return opened;
    },
  };
  const backend = indexedDBBackend({ app: 'a', folder: '/', factory });
  let read;
  assert.equal(await backend.transact([], got => { read = got; return { result: 'done' }; }), 'done');
  assert.deepEqual(read, {});
});

test('an older manifest refuses newer data on parse, preview and load', async () => {
  const v2 = {
    ...manifest, schemaVersion: 2, upgrades: { 1: d => d },
    collections: { ...manifest.collections, extra: {} },
  };
  const newer = json(data({ schemaVersion: 2, extra: [] }));
  assert.equal(parse(newer, v2).ok, true);
  assert.equal(parse(newer, manifest).code, 'newer-version');
  const { store } = await setup();
  assert.equal((await store.previewMerge(newer)).code, 'newer-version');
  assert.equal((await store.previewReplace(newer)).code, 'newer-version');
  const held = openStore({ manifest, backend: memoryBackend({ data: newer }) });
  assert.deepEqual([(await held.load()).state, (await held.load()).code], ['readonly', 'newer-version']);
});

test('shapeOf follows the shape of the manifest and not its functions', () => {
  const base = shapeOf(manifest);
  assert.match(base, /^[0-9a-f]{16}$/);
  const withItems = over => ({ ...manifest, collections: { ...manifest.collections, items: { ...spec, ...over } } });
  const withGroup = over => withItems({ groups: { ...spec.groups, from: { ...spec.groups.from, ...over } } });
  const mark = { field: 'fromStatus', basis: 'fromDate', covers: 'main', strong: 's', fallback: 'f', empty: 'e' };
  for (const [label, other] of Object.entries({
    group: withItems({ groups: { ...spec.groups, more: { time: 'moreAt', fields: ['more'] } } }),
    collection: { ...manifest, collections: { ...manifest.collections, more: {} } },
    singleton: { ...manifest, singletons: { ...manifest.singletons, more: {} } },
    reference: { ...manifest, references: manifest.references.slice(1) },
    immutable: withItems({ immutable: ['type'] }),
    field: withGroup({ fields: ['fromStatus', 'fromDate', 'more'] }),
    time: withGroup({ time: 'otherAt' }),
    revives: withGroup({ revives: false }),
    mark: withGroup({ mark }),
    union: withItems({ groups: { ...spec.groups, list: { time: 'listAt', fields: ['list'], union: true } } }),
  })) assert.notEqual(shapeOf(other), base, label);
  const list = union => withItems({ groups: { list: { time: 'listAt', fields: ['list'], union } } });
  assert.notEqual(shapeOf(list(true)), shapeOf(list(false)));
  for (const same of [
    withItems({ validate: () => [] }), { ...manifest, schemaVersion: 9, warn: () => [] },
    withGroup({ revives: true, union: false }), withGroup({ fields: ['fromDate', 'fromStatus'] }),
    { ...manifest, references: [...manifest.references].reverse() },
  ]) assert.equal(shapeOf(same), base);
});

test('an upgrade run twice from one text gives identical data', () => {
  const v2 = {
    ...manifest, schemaVersion: 2,
    upgrades: { 1: d => ({ ...d, items: d.items.map(r => ({ ...r, copiedAt: r.updatedAt })) }) },
  };
  assert.deepEqual(parse(file(start()), v2), parse(file(start()), v2));
});

test('the version constant and the version file agree', () => {
  assert.equal(KIT_VERSION, '0.10.0');
  assert.equal(readFileSync(new URL('../KIT_VERSION', import.meta.url), 'utf8').trim(), KIT_VERSION);
});

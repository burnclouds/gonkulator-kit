// Copy marker, review copies, undo information, device values, fake handles and database delete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend, indexedDBBackend, databaseName } from '../kit/core/store.js';
import { parse, serialize, serializeCopy } from '../kit/core/envelopes.js';
import { merge, editRecord } from '../kit/core/merge.js';
import { manifest, data, rec, t, NOW } from './fixtures.js';

const spec = manifest.collections.items;
const json = d => JSON.stringify(d);
const start = () => data({ items: [rec('i1', 5, { name: 'one' }), rec('i2', 5, { name: 'two' })] });
const extra = () => data({ items: [rec('i3', 2, { name: 'three' })] });
const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: d => d } };

async function setup(initial = start(), m = manifest) {
  const backend = memoryBackend();
  const store = openStore({ manifest: m, backend, now: () => NOW });
  if (initial) assert.equal((await store.create(initial)).ok, true);
  return { backend, store };
}
const add = id => d => { d.items.push(rec(id, 3)); return d; };
const marked = d => serializeCopy(d, { at: NOW });
const hasMarker = text => text.includes('copyMarker');

// ---------------------------------------------------------------- copy marker

test('a marked copy says so beside the data, and plain text never does', () => {
  const text = marked(start());
  assert.deepEqual(JSON.parse(text).copyMarker, { at: NOW });
  const read = parse(text, manifest);
  assert.equal(read.ok, true);
  assert.deepEqual(read.copy, { at: NOW });
  assert.equal('copyMarker' in read.data, false);
  assert.equal(parse(serialize(start()), manifest).copy, null);
  assert.equal(hasMarker(serialize({ ...start(), copyMarker: { at: NOW } })), false);
});

test('any marker value counts as a copy, and upgrades neither see it nor add it', () => {
  for (const value of [null, false, 0, 'x', []]) {
    const read = parse(json({ ...start(), copyMarker: value }), manifest);
    assert.deepEqual([read.ok, read.copy, 'copyMarker' in read.data], [true, {}, false], json(value));
  }
  let seen;
  const m = { ...v2, upgrades: { 1: d => { seen = 'copyMarker' in d; return { ...d, copyMarker: 1 }; } } };
  const read = parse(marked(start()), m);
  assert.deepEqual([seen, 'copyMarker' in read.data, read.copy], [false, false, { at: NOW }]);
  assert.equal(parse(json(start()), m).copy, null);
});

test('the marker is a reserved name', () => {
  const bad = { ...manifest, collections: { ...manifest.collections, copyMarker: {} } };
  assert.throws(() => parse(json(start()), bad), /reserved/);
});

test('merge never carries or compares the marker', () => {
  const { result, report } = merge({ ...start(), copyMarker: 1 }, { ...start(), copyMarker: 2 }, manifest);
  assert.equal('copyMarker' in result, false);
  assert.deepEqual([report.conflicts, report.changed, report.added], [[], [], []]);
});

test('create, change, merge, replace and restore never store the marker', async () => {
  const made = await setup(null);
  await made.store.create({ ...start(), copyMarker: { at: NOW } });
  assert.equal(hasMarker(made.backend.dump().data), false);

  const { store, backend } = await setup();
  assert.equal((await store.change(d => ({ ...d, copyMarker: 1 }))).written, false);
  await store.change(d => ({ ...add('i9')(d), copyMarker: 1 }));
  assert.equal(hasMarker(backend.dump().data), false);

  const merged = await store.previewMerge(marked(extra()));
  assert.deepEqual(merged.copy, { at: NOW });
  assert.equal('copyMarker' in merged.result, false);
  await store.applyMerge(merged);
  assert.equal(hasMarker(backend.dump().data), false);

  const raw = backend.dump().data;
  const swap = await store.previewReplace(marked(start()));
  assert.deepEqual([swap.copy, swap.unknown], [{ at: NOW }, []]);
  assert.equal((await store.replace(swap, { backup: serializeCopy(JSON.parse(raw), { at: NOW }) })).code, 'backup-required');
  assert.equal((await store.replace(swap, { backup: raw })).ok, true);
  assert.equal(hasMarker(backend.dump().data), false);
  assert.equal(backend.dump().undo.before, raw);

  const restore = await store.previewRestore(marked(extra()), [{ collection: 'items', id: 'i3' }]);
  assert.deepEqual(restore.copy, { at: NOW });
  await store.applyMerge(restore);
  assert.equal(hasMarker(backend.dump().data), false);
  assert.equal((await store.previewMerge(json(start()))).copy, null);
});

test('adopting a marked copy stores it unmarked', async () => {
  const { store, backend } = await setup(null);
  await store.applyMerge(await store.previewMerge(marked(start())));
  assert.equal(hasMarker(backend.dump().data), false);
});

test('stored text that carries a marker is never handed out with it', async () => {
  const raw = marked(start());
  const backend = memoryBackend({ data: raw });
  const store = openStore({ manifest, backend, now: () => NOW });
  for (let i = 0; i < 2; i += 1) assert.equal('copyMarker' in (await store.load()).data, false);
  assert.equal((await store.exportText()).text, raw);
  let seen;
  await store.change(d => { seen = 'copyMarker' in d; return add('i9')(d); });
  assert.equal(seen, false);
  assert.equal(hasMarker(backend.dump().data), false);
});

test('a marked copy is never a last saved text', async () => {
  const { store, backend } = await setup();
  const before = json(backend.dump());
  assert.equal((await store.setLastSaved('file:a', marked(start()))).code, 'is-copy');
  assert.equal(json(backend.dump()), before);
});

// ---------------------------------------------------------------- review copies

test('a merge review holds the data used, out of reach of the commit', async () => {
  const { store } = await setup();
  const review = await store.previewMerge(json(extra()));
  assert.deepEqual(review.base, start());
  assert.deepEqual(review.incoming, extra());
  await store.change(add('later'));
  assert.equal(review.base.items.length, 2);

  const fresh = await store.previewMerge(json(data({ items: [rec('i1', 5, { name: 'clash' })] })));
  fresh.base.items.length = 0;
  fresh.incoming.items[0].name = 'spoiled';
  const chosen = store.chooseConflicts(fresh, { [fresh.report.conflicts[0].key]: 'incoming' });
  assert.equal(chosen.base.items.length, 3);
  assert.equal(chosen.incoming.items[0].name, 'clash');
  chosen.base.items.length = 0;
  assert.equal((await store.applyMerge(chosen)).ok, true);
  assert.equal((await store.load()).data.items.length, 3);
});

test('adopt, restore and replace reviews hold their data too', async () => {
  const blank = await setup(null);
  const adopt = await blank.store.previewMerge(json(start()));
  assert.deepEqual([adopt.base.items, adopt.base.fileId, adopt.incoming], [[], 'file-1', start()]);

  const { store } = await setup(data());
  const restore = await store.previewRestore(json(start()), [{ collection: 'items', id: 'i1' }]);
  assert.deepEqual(restore.base, data());
  assert.deepEqual(restore.incoming.items.map(r => r.id), ['i1']);

  const swap = await store.previewReplace(json(start()));
  assert.deepEqual([swap.base, swap.incoming], [data(), start()]);
  swap.incoming.items.length = 0;
  await store.replace(swap, { backup: (await store.exportText()).text });
  assert.equal((await store.load()).data.items.length, 2);
  assert.equal((await (await setup(null)).store.previewReplace(json(start()))).base, null);
});

// ---------------------------------------------------------------- undo information

test('undo information names what it covers, and says when it no longer can', async () => {
  const { store, backend } = await setup();
  assert.equal((await store.undoInfo()).code, 'nothing-to-undo');
  await store.applyMerge(await store.previewMerge(json(extra())));
  const before = json(backend.dump());
  assert.deepEqual({ ...(await store.undoInfo()), id: undefined }, { ok: true, kind: 'merge', at: NOW, id: undefined });
  assert.equal(json(backend.dump()), before);
  await store.change(add('after'));
  const stale = await store.undoInfo();
  assert.deepEqual([stale.ok, stale.code, stale.kind], [false, 'changed', 'merge']);

  const swap = await store.previewReplace(json(start()));
  await store.replace(swap, { backup: backend.dump().data });
  assert.equal((await store.undoInfo()).kind, 'replace');
  const restore = await store.previewRestore(json(extra()), [{ collection: 'items', id: 'i3' }]);
  await store.applyMerge(restore);
  assert.equal((await store.undoInfo()).kind, 'restore');
  await store.undo();
  assert.equal((await store.undoInfo()).code, 'nothing-to-undo');

  const blank = await setup(null);
  await blank.store.applyMerge(await blank.store.previewMerge(json(start())));
  assert.equal((await blank.store.undoInfo()).kind, 'adopt');
});

test('an undo kept by an older kit has no kind and still works', async () => {
  const [was, is] = [serialize(data()), serialize(start())];
  const store = openStore({ manifest, backend: memoryBackend({ data: is, undo: { before: was, after: is } }) });
  assert.deepEqual(await store.undoInfo(), { ok: true, kind: null, at: null, id: null });
  assert.equal((await store.undo()).ok, true);
});

// ---------------------------------------------------------------- device values and handles

class FakeHandle {
  #text = 'held';
  constructor(name) { this.name = name; }
  isSameEntry(other) { return other === this; }
  read() { return this.#text; }
}
const literal = () => ({ kind: 'file', name: 'b.json', isSameEntry: async () => true });

test('device values are kept apart from the data and can be deleted', async () => {
  const { store, backend } = await setup();
  const { text } = await store.exportText();
  assert.equal(await store.getDevice('target'), null);
  const value = { id: 't1', list: [1] };
  assert.equal((await store.setDevice('target', value)).ok, true);
  value.list.push(2);
  assert.deepEqual(await store.getDevice('target'), { id: 't1', list: [1] });
  for (const key of ['data', 'undo']) await store.setDevice(key, 'mine');
  assert.equal(backend.dump().data, text);
  assert.equal('undo' in backend.dump(), false);
  await store.setDevice('target', undefined);
  assert.equal(await store.getDevice('target'), null);
  for (const key of ['', undefined, 3]) {
    assert.equal((await store.setDevice(key, 1)).code, 'bad-key');
    await assert.rejects(store.getDevice(key), /key/);
  }
});

test('a fake handle with methods is kept as itself, also when nested', async () => {
  const { store, backend } = await setup();
  const [one, two] = [new FakeHandle('a.json'), literal()];
  const record = { id: 't1', handle: one, more: [{ handle: two }], name: 'x' };
  await store.setDevice('target', record);
  record.name = 'spoiled';
  const back = await store.getDevice('target');
  assert.equal(back.handle, one);
  assert.equal(back.handle.read(), 'held');
  assert.equal(back.more[0].handle, two);
  assert.equal(back.name, 'x');
  assert.equal(backend.dump()['device:target'].handle, one);
  const seeded = memoryBackend({ 'device:target': { handle: one } });
  assert.equal((await seeded.get('device:target')).handle, one);
  await assert.rejects(store.setDevice('fn', () => 1));
});

test('a handle outside device values still cannot be stored', async () => {
  await assert.rejects(memoryBackend().transact(['x'], () => ({ writes: { x: literal() } })));
});

// ---------------------------------------------------------------- removing everything

// An IndexedDB stand-in: one map, and a record of what was asked of it.
function fakeFactory(seed = {}) {
  const factory = { values: new Map(Object.entries(seed)), transactions: [], deleted: [] };
  factory.deleteDatabase = name => { factory.deleted.push(name); throw new Error('Never delete the database.'); };
  factory.open = () => {
    const opened = {};
    const db = {
      close() {},
      transaction: (_, mode) => {
        factory.transactions.push(mode);
        const transaction = {};
        let waiting = 0;
        const done = () => setTimeout(() => { if (!waiting) transaction.oncomplete(); });
        transaction.objectStore = () => ({
          get: key => {
            const got = {};
            waiting += 1;
            queueMicrotask(() => {
              got.result = structuredClone(factory.values.get(key));
              got.onsuccess();
              waiting -= 1;
              done();
            });
            return got;
          },
          put: (value, key) => { factory.values.set(key, structuredClone(value)); },
          delete: key => { factory.values.delete(key); },
          clear: () => { factory.values.clear(); },
        });
        return transaction;
      },
    };
    queueMicrotask(() => { opened.result = db; opened.onsuccess(); });
    return opened;
  };
  return factory;
}
const open = backend => openStore({ manifest, backend, now: () => NOW });

async function full() {
  const { store, backend } = await setup();
  await store.applyMerge(await store.previewMerge(json(extra())));
  const { text } = await store.exportText();
  await store.setLastSaved('file:a', text);
  await store.setDevice('download', { text });
  await store.setCalculatorState({ n: 1 });
  return { store, backend, text };
}

test('removal needs the exact stored text, and then nothing is left', async () => {
  const { store, backend, text } = await full();
  const before = json(backend.dump());
  for (const options of [undefined, {}, { backup: `${text} ` }, { backup: marked(JSON.parse(text)) }]) {
    assert.equal((await store.deleteDatabase(options)).code, 'backup-required');
  }
  assert.equal(json(backend.dump()), before);
  assert.deepEqual(await store.deleteDatabase({ backup: text }), { ok: true });
  assert.deepEqual(backend.dump(), {});
  assert.equal((await store.load()).state, 'empty');
});

test('a change made after the copy was taken stops the removal, also in the same tick', async () => {
  const { store, backend } = await full();
  const { text } = await store.exportText();
  await open(backend).change(add('other-tab'));
  assert.equal((await store.deleteDatabase({ backup: text })).code, 'backup-required');
  assert.ok((await store.load()).data.items.some(r => r.id === 'other-tab'));

  const now = (await store.exportText()).text;
  const [removed, changed] = await Promise.all([store.deleteDatabase({ backup: now }), store.change(add('late'))]);
  assert.deepEqual([removed.ok, changed.code], [true, 'empty']);
  assert.deepEqual(backend.dump(), {});
});

test('a failed removal keeps everything', async () => {
  const { store, backend, text } = await full();
  const before = json(backend.dump());
  backend.failWrites = true;
  await assert.rejects(store.deleteDatabase({ backup: text }));
  assert.equal(json(backend.dump()), before);
});

test('unreadable text is removed with that text, a value that is not text without one', async () => {
  const broken = memoryBackend({ data: '{broken', preUpgrade: 'x' });
  assert.equal((await open(broken).deleteDatabase()).code, 'backup-required');
  assert.equal((await open(broken).deleteDatabase({ backup: '{broken' })).ok, true);
  assert.deepEqual(broken.dump(), {});
  for (const raw of [{ odd: 1 }, 7, null]) {
    const backend = memoryBackend({ data: raw, undo: { before: 'x' } });
    assert.equal((await open(backend).deleteDatabase()).ok, true);
    assert.deepEqual(backend.dump(), {});
  }
  const nothing = memoryBackend({ calculatorState: 1 });
  assert.equal((await open(nothing).deleteDatabase()).ok, true);
  assert.deepEqual(nothing.dump(), {});
});

test('after a removal, another tab cannot put the file text back', async () => {
  const { store, backend, text } = await full();
  const other = open(backend);
  await other.load();
  await store.deleteDatabase({ backup: text });
  assert.equal((await other.setLastSaved('file:a', text)).code, 'empty');
  assert.equal((await other.setDevice('download', { text })).code, 'empty');
  assert.equal((await other.setDevice('download', undefined)).ok, true);
  assert.deepEqual(backend.dump(), {});
  // Nor under a new register.
  await store.create(data({ fileId: 'new' }));
  assert.equal((await other.setLastSaved('file:a', text)).code, 'different-file');
  assert.deepEqual(Object.keys(backend.dump()), ['data']);
});

test('last saved text is refused over unreadable data', async () => {
  const backend = memoryBackend({ data: '{broken' });
  assert.equal((await open(backend).setLastSaved('file:a', serialize(start()))).code, 'different-file');
  assert.deepEqual(backend.dump(), { data: '{broken' });
});

test('IndexedDB is cleared in one transaction, and the database is never deleted', async () => {
  const text = serialize(start());
  const factory = fakeFactory({ data: text, undo: { before: 'x', after: text }, 'device:download': { text } });
  const store = open(indexedDBBackend({ app: 'demo-app', folder: '/a/', factory }));
  assert.equal((await store.deleteDatabase({ backup: 'old' })).code, 'backup-required');
  assert.equal(factory.values.size, 3);
  factory.transactions.length = 0;
  assert.deepEqual(await store.deleteDatabase({ backup: text }), { ok: true });
  assert.deepEqual(factory.transactions, ['readwrite']);
  assert.deepEqual([factory.values.size, factory.deleted], [0, []]);
  assert.equal((await store.load()).state, 'empty');
});

test('IndexedDB clears and writes a discarding replace in one transaction', async () => {
  const text = serialize(start());
  const factory = fakeFactory({ data: text, undo: { before: 'x', after: text }, 'device:download': { text } });
  const store = open(indexedDBBackend({ app: 'demo-app', folder: '/a/', factory }));
  const review = await store.previewReplace(text);
  factory.transactions.length = 0;
  const done = await store.replace(review, {
    backup: text, discard: true, device: { files: { n: 1 } }, lastSaved: [{ destination: 't', text }],
  });
  assert.deepEqual(done, { ok: true });
  assert.deepEqual(factory.transactions, ['readwrite']);
  assert.deepEqual([...factory.values.keys()].sort(), ['data', 'device:files', 'lastSaved:["t","file-1"]']);
});

// ---------------------------------------------------------------- schema version

test('change refuses an edit that lowers schemaVersion', async () => {
  for (const stored of [1, 2]) {
    const raw = serialize(data({ ...start(), schemaVersion: stored }));
    const backend = memoryBackend({ data: raw });
    const store = openStore({ manifest: v2, backend, now: () => NOW });
    await store.load();
    const result = await store.change(d => { d.schemaVersion = 1; return add('x')(d); });
    assert.deepEqual([result.ok, result.code], [false, 'bad-edit']);
    assert.deepEqual(backend.dump(), { data: raw });
  }
});

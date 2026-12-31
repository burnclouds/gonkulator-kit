// Taking a change back: `change` with `saved`, and `asSaved` (0.5.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend } from '../kit/core/store.js';
import { asSaved, deleteRecord, editRecord, merge, putRecord } from '../kit/core/merge.js';
import { canonical, normalize } from '../kit/core/records.js';
import { manifest, data, rec, t, NOW } from './fixtures.js';

const spec = manifest.collections.items;
const json = d => JSON.stringify(d);
const clone = d => structuredClone(d);
const text = d => canonical(normalize(d, manifest));

async function setup(initial) {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  await store.create(initial);
  return { backend, store };
}
const items = list => d => ({ ...d, items: list });

const saved = () => data({
  items: [
    rec('edited', 5, { name: 'old', fromStatus: 'a', fromUpdatedAt: t(5) }),
    deleteRecord(rec('gone', 5, { name: 'gone' }), spec, t(6)),
    rec('doomed', 5, { name: 'doomed' }),
    rec('plain', 5),
  ],
});
// What has happened since `saved`: a group changed and one added, a record brought back, one deleted, one new.
function changed() {
  const d = saved();
  const [edited, gone, doomed, plain] = d.items;
  d.items = [
    editRecord(editRecord(edited, { name: 'new', fromStatus: 'b' }, spec, t(10)), { toStatus: 'z' }, spec, t(10)),
    putRecord(gone, { name: 'back' }, spec, t(10)),
    deleteRecord(doomed, spec, t(10)),
    plain,
    rec('added', 10),
  ];
  return d;
}

test('with `saved`, a change can be taken back exactly; without it, every step is refused', async () => {
  const back = saved().items;
  const now = changed().items;
  const steps = {
    'a group with its time': [back[0], ...now.slice(1)],
    'a dropped deletion mark': [now[0], now[1], back[2], now[3], now[4]],
    'a new record removed': now.slice(0, 4),
    'a record put back to deleted': [now[0], back[1], ...now.slice(2)],
  };
  for (const [label, list] of Object.entries(steps)) {
    const { store, backend } = await setup(changed());
    const before = backend.dump().data;
    const without = await store.change(items(list));
    assert.equal(without.code, 'bad-edit', label);
    assert.equal(backend.dump().data, before, label);
    const done = await store.change(items(list), { saved: saved() });
    assert.equal(done.ok, true, `${label}: ${done.message}`);
    assert.equal(done.written, true, label);
  }
  const { store } = await setup(changed());
  assert.equal((await store.change(items(back), { saved: saved() })).ok, true);
  assert.equal(text((await store.load()).data), text(saved()));
});

test('with `saved`, what is not a way back is still refused', async () => {
  const back = saved().items;
  const now = changed().items;
  const [edited, , doomed, plain, added] = now;
  const bad = {
    'a saved record removed': now.filter(r => r.id !== 'doomed'),
    'saved values with another time': [{ ...back[0], updatedAt: t(4) }, ...now.slice(1)],
    'an older time with other values': [{ ...edited, name: 'other', updatedAt: t(5) }, ...now.slice(1)],
    'a group kept by time only': [{ ...edited, fromStatus: 'c', fromUpdatedAt: t(5) }, ...now.slice(1)],
    'a deletion mark dropped from a record `saved` lacks': [...now.slice(0, 4), (({ deletedAt, ...r }) => r)(deleteRecord(added, spec, t(11)))],
    'another deletion time': [now[0], now[1], { ...doomed, deletedAt: t(9) }, plain, added],
    'createdAt': [{ ...back[0], createdAt: t(1) }, ...now.slice(1)],
    'notTaken': [{ ...back[0], notTaken: ['x'] }, ...now.slice(1)],
  };
  for (const [label, list] of Object.entries(bad)) {
    const { store, backend } = await setup(changed());
    // For the dropped mark, the record in hand has to be deleted first.
    if (label.includes('lacks')) await store.change(items([...now.slice(0, 4), deleteRecord(added, spec, t(11))]));
    const before = backend.dump().data;
    const done = await store.change(items(list), { saved: saved() });
    assert.equal(done.code, 'bad-edit', label);
    assert.equal(backend.dump().data, before, label);
  }
});

test('`saved` of another file, app or version is refused and nothing runs', async () => {
  for (const other of [
    { ...saved(), fileId: 'file-2' }, { ...saved(), app: 'else' }, { ...saved(), schemaVersion: 2 },
    { ...saved(), items: 'x' }, (({ items, ...rest }) => rest)(saved()), null, 'text',
  ]) {
    const { store, backend } = await setup(changed());
    const before = backend.dump().data;
    let ran = false;
    const done = await store.change(d => { ran = true; return d; }, { saved: other });
    assert.deepEqual([done.code, ran, backend.dump().data === before], ['bad-saved', false, true]);
  }
});

test('after an undo, another device\'s change to the same record stands', async () => {
  const start = data({ items: [rec('i1', 1, { name: 'first' })] });
  // Both a record both had, and one with a fixed ID that each made for itself.
  for (const [mine, theirs, was] of [
    [start, data({ items: [rec('i1', 5, { name: 'theirs' })] }), start],
    [data(), data({ items: [rec('fixed', 5, { name: 'theirs' })] }), data()],
  ]) {
    const id = theirs.items[0].id;
    const { store } = await setup(clone(mine));
    await store.change(d => {
      const old = d.items.find(r => r.id === id);
      d.items = [old ? editRecord(old, { name: 'mine' }, spec, t(6)) : rec(id, 6, { name: 'mine' })];
      return d;
    });
    await store.change(items(clone(was.items)), { saved: was });
    const undone = (await store.load()).data;
    for (const out of [merge(undone, theirs, manifest, { now: NOW }), merge(theirs, undone, manifest, { now: NOW })]) {
      assert.equal(out.result.items[0].name, 'theirs');
      assert.deepEqual(out.report.conflicts, []);
    }
  }
});

test('asSaved puts back the times of the groups that hold the saved values', async () => {
  const was = rec('i1', 5, { name: 'old' });
  // An import marked the side; the name was also edited by hand. Only the mark is taken back.
  const now = editRecord(editRecord(was, { fromStatus: 'x' }, spec, t(10)), { name: 'hand' }, spec, t(11));
  const part = editRecord(now, { fromStatus: undefined }, spec, t(12));
  const out = asSaved(part, was, spec);
  assert.deepEqual(out, rec('i1', 11, { name: 'hand' }));
  assert.equal(Object.hasOwn(out, 'fromUpdatedAt'), false);
  assert.equal(part.fromUpdatedAt, t(12));
  const { store } = await setup(data({ items: [now] }));
  const done = await store.change(items([out]), { saved: data({ items: [was] }) });
  assert.equal(done.ok, true, done.message);
});

test('asSaved leaves a record alone where the deletion marks differ, or nothing is saved', () => {
  const was = rec('i1', 5, { name: 'old' });
  const deleted = deleteRecord(was, spec, t(8));
  const back = { ...putRecord(deleted, { name: 'x' }, spec, t(10)), name: 'old' };
  assert.equal(asSaved(back, was, spec), back);
  assert.equal(asSaved(back, undefined, spec), back);
});

test('a setting is put back with its saved time, and only with `saved`', async () => {
  const was = data({ settings: { updatedAt: t(5), week: 1 } });
  const { store } = await setup({ ...was, settings: { updatedAt: t(10), week: 2 } });
  const back = d => ({ ...d, settings: clone(was.settings) });
  assert.equal((await store.change(back)).code, 'bad-edit');
  assert.equal((await store.change(back, { saved: was })).written, true);
  assert.deepEqual((await store.load()).data.settings, was.settings);
});

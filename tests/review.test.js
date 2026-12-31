// Faults found in review: each is a way data could be lost, hidden or blocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend } from '../kit/core/store.js';
import { parse } from '../kit/core/envelopes.js';
import { merge, editRecord, deleteRecord, putRecord, liveIds } from '../kit/core/merge.js';
import { canonical, normalize } from '../kit/core/records.js';
import { manifest, data, rec, t, NOW } from './fixtures.js';

const json = d => JSON.stringify(d);
const dump = backend => JSON.stringify(backend.dump());
const text = d => canonical(normalize(d, manifest));

async function setup(initial, m = manifest) {
  const backend = memoryBackend();
  const store = openStore({ manifest: m, backend, now: () => NOW });
  if (initial) assert.equal((await store.create(initial)).ok, true);
  return { backend, store };
}

// An item is 'single' (no sides) or 'pair' (both sides).
const shaped = {
  ...manifest,
  collections: {
    ...manifest.collections,
    items: {
      ...manifest.collections.items,
      validate: r => {
        const sides = [r.fromStatus, r.toStatus].filter(x => x !== undefined).length;
        if (r.shape === 'single' && sides) return ['a single item has no sides'];
        return r.shape === 'pair' && sides !== 2 ? ['a pair needs both sides'] : [];
      },
    },
  },
};
const shapeSpec = shaped.collections.items;
const single = rec('i1', 1, { shape: 'single' });
const toPair = { shape: 'pair', fromStatus: 'a', toStatus: 'a' };

test('M1: an older incoming group that loses is listed, and is not "nothing to change"', async () => {
  const mine = data({ items: [rec('i1', 12, { name: 'desk' })] });
  const theirs = data({ items: [rec('i1', 11, { name: 'phone' })] });
  const { store, backend } = await setup(mine);
  const before = dump(backend);
  const review = await store.previewMerge(json(theirs));
  assert.deepEqual(review.report.skipped, [{
    collection: 'items', id: 'i1', group: 'default', kept: { name: 'desk' }, incoming: { name: 'phone' },
    times: { kept: t(12), incoming: t(11) },
  }]);
  assert.equal(review.nothingToChange, false);
  assert.equal((await store.applyMerge(review)).written, false);
  assert.equal(dump(backend), before);
});

test('M1: a warning alone is not "nothing to change"', async () => {
  const d = data({ items: [rec('i1', 1, { boxId: 'gone' })] });
  const { store } = await setup(d);
  assert.equal((await store.previewMerge(json(d))).nothingToChange, false);
});

test('M2: groups that are valid apart but not together give a whole-record choice', async () => {
  const mine = data({ items: [editRecord(single, toPair, shapeSpec, t(11))] });
  const theirs = data({ items: [editRecord(single, { memo: 'z' }, shapeSpec, t(12))], labels: [rec('l1')] });
  for (const [a, b] of [[mine, theirs], [theirs, mine]]) {
    for (const side of ['base', 'incoming']) {
      const { store } = await setup(a, shaped);
      const review = await store.previewMerge(json(b));
      assert.deepEqual([review.errors, review.report.conflicts.map(c => c.group)], [[], ['*']]);
      const chosen = store.chooseConflicts(review, { [review.report.conflicts[0].key]: side });
      assert.equal((await store.applyMerge(chosen)).written, true);
      const stored = (await store.load()).data;
      const source = (side === 'base' ? a : b).items[0];
      assert.deepEqual([stored.items[0].shape, stored.items[0].memo], [source.shape, source.memo]);
      for (const copy of [a, b]) {
        const again = merge(stored, copy, shaped, { now: NOW });
        assert.equal(again.report.conflicts.length, 0);
        assert.equal(text(again.result), text(stored));
      }
    }
  }
  const one = merge(mine, theirs, shaped, { now: NOW }).result;
  assert.equal(text(one), text(merge(theirs, mine, shaped, { now: NOW }).result));
});

test('M2: the same on a deleted record needs no choice and holds still', () => {
  const gone = r => ({ ...r, deletedAt: t(20) });
  const a = data({ items: [gone(editRecord(single, toPair, shapeSpec, t(11)))] });
  const b = data({ items: [gone(editRecord(single, { memo: 'z' }, shapeSpec, t(12)))] });
  const x = merge(a, b, shaped, { now: NOW });
  assert.equal(x.report.conflicts.length, 0);
  assert.equal(text(x.result), text(merge(b, a, shaped, { now: NOW }).result));
  for (const copy of [a, b]) assert.equal(text(merge(x.result, copy, shaped, { now: NOW }).result), text(x.result));
});

test('M3: replace lists what goes, for any file of this app, and commits only that review', async () => {
  const mine = data({ items: [rec('i1', 1, { name: 'a' }), rec('i2')], mine: 1, settings: { updatedAt: t(1), week: 0 } });
  const theirs = data({ fileId: 'other', items: [rec('i1', 1, { name: 'b' }), rec('i3')] });
  const { store, backend } = await setup(mine);
  const before = dump(backend);
  const review = await store.previewReplace(json(theirs));
  assert.deepEqual(review.currentOnly.map(x => x.id), ['i2', null]);
  assert.deepEqual(review.differing.map(x => x.id), ['i1']);
  assert.deepEqual(review.incomingOnly.map(x => x.id), ['i3']);
  assert.deepEqual(review.unknown, [{ key: 'mine', current: 1, incoming: undefined }]);
  assert.deepEqual([review.current.fileId, review.incoming.fileId], ['file-1', 'other']);
  assert.equal(dump(backend), before);
  const backup = backend.dump().data;
  assert.equal((await store.replace(review)).code, 'backup-required');
  assert.equal((await store.replace(json(theirs), { backup })).code, 'unknown-review');
  await store.change(d => { d.labels.push(rec('l1')); return d; });
  assert.equal((await store.replace(review, { backup: backend.dump().data })).code, 'changed');
  const fresh = await store.previewReplace(json(theirs));
  assert.equal((await store.replace(fresh, { backup: backend.dump().data })).ok, true);
  assert.equal((await store.load()).data.fileId, 'other');
  assert.equal((await store.previewReplace(json(data({ app: 'else' })))).code, 'wrong-app');
});

test('M4: putting the same value on a deleted record brings it back', async () => {
  const spec = manifest.collections.items;
  const gone = deleteRecord(rec('i1', 1, { name: 'x' }), spec, t(5));
  const { store, backend } = await setup(data({ items: [gone] }));
  const before = dump(backend);
  const same = await store.change(d => { d.items[0] = editRecord(d.items[0], { name: 'x' }, spec, t(100)); return d; });
  assert.deepEqual([same.ok, same.written], [true, false]);
  const dead = await store.change(d => { d.items[0].name = 'y'; d.items[0].updatedAt = t(3); return d; });
  assert.equal(dead.code, 'bad-edit');
  assert.equal(dump(backend), before);
  await store.change(d => { d.items[0] = putRecord(d.items[0], { name: 'x' }, spec, t(100)); return d; });
  assert.equal(liveIds((await store.load()).data, manifest).get('items').has('i1'), true);
});

test('M5: a record live only by reference can be restored', async () => {
  const items = [rec('i1', 1, { boxId: 'b1' })];
  const gone = rec('b1', 1, { deletedAt: t(8) });
  const { store } = await setup(data({ boxes: [gone], items }));
  const review = await store.previewRestore(json(data({ boxes: [rec('b1')], items })), [{ collection: 'boxes', id: 'b1' }]);
  assert.equal(review.nothingToChange, false);
  assert.deepEqual(review.report.restored.map(x => x.id), ['b1']);
  await store.applyMerge(review);
  const stored = (await store.load()).data;
  assert.equal(liveIds({ ...stored, items: [] }, manifest).get('boxes').has('b1'), true);
});

test('M6: a reference to an absent record is warned of, and restore offers what is referenced', async () => {
  const items = [rec('i1', 1, { boxId: 'b1', parts: [{ labelId: 'l2' }] })];
  const x = merge(data(), data({ items }), manifest, { now: NOW });
  assert.deepEqual(x.report.warnings.filter(w => w.type === 'missingReference').map(w => [w.id, w.target, w.targetId]),
    [['i1', 'boxes', 'b1'], ['i1', 'labels', 'l2']]);
  const backup = data({ boxes: [rec('b1')], items, labels: [rec('l1'), rec('l2', 1, { parentId: 'l1' })] });
  const { store } = await setup(data({ fileId: 'file-1', labels: [rec('z')] }));
  const review = await store.previewRestore(json(backup), [{ collection: 'items', id: 'i1' }]);
  assert.equal(review.report.warnings.filter(w => w.type === 'missingReference').length, 2);
  assert.deepEqual(review.bringAlong, [
    { collection: 'boxes', id: 'b1' }, { collection: 'labels', id: 'l1' }, { collection: 'labels', id: 'l2' },
  ]);
  const all = await store.previewRestore(json(backup), [{ collection: 'items', id: 'i1' }, ...review.bringAlong]);
  assert.equal(all.report.warnings.filter(w => w.type === 'missingReference').length, 0);
  assert.deepEqual(all.bringAlong, []);
});

test('M7: a null collection is refused and never overwritten; a missing one is warned of', async () => {
  const nulled = json({ ...data({ labels: [rec('l1')] }), items: null });
  assert.equal(parse(nulled, manifest).code, 'malformed');
  const backend = memoryBackend({ data: nulled });
  const store = openStore({ manifest, backend, now: () => NOW });
  assert.equal((await store.load()).state, 'readonly');
  assert.equal((await store.change(d => d)).ok, false);
  assert.deepEqual(backend.dump(), { data: nulled });

  const missing = json({ ...data(), items: undefined });
  assert.deepEqual(parse(missing, manifest).warnings, [{ type: 'missingCollection', collection: 'items' }]);
  const { store: other } = await setup(data({ items: [rec('i1')] }));
  const review = await other.previewMerge(missing);
  assert.deepEqual(review.report.warnings, [{ type: 'missingCollection', collection: 'items', copy: 'incoming' }]);
  assert.equal(review.nothingToChange, false);

  const stored = memoryBackend({ data: missing });
  const third = openStore({ manifest, backend: stored, now: () => NOW });
  assert.equal((await third.load()).warnings.length, 1);
  await third.change(d => { d.labels.push(rec('l1')); return d; });
  assert.equal(stored.dump().beforeRepair, missing);
});

test('a group without fields is a bad manifest', () => {
  const m = { ...manifest, collections: { ...manifest.collections, labels: { groups: { g: { time: 'gAt' } } } } };
  assert.throws(() => merge(data(), data(), m), { code: 'bad-manifest' });
});

test('a repeated selection and an unknown choice are refusals, not errors', async () => {
  const { store, backend } = await setup(data({ items: [rec('i1')] }));
  const before = dump(backend);
  const pick = { collection: 'items', id: 'i2' };
  const restore = await store.previewRestore(json(data({ items: [rec('i2')] })), [pick, pick]);
  assert.equal(restore.code, 'duplicate-selection');
  const review = await store.previewMerge(json(data()));
  assert.equal(store.chooseConflicts(review, { nope: 'base' }).code, 'unknown-choice');
  assert.equal(store.chooseConflicts(review, { nope: 'x' }).code, 'unknown-choice');
  assert.equal(dump(backend), before);
});

test('M7: the store never writes text with a collection left out', async () => {
  const { store, backend } = await setup();
  assert.equal((await store.create({ ...data(), items: undefined })).code, 'missing-collection');
  await store.create(data());
  const before = dump(backend);
  assert.equal((await store.change(d => { delete d.items; return d; })).code, 'missing-collection');
  assert.equal(dump(backend), before);
});

test('M2: a chosen record that was deleted in its own copy is judged with its new times', () => {
  const pair = { ...editRecord(single, toPair, shapeSpec, t(11)), deletedAt: t(20) };
  const later = editRecord(single, { memo: 'z' }, shapeSpec, t(25));
  const a = data({ items: [pair] });
  const b = data({ items: [later] });
  const { key } = merge(a, b, shaped, { now: NOW }).report.conflicts[0];
  const x = merge(a, b, shaped, { now: NOW, choices: { [key]: 'base' } });
  assert.deepEqual(x.report.conflicts.map(c => [c.group, c.choice]), [['*', 'base']]);
  assert.equal(x.report.warnings.filter(w => w.type === 'deadConflict').length, 0);
  assert.equal(liveIds(x.result, shaped).get('items').has('i1'), true);
});

test('M2: what the chosen record references is live, so its tie is asked about', () => {
  const box = name => rec('b1', 1, { name, deletedAt: t(30) });
  const pair = { ...editRecord({ ...single, boxId: 'b1' }, toPair, shapeSpec, t(11)), deletedAt: t(20) };
  const a = data({ items: [pair], boxes: [box('a')] });
  const b = data({ items: [editRecord(single, { memo: 'z' }, shapeSpec, t(25))], boxes: [box('b')] });
  const first = merge(a, b, shaped, { now: NOW });
  const whole = first.report.conflicts.find(c => c.group === '*');
  const second = merge(a, b, shaped, { now: NOW, choices: { [whole.key]: 'base' } });
  const open = second.report.conflicts.filter(c => c.choice === null);
  assert.deepEqual(open.map(c => [c.collection, c.id]), [['boxes', 'b1']]);
  const done = merge(a, b, shaped, { now: NOW, choices: { [whole.key]: 'base', [open[0].key]: 'incoming' } });
  for (const copy of [a, b]) {
    const again = merge(done.result, copy, shaped, { now: NOW });
    assert.equal(again.report.conflicts.length, 0);
    assert.equal(text(again.result), text(done.result));
  }
});

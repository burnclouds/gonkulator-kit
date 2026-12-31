// A group marked `revives: false` holds minor facts: a change to it never restores a deleted record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend } from '../kit/core/store.js';
import { merge, liveIds, editRecord, deleteRecord } from '../kit/core/merge.js';
import { canonical, normalize } from '../kit/core/records.js';
import { data, rec, t, NOW } from './fixtures.js';

const minor = { time: 'bankUpdatedAt', fields: ['bankId'], revives: false };
const side = { time: 'sideUpdatedAt', fields: ['side'] };
const spec = { groups: { minor, side } };
const manifest = {
  app: 'demo-app',
  schemaVersion: 1,
  collections: { boxes: spec, items: spec, labels: {} },
  singletons: { settings: {} },
  references: [{ from: 'items', to: 'boxes', ids: r => [r.boxId] }],
};
const text = d => canonical(normalize(d, manifest));
const run = (a, b, choices) => merge(a, b, manifest, { now: NOW, choices });
const items = list => data({ items: list });
const live = (d, collection, id) => liveIds(d, manifest).get(collection).has(id);
const gone = rec('i1', 1, { deletedAt: t(3) });

test('a later change in a minor group does not restore a deleted record', () => {
  const touched = rec('i1', 1, { bankId: 'b', bankUpdatedAt: t(9) });
  for (const [a, b] of [[items([gone]), items([touched])], [items([touched]), items([gone])]]) {
    const x = run(a, b);
    assert.equal(live(x.result, 'items', 'i1'), false);
    assert.equal(x.result.items[0].bankId, 'b');
    assert.deepEqual(x.report.restored, []);
    for (const copy of [a, b]) assert.equal(text(run(x.result, copy).result), text(x.result));
  }
  const other = run(items([gone]), items([rec('i1', 1, { side: 's', sideUpdatedAt: t(9) })]));
  assert.equal(live(other.result, 'items', 'i1'), true);
});

test('a tie on a reference-kept record moves the deletion only for a reviving group', () => {
  const holder = [rec('i1', 1, { boxId: 'b1' })];
  const pick = (field, time, group) => {
    const box = value => rec('b1', 1, { deletedAt: t(5), [field]: value, [time]: t(5) });
    const a = data({ boxes: [box('x')], items: holder });
    const b = data({ boxes: [box('y')], items: holder });
    const key = JSON.stringify(['boxes', 'b1', group]);
    const out = run(a, b, { [key]: 'incoming' });
    for (const copy of [a, b]) {
      const again = run(out.result, copy);
      assert.equal(again.report.conflicts.length, 0);
      assert.equal(text(again.result), text(out.result));
    }
    assert.equal(live({ ...out.result, items: [] }, 'boxes', 'b1'), false);
    return out.result.boxes[0];
  };
  const passive = pick('bankId', 'bankUpdatedAt', 'minor');
  assert.deepEqual([passive.bankId, passive.bankUpdatedAt, passive.deletedAt], ['y', t(6), t(5)]);
  const reviving = pick('side', 'sideUpdatedAt', 'side');
  assert.deepEqual([reviving.side, reviving.sideUpdatedAt, reviving.deletedAt], ['y', t(6), t(6)]);
});

test('a deleted record that differs only in a minor group can be restored', async () => {
  const start = rec('i1', 1, { bankId: 'old', bankUpdatedAt: t(1) });
  const store = openStore({ manifest, backend: memoryBackend(), now: () => NOW });
  await store.create(items([deleteRecord({ ...start, bankId: 'new', bankUpdatedAt: t(2) }, spec, t(3))]));
  const review = await store.previewRestore(JSON.stringify(items([start])), [{ collection: 'items', id: 'i1' }]);
  assert.deepEqual(review.report.restored.map(x => x.id), ['i1']);
  await store.applyMerge(review);
  const stored = (await store.load()).data;
  assert.deepEqual([stored.items[0].bankId, live(stored, 'items', 'i1')], ['old', true]);
});

test('revives must be true or false', () => {
  const bad = { ...manifest, collections: { ...manifest.collections, labels: { groups: { g: { time: 'gAt', fields: ['g'], revives: 'no' } } } } };
  assert.throws(() => merge(data(), data(), bad), { code: 'bad-manifest' });
});

test('an edit of only a minor group does not count as putting the record back', () => {
  const edited = editRecord(gone, { bankId: 'z' }, spec, t(0));
  assert.equal(live(items([edited]), 'items', 'i1'), false);
});

test('generated copies with minor groups: either order, repeating, three-way, and every choice holds', () => {
  let seed = 23;
  const r = n => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const record = id => {
    const out = rec(id, r(3) + 1, { name: `n${r(2)}` });
    if (r(2)) Object.assign(out, { bankId: `b${r(2)}`, bankUpdatedAt: t(r(5) + 1) });
    if (r(3) === 0) Object.assign(out, { side: `s${r(2)}`, sideUpdatedAt: t(r(5) + 1) });
    if (r(2)) out.deletedAt = t(r(4) + 1);
    return out;
  };
  const copy = () => {
    const holder = record('i0');
    if (r(2)) holder.boxId = 'b0';
    return data({ boxes: r(4) ? [record('b0')] : [], items: r(4) ? [holder] : [] });
  };
  for (let i = 0; i < 6000; i += 1) {
    const [a, b, c] = [copy(), copy(), copy()];
    let x = run(a, b);
    assert.equal(text(x.result), text(run(b, a).result), `case ${i}`);
    assert.equal(text(run(a, a).result), text(a));
    for (const input of [a, b]) assert.equal(text(run(x.result, input).result), text(x.result), `case ${i}`);
    assert.equal(text(run(x.result, c).result), text(run(a, run(b, c).result).result), `case ${i}`);
    // Minor groups play no part in what is live.
    const bare = structuredClone(x.result);
    for (const one of [...bare.boxes, ...bare.items]) {
      delete one.bankId;
      delete one.bankUpdatedAt;
    }
    for (const name of ['boxes', 'items']) assert.deepEqual(liveIds(x.result, manifest).get(name), liveIds(bare, manifest).get(name));
    const choices = {};
    for (;;) {
      const open = x.report.conflicts.filter(one => one.choice === null);
      if (!open.length) break;
      for (const one of open) choices[one.key] = r(2) ? 'base' : 'incoming';
      x = run(a, b, choices);
    }
    for (const input of [a, b]) {
      const again = run(x.result, input);
      assert.equal(again.report.conflicts.length, 0, `case ${i}`);
      assert.equal(text(again.result), text(x.result), `case ${i}`);
    }
  }
});

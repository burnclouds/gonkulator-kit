// Union groups: a list that keeps every distinct item of both copies (0.5.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend } from '../kit/core/store.js';
import { parse } from '../kit/core/envelopes.js';
import { deleteRecord, merge, unionOrder } from '../kit/core/merge.js';
import { canonical, checkManifest, normalize } from '../kit/core/records.js';
import { data, rec, t, NOW } from './fixtures.js';

const notes = { time: 'notesUpdatedAt', fields: ['notes'], union: true };
const manifest = {
  app: 'demo-app', schemaVersion: 1,
  collections: { items: { immutable: ['type'], groups: { notes } } },
};
const spec = manifest.collections.items;
const json = d => JSON.stringify(d);
const text = d => canonical(normalize(d, manifest));
const one = (list, time = 1, over = {}) => data({
  boxes: undefined, labels: undefined,
  items: [rec('i1', 1, { type: 'a', ...(list && { notes: list, notesUpdatedAt: t(time) }), ...over })],
});
const run = (a, b, choices) => merge(a, b, manifest, { now: NOW, choices });
const note = (id, side) => (side ? { id, side } : { id });

test('a union group keeps the distinct items of both, in one order, with no conflict or skipped line', () => {
  for (const [x, y] of [[2, 3], [3, 2], [2, 2]]) {
    const a = one([note('n2', 'from'), note('n1', 'from')], x);
    const b = one([note('n1', 'to'), note('n1', 'from'), note('n1', 'from')], y);
    const out = run(a, b);
    assert.deepEqual(out.result.items[0].notes, [note('n1', 'from'), note('n2', 'from'), note('n1', 'to')].sort(
      (p, q) => (canonical(p) < canonical(q) ? -1 : 1),
    ));
    assert.equal(out.result.items[0].notesUpdatedAt, t(Math.max(x, y)));
    assert.deepEqual([out.report.conflicts, out.report.skipped], [[], []]);
    assert.equal(text(out.result), text(run(b, a).result));
    for (const input of [a, b]) assert.equal(text(run(out.result, input).result), text(out.result));
  }
});

test('lists alike are kept as they are, and an ordered list is not moved by part of itself', () => {
  const unsorted = [note('n2'), note('n1'), note('n1')];
  assert.deepEqual(run(one(unsorted, 2), one(unsorted, 3)).result.items[0].notes, unsorted);
  const ordered = unionOrder([note('n3'), note('n1'), note('n2'), note('n1')]);
  assert.deepEqual(ordered, [note('n1'), note('n2'), note('n3')]);
  const out = run(one(ordered, 5), one([note('n2')], 2));
  assert.deepEqual(out.result.items[0], one(ordered, 5).items[0]);
  assert.deepEqual(out.report.changed, []);
});

test('a whole-record choice takes the union too', () => {
  const a = one([note('a')], 2, { name: 'left' });
  const b = one([note('b')], 3, { type: 'b', name: 'right' });
  const open = run(a, b);
  assert.deepEqual(open.result.items[0].notes, [note('a'), note('b')]);
  const [{ key }] = open.report.conflicts;
  for (const side of ['base', 'incoming']) {
    const done = run(a, b, { [key]: side });
    assert.deepEqual(done.result.items[0].notes, [note('a'), note('b')]);
    // The version passed over gives way later, and its items stay.
    for (const input of [a, b]) {
      const again = run(done.result, input);
      assert.deepEqual(again.report.conflicts, []);
      assert.equal(text(again.result), text(done.result));
    }
  }
});

test('a restore cannot take an item out, and says no field was removed', async () => {
  const store = openStore({ manifest, backend: memoryBackend(), now: () => NOW });
  await store.create(one([note('b'), note('a')], 5, { name: 'now' }));
  for (const [list, expected] of [[undefined, [note('b'), note('a')]], [[note('a')], [note('b'), note('a')]], [[note('c')], [note('a'), note('b'), note('c')]]]) {
    const review = await store.previewRestore(json(one(list, 2, { name: 'then' })), [{ collection: 'items', id: 'i1' }]);
    assert.equal(review.ok, true, review.message);
    assert.deepEqual(review.result.items[0].notes, expected);
    assert.deepEqual(review.report.warnings, []);
  }
});

test('a deleted record keeps its union and stays deleted', () => {
  const a = one([note('a')], 2);
  a.items[0] = deleteRecord(a.items[0], spec, t(9));
  const out = run(a, one([note('b')], 3));
  assert.deepEqual(out.result.items[0].notes, [note('a'), note('b')]);
  assert.equal(out.result.items[0].deletedAt, t(9));
});

test('a union group holds one list, and no mark', () => {
  const made = over => ({ ...manifest, collections: { items: { groups: { notes: { ...notes, ...over } } } } });
  assert.doesNotThrow(() => checkManifest(made()));
  const mark = { field: 'notes', basis: 'b', covers: 'main', strong: 's', fallback: 'f', empty: 'e' };
  for (const over of [{ union: 'yes' }, { fields: ['notes', 'b'] }, { fields: [] }, { mark }]) {
    assert.throws(() => checkManifest(made(over)), { code: 'bad-manifest' }, json(over));
  }
  assert.equal(parse(json(one('text', 1)), manifest).code, 'invalid-record');
});

test('generated lists: either order, any grouping, repeating', () => {
  let s = 11;
  const r = n => { s = (s * 48271) % 2147483647; return s % n; };
  const copy = () => {
    const list = r(4) === 0 ? undefined : Array.from({ length: r(4) }, () => note(`n${r(3)}`, `s${r(2)}`));
    const out = one(list, r(3) + 1, r(3) === 0 ? { name: `n${r(2)}` } : {});
    if (r(5) === 0) out.items[0].deletedAt = t(r(4) + 1);
    return out;
  };
  for (let i = 0; i < 3000; i += 1) {
    const [a, b, c] = [copy(), copy(), copy()];
    const before = canonical([a, b, c]);
    const ab = run(a, b);
    assert.equal(text(ab.result), text(run(b, a).result), `case ${i}`);
    assert.equal(text(run(a, a).result), text(a), `case ${i}`);
    for (const input of [a, b]) assert.equal(text(run(ab.result, input).result), text(ab.result), `case ${i}`);
    assert.equal(text(run(ab.result, c).result), text(run(a, run(b, c).result).result), `case ${i}`);
    assert.equal(ab.report.skipped.filter(x => x.group === 'notes').length, 0);
    assert.equal(canonical([a, b, c]), before);
  }
});

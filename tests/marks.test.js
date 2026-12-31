// Owner decisions of 2026-12-29: marks vouch for what was marked, and some fields never change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend } from '../kit/core/store.js';
import { parse } from '../kit/core/envelopes.js';
import { merge, editRecord, effectiveMark, setMark } from '../kit/core/merge.js';
import { canonical, fingerprint, normalize } from '../kit/core/records.js';
import { data, rec, t, NOW } from './fixtures.js';

const mark = (field, basis) => ({ field, basis, covers: 'main', strong: 'reconciled', fallback: 'cleared', empty: 'unreconciled' });
const group = (prefix, more = []) => ({
  time: `${prefix}UpdatedAt`, fields: [`${prefix}Status`, `${prefix}StatusBasis`, ...more], mark: mark(`${prefix}Status`, `${prefix}StatusBasis`),
});
const spec = { immutable: ['type'], groups: { from: group('from', ['fromDay']), to: group('to') } };
const manifest = {
  app: 'demo-app', schemaVersion: 1, collections: { boxes: {}, items: spec, labels: {} }, singletons: { settings: {} },
  references: [{ from: 'items', to: 'boxes', ids: r => [r.boxId] }],
};
const json = d => JSON.stringify(d);
const text = d => canonical(normalize(d, manifest));
const run = (a, b, choices) => merge(a, b, manifest, { now: NOW, choices });
const items = list => data({ items: list });
const plain = rec('i1', 1, { type: 'move', total: 5 });
const marked = setMark(plain, spec, 'from', 'reconciled', t(2));
const changed = editRecord(plain, { total: 7 }, spec, t(3));
const invalidated = report => report.warnings.filter(w => w.type === 'markInvalidated');

test('a mark holds only while what it covers is as it was', () => {
  assert.equal(effectiveMark(plain, spec, 'from'), 'unreconciled');
  assert.equal(effectiveMark(marked, spec, 'from'), 'reconciled');
  assert.equal(effectiveMark(editRecord(marked, { total: 6 }, spec, t(3)), spec, 'from'), 'cleared');
  assert.equal(effectiveMark(editRecord(marked, { fromDay: 'x' }, spec, t(3)), spec, 'from'), 'reconciled');
  assert.equal(effectiveMark({ ...plain, fromStatus: 'reconciled', fromUpdatedAt: t(1) }, spec, 'from'), 'cleared');
  const cleared = setMark(plain, spec, 'from', 'cleared', t(2));
  assert.equal(effectiveMark(editRecord(cleared, { total: 6 }, spec, t(3)), spec, 'from'), 'cleared');
  const again = setMark(editRecord(marked, { total: 6 }, spec, t(3)), spec, 'from', 'reconciled', t(4));
  assert.equal(effectiveMark(again, spec, 'from'), 'reconciled');
  assert.equal(again.fromUpdatedAt, t(4));
  const none = setMark(marked, spec, 'from', 'unreconciled', t(5));
  assert.deepEqual([none.fromStatusBasis, effectiveMark(none, spec, 'from')], [undefined, 'unreconciled']);
});

test('a merge that changes what was reconciled says so, and rewrites nothing', () => {
  for (const [a, b] of [[items([marked]), items([changed])], [items([changed]), items([marked])]]) {
    const x = run(a, b);
    const item = x.result.items[0];
    assert.deepEqual([item.total, item.fromStatus, item.fromStatusBasis, item.fromUpdatedAt], [7, 'reconciled', marked.fromStatusBasis, t(2)]);
    assert.equal(effectiveMark(item, spec, 'from'), 'cleared');
    assert.deepEqual(invalidated(x.report), [{
      type: 'markInvalidated', collection: 'items', id: 'i1', group: 'from', field: 'fromStatus', stored: 'reconciled', reads: 'cleared',
    }]);
    assert.equal(text(x.result), text(run(b, a).result));
    for (const copy of [a, b]) assert.equal(text(run(x.result, copy).result), text(x.result));
  }
});

test('a conflict choice leaves the mark to be judged the same way', () => {
  const a = items([setMark(plain, spec, 'to', 'reconciled', t(2))]);
  const b = items([{ ...plain, total: 9 }]);
  const { key } = run(a, b).report.conflicts[0];
  const x = run(a, b, { [key]: 'incoming' });
  assert.equal(effectiveMark(x.result.items[0], spec, 'to'), 'cleared');
  assert.equal(invalidated(x.report).length, 1);
  assert.equal(invalidated(run(a, b, { [key]: 'base' }).report).length, 0);
});

test('a change says which marks it made invalid, and a restore brings a valid one back', async () => {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  await store.create(items([marked]));
  const backup = backend.dump().data;
  const done = await store.change(d => { d.items[0] = editRecord(d.items[0], { total: 8 }, spec, NOW); return d; });
  assert.deepEqual(done.warnings.map(w => [w.type, w.group]), [['markInvalidated', 'from']]);
  await store.applyMerge(await store.previewRestore(backup, [{ collection: 'items', id: 'i1' }]));
  assert.equal(effectiveMark((await store.load()).data.items[0], spec, 'from'), 'reconciled');
});

test('change refuses to alter an immutable field', async () => {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  await store.create(items([plain]));
  const before = json(backend.dump());
  for (const value of ['other', undefined]) {
    const x = await store.change(d => { d.items[0] = editRecord(d.items[0], { type: value }, spec, NOW); return d; });
    assert.equal(x.code, 'bad-edit');
  }
  assert.equal(json(backend.dump()), before);
});

test('two kinds under one ID are a whole-record choice, which then holds', () => {
  const a = items([rec('i1', 1, { type: 'move', total: 5, mine: 1 })]);
  const b = items([rec('i1', 9, { type: 'single', total: 6 })]);
  const first = run(a, b);
  assert.deepEqual(first.report.conflicts.map(c => c.group), ['*']);
  assert.equal(text(first.result), text(run(b, a).result));
  assert.equal(first.result.items[0].type, 'single');
  for (const [side, source] of [['base', a], ['incoming', b]]) {
    const x = run(a, b, { [first.report.conflicts[0].key]: side });
    const item = x.result.items[0];
    assert.deepEqual([item.type, item.total, item.mine], [source.items[0].type, source.items[0].total, source.items[0].mine]);
    for (const copy of [a, b]) {
      for (const [one, two] of [[x.result, copy], [copy, x.result]]) {
        const again = run(one, two);
        assert.equal(again.report.conflicts.length, 0);
        assert.equal(text(again.result), text(x.result));
      }
    }
    // A later edit of the version not taken is new, and is asked about.
    const loser = side === 'base' ? b : a;
    const edited = items([editRecord(loser.items[0], { total: 99 }, spec, t(20_000_000))]);
    assert.equal(run(x.result, edited).report.conflicts.length, 1);
    assert.equal(parse(json(x.result), manifest).ok, true);
  }
});

test('a restore over a record of another kind takes the backup whole', async () => {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  await store.create(items([rec('i1', 9, { type: 'single', extra: 1 })]));
  const review = await store.previewRestore(json(items([marked])), [{ collection: 'items', id: 'i1' }]);
  assert.deepEqual(review.report.conflicts, []);
  await store.applyMerge(review);
  const item = (await store.load()).data.items[0];
  assert.deepEqual([item.type, item.total, item.extra, effectiveMark(item, spec, 'from')], ['move', 5, undefined, 'reconciled']);
});

test('bad mark and immutable settings are bad manifests', () => {
  const bad = changes => () => merge(data(), data(), { ...manifest, collections: { ...manifest.collections, items: { ...spec, ...changes } } });
  assert.throws(bad({ immutable: 'type' }), { code: 'bad-manifest' });
  assert.throws(bad({ immutable: ['updatedAt'] }), { code: 'bad-manifest' });
  assert.throws(bad({ groups: { from: { ...group('from'), mark: { ...mark('fromStatus', 'nope') } } } }), { code: 'bad-manifest' });
  assert.throws(bad({ groups: { from: { ...group('from'), mark: { ...mark('fromStatus', 'fromStatusBasis'), covers: 'none' } } } }), { code: 'bad-manifest' });
});

test('a mark that went stale long ago is not announced again', () => {
  const stale = editRecord(marked, { total: 6 }, spec, t(3));
  assert.equal(invalidated(run(items([stale]), items([plain])).report).length, 0);
});

test('generated pairs with kinds, marks and deletions: either order, and it holds', () => {
  let seed = 11;
  const r = n => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const item = () => {
    let out = rec('i0', r(3) + 1, { type: r(2) ? 'move' : 'single', total: r(2) });
    if (r(2)) out = setMark(out, spec, 'from', r(2) ? 'reconciled' : 'cleared', t(r(3) + 1));
    if (r(3) === 0) out.total += 1;
    if (r(3) === 0) out.deletedAt = t(r(6) + 1);
    return out;
  };
  let whole = 0;
  for (let i = 0; i < 4000; i += 1) {
    const [a, b] = [items([item()]), items([item()])];
    let x = run(a, b);
    assert.equal(text(x.result), text(run(b, a).result), `case ${i}`);
    assert.equal(text(run(a, a).result), text(a));
    const choices = {};
    for (;;) {
      const open = x.report.conflicts.filter(c => c.choice === null);
      if (!open.length) break;
      for (const c of open) choices[c.key] = r(2) ? 'base' : 'incoming';
      if (open.some(c => c.group === '*')) whole += 1;
      x = run(a, b, choices);
    }
    for (const input of [a, b]) {
      const again = run(x.result, input);
      assert.equal(again.report.conflicts.length, 0, `case ${i}`);
      assert.equal(text(again.result), text(x.result), `case ${i}`);
    }
  }
  assert.ok(whole > 100);
});

// Saved in data files as bases and passed-over versions: a different result would make every mark stale.
test('the fingerprint never changes', () => {
  assert.equal(fingerprint({ z: 'Zoë 中 😀', a: [1, -2, { c: null, b: true }], m: { y: 0.5, x: '' } }), '27edaea04d2c2c19');
});

test('an incoming version already passed over is still listed', async () => {
  const mine = items([rec('i1', 1, { type: 'move' })]);
  const theirs = items([rec('i1', 2, { type: 'single' })]);
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  await store.create(mine);
  const first = await store.previewMerge(json(theirs));
  await store.applyMerge(store.chooseConflicts(first, { [first.report.conflicts[0].key]: 'base' }));
  const review = await store.previewMerge(json(theirs));
  assert.deepEqual(review.report.skipped.map(s => [s.id, s.group, s.kept.type, s.incoming.type, s.times.incoming]),
    [['i1', '*', 'move', 'single', t(2)]]);
  assert.equal(review.nothingToChange, false);
  assert.equal((await store.applyMerge(review)).written, false);
});

test('a restore does not claim to remove the passed-over list', async () => {
  const backend = memoryBackend();
  const store = openStore({ manifest, backend, now: () => NOW });
  await store.create(items([rec('i1', 5, { type: 'move', total: 2, notTaken: ['abc'] })]));
  const review = await store.previewRestore(json(items([plain])), [{ collection: 'items', id: 'i1' }]);
  assert.deepEqual(review.report.warnings.filter(w => w.type === 'fieldsRemoved'), []);
  assert.deepEqual(review.result.items[0].notTaken, ['abc']);
});

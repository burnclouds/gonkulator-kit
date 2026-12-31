import test from 'node:test';
import assert from 'node:assert/strict';
import { merge, liveIds, unresolved, deleteRecord, editRecord, restoreRecord } from '../kit/core/merge.js';
import { checkIdentity } from '../kit/core/envelopes.js';
import { canonical, normalize } from '../kit/core/records.js';
import { manifest, data, rec, t, NOW, ZERO } from './fixtures.js';

const run = (a, b, options = {}) => merge(a, b, manifest, { now: NOW, ...options });
const same = (a, b) => assert.equal(canonical(normalize(a, manifest)), canonical(normalize(b, manifest)));
const one = (result, collection = 'items', id = 'i1') => result[collection].find(r => r.id === id);
const live = (result, collection, id) => liveIds(result, manifest).get(collection).has(id);
const both = (a, b) => {
  const x = run(a, b);
  const y = run(b, a);
  same(x.result, y.result);
  assert.deepEqual(x.report.conflicts.map(c => c.key), y.report.conflicts.map(c => c.key));
  return x;
};

test('a record in one copy only is kept', () => {
  const x = both(data({ items: [rec('i1')] }), data({ items: [rec('i2')] }));
  assert.deepEqual(x.result.items.map(r => r.id), ['i1', 'i2']);
  assert.deepEqual(x.report.added.map(c => c.id), ['i2']);
});

test('the newer group wins, and the report keeps what it replaced', () => {
  const x = both(data({ items: [rec('i1', 1, { name: 'old', note: 'n' })] }), data({ items: [rec('i1', 2, { name: 'new' })] }));
  assert.equal(one(x.result).name, 'new');
  assert.equal(one(x.result).note, undefined);
  assert.equal(x.report.changed[0].before.note, 'n');
});

test('a rename elsewhere cannot reopen a closed record, a deliberate reopen can', () => {
  const a = data({ boxes: [rec('b1', 5, { name: 'renamed', status: 'open', statusUpdatedAt: t(1) })] });
  const b = data({ boxes: [rec('b1', 1, { name: 'first', status: 'closed', statusUpdatedAt: t(3) })] });
  const box = one(both(a, b).result, 'boxes', 'b1');
  assert.deepEqual([box.name, box.status], ['renamed', 'closed']);
  const reopen = data({ boxes: [rec('b1', 1, { name: 'first', status: 'open', statusUpdatedAt: t(9) })] });
  assert.equal(one(both(b, reopen).result, 'boxes', 'b1').status, 'open');
});

test('concurrent clearing of the two sides keeps both', () => {
  const base = { total: 5, fromStatus: 'new', fromUpdatedAt: t(1), toStatus: 'new', toUpdatedAt: t(1) };
  const a = data({ items: [rec('i1', 1, { ...base, fromStatus: 'done', fromUpdatedAt: t(2) })] });
  const b = data({ items: [rec('i1', 1, { ...base, toStatus: 'done', toUpdatedAt: t(3) })] });
  const item = one(both(a, b).result);
  assert.deepEqual([item.fromStatus, item.toStatus], ['done', 'done']);
});

test('fields of one group are never mixed between copies', () => {
  const a = data({ items: [rec('i1', 2, { total: 10, parts: [{ n: 10 }] })] });
  const b = data({ items: [rec('i1', 3, { total: 7, parts: [{ n: 3 }, { n: 4 }] })] });
  const item = one(both(a, b).result);
  assert.deepEqual([item.total, item.parts], [7, [{ n: 3 }, { n: 4 }]]);
});

test('same time, different content is a conflict, chosen with a new time', () => {
  const a = data({ items: [rec('i1', 5, { name: 'a' })] });
  const b = data({ items: [rec('i1', 5, { name: 'b' })] });
  const x = both(a, b);
  assert.equal(unresolved(x.report).length, 1);
  const { key } = x.report.conflicts[0];
  const chosen = run(a, b, { choices: { [key]: 'incoming' } });
  assert.equal(one(chosen.result).name, 'b');
  assert.equal(one(chosen.result).updatedAt, NOW);
  assert.equal(unresolved(chosen.report).length, 0);
  same(chosen.result, run(b, a, { choices: { [key]: 'base' } }).result);
  for (const copy of [a, b]) {
    const again = run(chosen.result, copy);
    same(again.result, chosen.result);
    assert.equal(again.report.conflicts.length, 0);
  }
});

test('a choice beats the tied time even with a slow clock', () => {
  const a = data({ items: [rec('i1', 5, { name: 'a' })] });
  const b = data({ items: [rec('i1', 5, { name: 'b' })] });
  const { key } = run(a, b).report.conflicts[0];
  assert.equal(one(run(a, b, { now: t(0), choices: { [key]: 'base' } }).result).updatedAt, t(6));
});

test('an unknown choice is refused', () => {
  assert.throws(() => run(data(), data(), { choices: { nope: 'base' } }), /choice/);
});

test('deleted in one and unchanged since in the other stays deleted', () => {
  const a = data({ items: [rec('i1', 1, { name: 'x' })] });
  const b = data({ items: [rec('i1', 1, { name: 'x', deletedAt: t(2) })] });
  const x = both(a, b);
  assert.equal(live(x.result, 'items', 'i1'), false);
  assert.equal(one(x.result).name, 'x');
  assert.equal(x.report.removed.length, 1);
  assert.equal(run(b, a).report.removed.length, 0);
});

test('any group changed after the deletion brings the record back, reported once', () => {
  const a = data({ items: [rec('i1', 1, { toStatus: 'done', toUpdatedAt: t(3) })] });
  const b = data({ items: [rec('i1', 1, { deletedAt: t(2) })] });
  for (const [base, other] of [[a, b], [b, a]]) {
    const x = run(base, other);
    assert.equal(live(x.result, 'items', 'i1'), true);
    assert.deepEqual(x.report.restored.map(c => [c.id, c.reason]), [['i1', 'edited']]);
    const again = run(x.result, other).report;
    assert.equal(again.restored.length + again.changed.length + again.removed.length, 0);
  }
});

test('a change time equal to the deletion time loses to the deletion', () => {
  const x = both(data({ items: [rec('i1', 2)] }), data({ items: [rec('i1', 1, { deletedAt: t(2) })] }));
  assert.equal(live(x.result, 'items', 'i1'), false);
});

test('the later of two deletion marks is kept, and listed as a change', () => {
  const x = both(data({ items: [rec('i1', 1, { deletedAt: t(2) })] }), data({ items: [rec('i1', 1, { deletedAt: t(9) })] }));
  assert.equal(one(x.result).deletedAt, t(9));
  assert.equal(x.report.changed.length, 1);
});

test('a deleted but referenced record is live in either order, and reported', () => {
  const a = data({ labels: [rec('l1'), rec('l2', 1, { parentId: 'l1' })], items: [rec('i1', 1, { parts: [{ labelId: 'l2' }] })] });
  const b = data({ labels: [rec('l1', 1, { deletedAt: t(5) }), rec('l2', 1, { parentId: 'l1', deletedAt: t(5) })] });
  for (const [base, other] of [[a, b], [b, a]]) {
    const x = run(base, other);
    assert.equal(live(x.result, 'labels', 'l1'), true);
    assert.equal(live(x.result, 'labels', 'l2'), true);
    assert.equal(x.report.warnings.filter(w => w.type === 'referencedDeleted').length, 2);
    assert.equal(one(x.result, 'labels', 'l1').updatedAt, t(1));
  }
  assert.deepEqual(run(b, a).report.restored.map(c => c.reason), ['referenced', 'referenced']);
  assert.deepEqual(run(a, b).report.restored.map(c => c.id), ['l1', 'l2']);
});

test('deleted records that reference each other do not keep each other alive', () => {
  const d = data({ labels: [rec('l1', 1, { parentId: 'l2', deletedAt: t(3) }), rec('l2', 1, { parentId: 'l1', deletedAt: t(3) })] });
  assert.equal(liveIds(d, manifest).get('labels').size, 0);
});

test('a tie on a dead record is not a conflict but keeps both versions in a warning', () => {
  const x = both(data({ items: [rec('i1', 1, { name: 'a', deletedAt: t(3) })] }), data({ items: [rec('i1', 1, { name: 'b', deletedAt: t(3) })] }));
  assert.equal(x.report.conflicts.length, 0);
  const warning = x.report.warnings.find(w => w.type === 'deadConflict');
  assert.deepEqual([warning.base.name, warning.incoming.name].sort(), ['a', 'b']);
  assert.equal(live(x.result, 'items', 'i1'), false);
});

test('resolving a referenced deleted record does not restore it for good', () => {
  const box = name => rec('b1', 2, { name, deletedAt: t(9) });
  const items = [rec('i1', 1, { boxId: 'b1' })];
  const a = data({ boxes: [box('a')], items });
  const b = data({ boxes: [box('b')], items });
  const { key } = run(a, b).report.conflicts[0];
  const x = run(a, b, { choices: { [key]: 'incoming' } });
  assert.equal(one(x.result, 'boxes', 'b1').updatedAt, t(3));
});

test('duplicate IDs and missing group times are refused', () => {
  assert.throws(() => run(data({ items: [rec('i1'), rec('i1')] }), data()), /same ID/);
  assert.throws(() => run(data(), data({ boxes: [rec('b1', 1, { status: 'x' })] })), /statusUpdatedAt/);
});

test('a different app or file is refused, and only a blank base adopts', () => {
  const full = data({ items: [rec('i1')] });
  assert.throws(() => run(full, data({ fileId: 'other' })), /different/);
  assert.throws(() => run(full, data({ app: 'else' })), /app/);
  const blank = data({ fileId: 'blank', settings: { updatedAt: ZERO, a: 1 } });
  const x = run(blank, { ...full, settings: { updatedAt: ZERO, a: 2 } });
  assert.equal(x.result.fileId, 'file-1');
  assert.equal(x.result.settings.a, 2);
  assert.equal(x.report.conflicts.length, 0);
  assert.throws(() => run(full, blank), /different/);
  assert.throws(() => run(data({ fileId: 'marks', items: [rec('i9', 1, { deletedAt: t(2) })] }), full), /different/);
});

test('settings merge by time and unknown data is never dropped', () => {
  const a = data({ settings: { updatedAt: t(1), week: 0 }, extraA: [1], shared: { k: 1 } });
  const b = data({ settings: { updatedAt: t(2), week: 1 }, extraB: 'x', shared: { k: 1 } });
  const x = both(a, b);
  assert.equal(x.result.settings.week, 1);
  assert.deepEqual([x.result.extraA, x.result.extraB, x.result.shared], [[1], 'x', { k: 1 }]);
  assert.deepEqual(x.report.changed.map(c => c.collection), ['settings']);
  assert.deepEqual(x.report.added.map(c => c.collection), ['extraB']);
});

test('differing unknown top-level data is a conflict', () => {
  const a = data({ mystery: 1 });
  const b = data({ mystery: 2 });
  const { key } = both(a, b).report.conflicts[0];
  assert.equal(run(a, b, { choices: { [key]: 'incoming' } }).result.mystery, 2);
});

test('unknown and odd fields survive, including __proto__', () => {
  const odd = JSON.parse(`{"id":"i2","updatedAt":"${t(1)}","__proto__":{"a":1},"constructor":"c"}`);
  for (const [a, b] of [[data({ items: [odd] }), data()], [data({ items: [odd] }), data({ items: [odd] })]]) {
    const text = JSON.stringify(both(a, b).result);
    assert.ok(text.includes('"__proto__":{"a":1}') && text.includes('"constructor":"c"'));
  }
});

test('the higher kit version is kept', () => {
  assert.equal(both(data({ kitVersion: '0.9.0' }), data({ kitVersion: '0.10.0' })).result.kitVersion, '0.10.0');
});

test('inputs are not changed and results share nothing with them', () => {
  const a = data({ items: [rec('i1', 1, { parts: [{ n: 1 }] })] });
  const b = data({ items: [rec('i1', 2, { parts: [{ n: 2 }] })] });
  const before = canonical([a, b]);
  const x = run(a, b);
  x.result.items[0].parts[0].n = 99;
  x.report.changed[0].after.parts[0].n = 98;
  assert.equal(canonical([a, b]), before);
});

test('times far ahead are flagged', () => {
  const x = run(data(), data({ items: [rec('i1', 1, { updatedAt: '2099-01-01T00:00:00.000Z' })] }));
  assert.equal(x.report.warnings.filter(w => w.type === 'future').length, 1);
});

test('the app warning hook sees both versions and the merged record', () => {
  const m = { ...manifest, warn: ({ base, incoming, merged }) => (base.total !== incoming.total ? [`total becomes ${merged.total}`] : []) };
  const x = merge(data({ items: [rec('i1', 1, { total: 1 })] }), data({ items: [rec('i1', 2, { total: 2 })] }), m, { now: NOW });
  assert.equal(x.report.warnings[0].message, 'total becomes 2');
});

test('edit and delete helpers survive a slow clock', () => {
  const spec = manifest.collections.items;
  const start = rec('i1', 500, { name: 'a' });
  const gone = deleteRecord(start, spec, t(0));
  assert.equal(gone.deletedAt, t(501));
  const back = editRecord(gone, { name: 'b' }, spec, t(0));
  assert.equal(back.updatedAt, t(502));
  assert.equal(live(data({ items: [back] }), 'items', 'i1'), true);
  const side = editRecord(start, { toStatus: 'done' }, spec, t(0));
  assert.deepEqual([side.updatedAt, side.toUpdatedAt], [t(500), t(0)]);
});

test('bad manifests are refused', () => {
  const bad = groups => () => merge(data(), data(), { ...manifest, collections: { ...manifest.collections, labels: { groups } } }, { now: NOW });
  assert.throws(bad({ a: { time: 'xAt', fields: ['q'] }, b: { time: 'yAt', fields: ['q'] } }), /manifest/);
  assert.throws(bad({ a: { time: 'updatedAt', fields: ['q'] } }), /manifest/);
  assert.throws(bad({ a: { time: 'xAt', fields: ['id'] } }), /manifest/);
  assert.throws(bad({ default: { time: 'xAt', fields: ['q'] } }), /manifest/);
});

test('an edit in any group of a singleton means the data is not blank', () => {
  const m = { ...manifest, singletons: { settings: { groups: { look: { time: 'lookUpdatedAt', fields: ['colour'] } } } } };
  const edited = data({ fileId: 'mine', settings: { updatedAt: ZERO, colour: 'red', lookUpdatedAt: t(3) } });
  const full = data({ items: [rec('i1')] });
  assert.throws(() => merge(edited, full, m, { now: NOW }), /different/);
  assert.equal(checkIdentity(edited, full, m), 'different-file');
});

test('versions that are not plain numbers still merge the same in either order', () => {
  assert.equal(both(data({ kitVersion: '1.0.0-alpha' }), data({ kitVersion: '1.0.0-beta' })).result.kitVersion,
    both(data({ kitVersion: '1.0.0-beta' }), data({ kitVersion: '1.0.0-alpha' })).result.kitVersion);
});

test('restoreRecord reverses a deletion and nothing else', () => {
  const spec = manifest.collections.items;
  const gone = deleteRecord(rec('i1', 5, { name: 'a' }), spec, t(0));
  const back = restoreRecord(gone, spec, t(0));
  assert.equal(back.name, 'a');
  assert.equal(back.updatedAt, t(7));
  assert.equal(live(data({ items: [back] }), 'items', 'i1'), true);
});

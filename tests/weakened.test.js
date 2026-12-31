// `markWeakened`: a later, weaker mark takes the place of one that held (0.5.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteRecord, editRecord, merge, setMark } from '../kit/core/merge.js';
import { data, rec, t, NOW } from './fixtures.js';

const spec = {
  groups: {
    from: {
      time: 'fromUpdatedAt', fields: ['fromStatus', 'fromBasis'],
      mark: { field: 'fromStatus', basis: 'fromBasis', covers: 'main', strong: 'reconciled', fallback: 'cleared', empty: 'unreconciled' },
    },
  },
};
const manifest = { app: 'demo-app', schemaVersion: 1, collections: { items: spec } };
const items = record => data({ boxes: undefined, labels: undefined, items: [record] });
const run = (a, b) => merge(items(a), items(b), manifest, { now: NOW });
const weakened = out => out.report.warnings.filter(w => w.type === 'markWeakened');

const plain = rec('i1', 1, { total: 5 });
const marked = setMark(plain, spec, 'from', 'reconciled', t(2));
const later = value => setMark(plain, spec, 'from', value, t(3));
const warning = (from, reads) => ({
  type: 'markWeakened', collection: 'items', id: 'i1', group: 'from', field: 'fromStatus', from, was: 'reconciled', reads,
});

test('the later mark wins and the report says which copy held the strong one', () => {
  for (const value of ['cleared', 'unreconciled']) {
    const ab = run(marked, later(value));
    assert.equal(ab.result.items[0].fromStatus, value);
    assert.deepEqual(weakened(ab), [warning('base', value)]);
    assert.deepEqual(weakened(run(later(value), marked)), [warning('incoming', value)]);
  }
});

test('not said twice with markInvalidated', () => {
  const out = run(marked, editRecord(plain, { total: 7 }, spec, t(3)));
  assert.deepEqual(out.report.warnings.map(w => w.type), ['markInvalidated']);
});

test('not on a deleted record, from a deleted copy, from a stale mark, or when both are strong', () => {
  assert.deepEqual(weakened(run(marked, deleteRecord(later('cleared'), spec, t(4)))), []);
  const gone = deleteRecord(marked, spec, t(4));
  assert.deepEqual(weakened(run(gone, editRecord(later('cleared'), { total: 6 }, spec, t(5)))), []);
  const stale = editRecord(marked, { total: 9 }, spec, t(3));
  assert.deepEqual(weakened(run(stale, setMark(plain, spec, 'from', 'cleared', t(4)))), []);
  assert.deepEqual(weakened(run(marked, setMark(plain, spec, 'from', 'reconciled', t(3)))), []);
});

// Many generated pairs and triples, with a tiny range of times so that ties are common.
import test from 'node:test';
import assert from 'node:assert/strict';
import { merge } from '../kit/core/merge.js';
import { canonical, normalize } from '../kit/core/records.js';
import { manifest, data, rec, t, NOW } from './fixtures.js';

function random(seed) {
  let s = seed;
  return n => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
}

function record(r, id, kind) {
  const out = rec(id, r(3) + 1, { name: `n${r(2)}` });
  if (r(3) === 0) out.deletedAt = t(r(4) + 1);
  if (r(4) === 0) out.extra = r(2);
  if (kind === 'items') {
    if (r(2)) out.boxId = `b${r(2)}`;
    if (r(2)) out.parts = [{ labelId: `l${r(3)}` }];
    for (const side of ['from', 'to']) {
      if (r(2)) Object.assign(out, { [`${side}Status`]: `s${r(2)}`, [`${side}UpdatedAt`]: t(r(3) + 1) });
    }
  }
  if (kind === 'boxes' && r(2)) Object.assign(out, { status: `s${r(2)}`, statusUpdatedAt: t(r(3) + 1) });
  if (kind === 'labels' && r(2)) out.parentId = `l${r(3)}`;
  return out;
}

function copy(r) {
  const some = (kind, prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
    .filter(() => r(3) > 0).map(id => record(r, id, kind));
  const out = data({ boxes: some('boxes', 'b', 2), items: some('items', 'i', 3), labels: some('labels', 'l', 3) });
  if (r(2)) out.settings = { updatedAt: t(r(3) + 1), week: r(2) };
  if (r(4) === 0) out.mystery = r(2);
  return out;
}

const run = (a, b, options = {}) => merge(a, b, manifest, { now: NOW, ...options });
const text = d => canonical(normalize(d, manifest));
const counts = report => report.added.length + report.changed.length + report.removed.length + report.restored.length;

test('order does not matter, and repeating changes nothing', () => {
  const r = random(7);
  for (let i = 0; i < 3000; i += 1) {
    const [a, b, c] = [copy(r), copy(r), copy(r)];
    const before = canonical([a, b, c]);
    const ab = run(a, b);
    const ba = run(b, a);
    assert.equal(text(ab.result), text(ba.result));
    assert.deepEqual(ab.report.conflicts.map(x => x.key), ba.report.conflicts.map(x => x.key));
    assert.equal(text(run(a, a).result), text(a));
    assert.equal(counts(run(a, a).report), 0);
    for (const input of [a, b]) {
      const again = run(ab.result, input);
      assert.equal(text(again.result), text(ab.result));
      assert.equal(counts(again.report), 0, `case ${i}: ${JSON.stringify(again.report)}`);
    }
    assert.equal(text(run(ab.result, c).result), text(run(a, run(b, c).result).result));
    assert.equal(canonical([a, b, c]), before);
  }
});

test('after every conflict is chosen, neither copy raises it again', () => {
  const r = random(99);
  for (let i = 0; i < 3000; i += 1) {
    const [a, b] = [copy(r), copy(r)];
    const choices = {};
    let x = run(a, b);
    // A choice can change what is referenced, and so bring up another conflict.
    for (;;) {
      const open = x.report.conflicts.filter(c => c.choice === null);
      if (!open.length) break;
      for (const c of open) choices[c.key] = r(2) ? 'base' : 'incoming';
      x = run(a, b, { choices });
    }
    const flip = Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, v === 'base' ? 'incoming' : 'base']));
    assert.equal(text(x.result), text(run(b, a, { choices: flip }).result));
    for (const input of [a, b]) {
      const again = run(x.result, input);
      // Unknown top-level data has no change time, so only its conflict can come back.
      const rest = again.report.conflicts.filter(c => c.collection !== 'mystery');
      assert.deepEqual(rest, [], `case ${i}`);
      if (a.mystery === undefined || b.mystery === undefined) assert.equal(text(again.result), text(x.result), `case ${i}`);
    }
  }
});

test('valid copies always merge to a valid result, whatever each did to the shape', () => {
  const valid = r => {
    const sides = [r.fromStatus, r.toStatus].filter(x => x !== undefined).length;
    return (r.shape === 'single' && sides === 0) || (r.shape === 'pair' && sides === 2) ? [] : ['shape'];
  };
  const m = { ...manifest, collections: { ...manifest.collections, items: { ...manifest.collections.items, validate: valid } } };
  const r = random(5);
  const item = () => {
    const out = rec('i0', r(3) + 1, { shape: r(2) ? 'pair' : 'single', name: `n${r(2)}` });
    for (const side of ['from', 'to']) {
      if (out.shape === 'pair') Object.assign(out, { [`${side}Status`]: `s${r(2)}`, [`${side}UpdatedAt`]: t(r(3) + 1) });
      else if (r(2)) out[`${side}UpdatedAt`] = t(r(3) + 1);
    }
    if (r(3) === 0) out.deletedAt = t(r(4) + 1);
    return out;
  };
  const go = (a, b, choices = {}) => merge(a, b, m, { now: NOW, choices });
  let whole = 0;
  for (let i = 0; i < 4000; i += 1) {
    const [a, b] = [data({ items: [item()] }), data({ items: [item()] })];
    const before = canonical([a, b]);
    let x = go(a, b);
    assert.equal(text(x.result), text(go(b, a).result), `case ${i}`);
    assert.deepEqual(valid(x.result.items[0]), []);
    const choices = {};
    for (;;) {
      const open = x.report.conflicts.filter(c => c.choice === null);
      if (!open.length) break;
      for (const c of open) choices[c.key] = r(2) ? 'base' : 'incoming';
      if (open.some(c => c.group === '*')) whole += 1;
      x = go(a, b, choices);
    }
    assert.deepEqual(valid(x.result.items[0]), []);
    for (const input of [a, b]) {
      const again = go(x.result, input);
      assert.equal(again.report.conflicts.length, 0, `case ${i}`);
      assert.equal(text(again.result), text(x.result), `case ${i}`);
    }
    assert.equal(canonical([a, b]), before);
  }
  assert.ok(whole > 100);
});

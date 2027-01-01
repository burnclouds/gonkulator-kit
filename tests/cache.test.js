// What must still hold when the store remembers the text it last checked. Each test works on a warm store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, memoryBackend } from '../kit/core/store.js';
import { parse, serialize } from '../kit/core/envelopes.js';
import { editRecord } from '../kit/core/merge.js';
import { canonical, checkStorable, sameJson } from '../kit/core/records.js';
import { manifest, data, rec, t, NOW } from './fixtures.js';

const spec = manifest.collections.items;
const start = () => data({
  items: [rec('i1', 5, { name: 'one', parts: [{ labelId: 'l1' }] }), rec('i2', 5, { name: 'two' })],
  labels: [rec('l1', 1, { name: 'x' })],
});
const open = (backend, m = manifest) => openStore({ manifest: m, backend, now: () => NOW });

async function warm(initial = start(), m = manifest) {
  const backend = memoryBackend();
  const store = open(backend, m);
  assert.equal((await store.create(initial)).ok, true);
  await store.load();
  assert.equal((await store.change(add('seed'))).written, true);
  return { backend, store };
}
const add = (id, over = {}) => d => { d.items.push(rec(id, 7, over)); return d; };
const rename = (id, name) => d => {
  d.items = d.items.map(r => (r.id === id ? editRecord(r, { name }, spec, NOW) : r));
  return d;
};
const stored = backend => JSON.parse(backend.dump().data);
const poke = (backend, text) => backend.transact(['data'], () => ({ writes: { data: text } }));
const ids = list => list.map(r => r.id).sort();

test('a write by another store is seen and kept by the next edit and load', async () => {
  const { store, backend } = await warm();
  const other = open(backend);
  await other.change(add('theirs'));
  assert.ok((await store.load()).data.items.some(r => r.id === 'theirs'));
  await other.change(add('theirs2'));
  let seen;
  await store.change(d => { seen = ids(d.items); return add('mine')(d); });
  assert.ok(seen.includes('theirs2'));
  assert.deepEqual(ids(stored(backend).items), ['i1', 'i2', 'mine', 'seed', 'theirs', 'theirs2']);
});

test('a change of one character at the same length is noticed', async () => {
  const { store, backend } = await warm();
  const text = backend.dump().data.replace('"two"', '"twp"');
  assert.equal(text.length, backend.dump().data.length);
  await poke(backend, text);
  assert.equal((await store.load()).data.items.find(r => r.id === 'i2').name, 'twp');
  await poke(backend, text.replace('"twp"', '"twq"'));
  await store.change(add('mine'));
  assert.equal(stored(backend).items.find(r => r.id === 'i2').name, 'twq');
});

test('stored data damaged since the last read is refused and left alone', async () => {
  const damage = [
    text => text.slice(0, -1),
    text => text.replace('"name": "two"', '"name": "two", "total": 1.5'),
    text => text.replace('"id": "i2"', '"id": "i1"'),
    text => text.replace('"name": "two"', '"name": 1e999'),
    text => text.replace('"schemaVersion": 1', '"schemaVersion": 9'),
    () => '',
  ];
  for (const harm of damage) {
    const { store, backend } = await warm();
    const bad = harm(backend.dump().data);
    await poke(backend, bad);
    const state = await store.load();
    assert.equal(state.state, 'readonly');
    assert.equal(state.raw, bad);
    const result = await store.change(add('mine'));
    assert.equal(result.code, 'read-only');
    assert.equal(backend.dump().data, bad);
  }
});

test('data removed since the last read is empty, not remembered', async () => {
  const { store, backend } = await warm();
  await backend.transact(['data'], () => ({ writes: { data: undefined } }));
  assert.equal((await store.load()).state, 'empty');
  assert.equal((await store.change(add('mine'))).code, 'empty');
});

test('every written record is validated, on every add', async () => {
  const seen = [];
  const items = { ...spec, validate: r => { seen.push(r.id); return spec.validate(r); } };
  const { store } = await warm(start(), { ...manifest, collections: { ...manifest.collections, items } });
  for (const id of ['a', 'b']) {
    seen.length = 0;
    await store.change(add(id));
    for (const each of ['i1', 'i2', 'seed', id]) assert.ok(seen.includes(each), each);
  }
});

test('a warm store refuses bad edits with the same codes', async () => {
  const { store, backend } = await warm();
  const before = backend.dump().data;
  const bad = [
    [add('new', { total: 1.5 }), 'invalid-record'],
    [add('i1'), 'duplicate-id'],
    [d => { d.items.push({ id: 'bare' }); return d; }, 'invalid-record'],
    [d => { d.items.push(null); return d; }, 'invalid-record'],
    [d => { d.items.push(rec('n', 1, { fromStatus: 'x' })); return d; }, 'invalid-record'],
    [add('n', { when: new Date() }), 'malformed'],
    [add('n', { amount: NaN }), 'malformed'],
    [add('n', { list: [undefined] }), 'malformed'],
    [d => { delete d.items; return d; }, 'missing-collection'],
    [d => { d.items[0].parts.push({ labelId: 'l2' }); return d; }, 'bad-edit'],
    [d => { d.items[1].total = 1.5; return d; }, 'invalid-record'],
    [d => { d.items.pop(); return d; }, 'bad-edit'],
    [d => { delete d.labels[0].name; return d; }, 'bad-edit'],
  ];
  for (const [edit, code] of bad) {
    assert.equal((await store.change(edit)).code, code, String(edit));
    assert.equal(backend.dump().data, before);
  }
});

test('nothing a caller holds can reach the next write', async () => {
  let kept;
  const items = { ...spec, validate: r => { r.name = 'from the validator'; kept = r; return []; } };
  const { store, backend } = await warm(start(), { ...manifest, collections: { ...manifest.collections, items } });
  const clean = backend.dump().data;
  const spoil = d => {
    d.items[0].name = 'spoilt';
    d.items[0].parts.push({ labelId: 'bad' });
    d.items.push(rec('ghost'));
    d.extra = 1;
  };
  const unspoilt = async () => {
    let seen;
    assert.equal((await store.change(d => { seen = JSON.stringify(d); return null; })).written, false);
    assert.deepEqual(JSON.parse(seen), JSON.parse(clean));
    assert.deepEqual((await store.load()).data, JSON.parse(clean));
    assert.equal(backend.dump().data, clean);
  };
  spoil((await store.load()).data);
  await unspoilt();
  let draft;
  await store.change(d => { draft = d; return null; });
  spoil(draft);
  kept.name = 'spoilt later';
  await unspoilt();
  // Kept from an edit that was written, and from one that was refused.
  await store.change(d => { draft = d; return add('w')(d); });
  const written = backend.dump().data;
  spoil(draft);
  await store.change(add('after'));
  assert.equal(stored(backend).items[0].name, 'one');
  assert.ok(!backend.dump().data.includes('ghost'));
  assert.equal((await store.change(d => { spoil(d); return d; })).ok, false);
  assert.equal((await store.change(() => null)).written, false);
  assert.ok(!backend.dump().data.includes('spoilt'));
  assert.ok(written.length < backend.dump().data.length);
});

test('a failed write leaves the old data, and the retry works', async () => {
  const { store, backend } = await warm();
  const before = backend.dump().data;
  backend.failWrites = true;
  await assert.rejects(store.change(add('mine')));
  assert.equal(backend.dump().data, before);
  assert.ok(!(await store.load()).data.items.some(r => r.id === 'mine'));
  backend.failWrites = false;
  assert.equal((await store.change(add('mine'))).written, true);
  assert.ok((await store.load()).data.items.some(r => r.id === 'mine'));
});

test('loading first does not lose the copy of old or short data', async () => {
  const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: d => d } };
  const { labels, ...short } = start();
  for (const [m, raw, key] of [
    [v2, JSON.stringify(start()), 'preUpgrade'],
    [manifest, JSON.stringify(short), 'beforeRepair'],
  ]) {
    const backend = memoryBackend({ data: raw });
    const store = open(backend, m);
    await store.load();
    await store.load();
    await store.change(add('mine'));
    const value = backend.dump()[key];
    assert.equal(key === "preUpgrade" ? value.text : value, raw);
  }
});

test('order alone writes nothing, and kitVersion or an unknown value alone is written', async () => {
  const { store, backend } = await warm(data({ ...start(), extra: { a: 1, b: [1] } }));
  const before = backend.dump().data;
  const reorder = d => {
    d.items = d.items.reverse().map(r => Object.fromEntries(Object.entries(r).reverse()));
    d.extra = { b: [1], a: 1 };
    return d;
  };
  assert.equal((await store.change(reorder)).written, false);
  assert.equal(backend.dump().data, before);
  assert.equal((await store.change(d => ({ ...d, kitVersion: '9.9.9' }))).written, true);
  assert.equal((await store.change(d => { d.extra.b = { 0: 1 }; return d; })).written, true);
  assert.equal((await store.change(d => ({ ...d, more: null }))).written, true);
});

test('a warm store and a fresh one give the same results and the same bytes', async () => {
  const edits = [add('a'), rename('a', 'x'), add('a'), () => null, rename('i1', 'y'), add('b', { total: 0.5 }),
    d => d, d => { d.settings = { updatedAt: NOW, start: 1 }; return d; }, rename('zz', 'n'), add('c')];
  const [one, two] = [await warm(), await warm()];
  for (const edit of edits) {
    const kept = await one.store.change(edit);
    assert.deepEqual(kept, await open(two.backend).change(edit));
    assert.deepEqual(one.backend.dump(), two.backend.dump());
    assert.deepEqual(await one.store.load(), await open(two.backend).load());
    assert.equal(parse(one.backend.dump().data, manifest).ok, true);
  }
});

test('a review applied or undone after an add is what load shows', async () => {
  const { store, backend } = await warm();
  const review = await store.previewMerge(serialize(data({ items: [rec('m', 2)] })));
  await store.applyMerge(review);
  assert.ok((await store.load()).data.items.some(r => r.id === 'm'));
  await store.undo();
  assert.ok(!(await store.load()).data.items.some(r => r.id === 'm'));
  await store.change(add('z'));
  assert.ok(!stored(backend).items.some(r => r.id === 'm'));
});

// The quick walk and the quick comparison must judge as the canonical text does.
const values = () => {
  const cyclic = {}; cyclic.self = cyclic;
  let deep = 1; for (let i = 0; i < 200_000; i += 1) deep = [deep];
  let fair = 1; for (let i = 0; i < 300; i += 1) fair = { fair };
  const holes = [1, , 3];
  return [null, true, 0, -0, 1.5, '', 'a', [], {}, [null], holes, [1, undefined], { a: undefined }, { a: null },
    { a: [{ b: 1 }] }, Object.create(null), NaN, Infinity, undefined, () => 1, Symbol('s'), 1n, new Date(), new Map(),
    { a: NaN }, [() => 1], { toJSON: () => 1 }, cyclic, deep, fair, JSON.parse('{"__proto__":1}'), { length: 0 }];
};

test('checkStorable refuses exactly what canonical refuses, the same way', () => {
  const outcome = f => { try { f(); return 'ok'; } catch (error) { return `${error.name}: ${error.message}`; } };
  values().forEach((value, i) => assert.equal(outcome(() => checkStorable(value)), outcome(() => canonical(value)), `#${i}`));
});

test('sameJson agrees with canonical text', () => {
  const list = [null, true, false, 0, -0, 1, '', '1', [], {}, [null], [0], { 0: 0 }, { a: undefined }, { a: null },
    { a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1 }, { a: 1, c: undefined }, [{ a: [1] }], [{ a: [2] }],
    JSON.parse('{"__proto__":1}'), JSON.parse('{"__proto__":2}'), JSON.parse('{"__proto__":{}}'), { toString: 1 }];
  for (const a of list) {
    for (const b of list) assert.equal(sameJson(a, b), canonical(a) === canonical(b), `${canonical(a)} ${canonical(b)}`);
  }
});

test('a time field that is out of place is still noticed', async () => {
  const { store } = await warm();
  assert.equal((await store.change(d => { d.items[0].toUpdatedAt = t(1); return d; })).written, true);
  assert.equal((await store.change(d => { d.items[0].fromDate = 'x'; return d; })).code, 'invalid-record');
});

test('what the first load of a store returns is not what the next edit is judged against', async () => {
  const { backend } = await warm();
  const fresh = open(backend);
  (await fresh.load()).data.items[0].name = 'quiet';
  const result = await fresh.change(d => { d.items[0].name = 'quiet'; return d; });
  assert.equal(result.code, 'bad-edit');
});

test('an edit that returns an older version number is refused, with or without a remembered reading', async () => {
  const v2 = { ...manifest, schemaVersion: 2, upgrades: { 1: d => d } };
  const [one, two] = [await warm(data({ ...start(), schemaVersion: 2 }), v2), await warm(data({ ...start(), schemaVersion: 2 }), v2)];
  const before = one.backend.dump().data;
  const older = d => { d.schemaVersion = 1; return add('old')(d); };
  assert.equal((await one.store.change(older)).code, 'bad-edit');
  assert.equal((await open(two.backend, v2).change(older)).code, 'bad-edit');
  assert.deepEqual([one.backend.dump().data, two.backend.dump().data], [before, before]);
});

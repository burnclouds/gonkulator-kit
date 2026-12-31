import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize, checkIdentity, createEnvelope } from '../kit/core/envelopes.js';
import { manifest, data, rec } from './fixtures.js';

const code = (value, options) => parse(typeof value === 'string' ? value : JSON.stringify(value), manifest, options).code;

test('a good file parses, and serialize round-trips unknown data', () => {
  const d = data({ items: [rec('i1', 1, { odd: { deep: [1] } })], other: true });
  const x = parse(JSON.stringify(d), manifest);
  assert.equal(x.ok, true);
  assert.deepEqual(parse(serialize(x.data), manifest).data, x.data);
  assert.equal(x.data.items[0].odd.deep[0], 1);
});

test('each refusal has its own code', () => {
  assert.equal(code('{nope'), 'malformed');
  assert.equal(code([1]), 'malformed');
  assert.equal(code(data({ items: {} })), 'malformed');
  assert.equal(code('{"app":"demo-app","fileId":"f","schemaVersion":1,"x":1e400}'), 'malformed');
  assert.equal(code(data({ app: 'else' })), 'wrong-app');
  assert.equal(code(data({ fileId: undefined })), 'no-identity');
  assert.equal(code(data({ schemaVersion: 2 })), 'newer-version');
  assert.equal(code(data({ schemaVersion: 0 })), 'malformed');
  assert.equal(code(data({ items: [rec('i1'), rec('i1')] })), 'duplicate-id');
  assert.equal(code(data({ items: [{ id: 'i1' }] })), 'invalid-record');
  assert.equal(code(data({ items: [rec('i1', 1, { updatedAt: '2026-01-01' })] })), 'invalid-record');
  assert.equal(code(data({ items: [rec('i1', 1, { deletedAt: null })] })), 'invalid-record');
  assert.equal(code(data({ items: [rec('i1', 1, { total: 1.5 })] })), 'invalid-record');
  assert.equal(code(data({ settings: [] })), 'invalid-record');
});

test('a file without identity needs confirmation, which never replaces an identity', () => {
  const assumeIdentity = { app: 'demo-app', fileId: 'f9' };
  const x = parse(JSON.stringify(data({ fileId: undefined })), manifest, { assumeIdentity });
  assert.equal(x.data.fileId, 'f9');
  const kept = parse(JSON.stringify(data({ app: undefined })), manifest, { assumeIdentity });
  assert.equal(kept.data.fileId, 'file-1');
  assert.equal(code(data({ app: 'else', fileId: undefined }), { assumeIdentity }), 'wrong-app');
});

test('identity', () => {
  const full = data({ items: [rec('i1')] });
  assert.equal(checkIdentity(full, data(), manifest), 'same');
  assert.equal(checkIdentity(full, data({ fileId: 'x' }), manifest), 'different-file');
  assert.equal(checkIdentity(createEnvelope(manifest, { fileId: 'new' }), full, manifest), 'adopt');
  assert.equal(checkIdentity(full, data({ app: 'else' }), manifest), 'wrong-app');
});

test('upgrades run on a copy, and failure aborts', () => {
  const v3 = { ...manifest, schemaVersion: 3, upgrades: { 1: d => ({ ...d, a: 1 }), 2: d => ({ ...d, b: d.a + 1 }) } };
  const x = parse(JSON.stringify(data()), v3);
  assert.deepEqual([x.data.schemaVersion, x.data.b, x.upgradedFrom], [3, 2, 1]);
  const broken = { ...v3, upgrades: { ...v3.upgrades, 2: () => { throw new Error('boom'); } } };
  assert.equal(parse(JSON.stringify(data()), broken).code, 'upgrade-failed');
  assert.equal(parse(JSON.stringify(data()), { ...v3, upgrades: { 1: v3.upgrades[1] } }).code, 'missing-upgrade');
});

test('serialize refuses values JSON would silently change', () => {
  assert.throws(() => serialize(data({ x: NaN })));
  assert.throws(() => serialize(data({ x: new Date() })));
});

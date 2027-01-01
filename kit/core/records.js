// What merge, envelopes and store share: canonical text, change times, field groups and the manifest.

// The same as the KIT_VERSION file; a test and tools/vendor.mjs compare them.
export const KIT_VERSION = '0.10.0';

// Marks a text as a saved copy. It belongs to the text, not to the data: `parse` takes it out.
export const COPY_MARKER = 'copyMarker';
export const RESERVED_TOP = ['app', 'fileId', 'schemaVersion', 'kitVersion', COPY_MARKER];
// `notTaken` holds fingerprints of versions that a choice passed over, where an immutable field differed.
const RESERVED_FIELDS = ['id', 'createdAt', 'updatedAt', 'deletedAt', 'notTaken'];

export class DataError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DataError';
    this.code = code;
  }
}

export const isPlain = value => value !== null && typeof value === 'object'
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

// The same text for the same content, whatever the key order. Throws on what JSON would change silently.
export function canonical(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlain(value)) {
    const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  throw new DataError('malformed', `A value cannot be stored as JSON: ${String(value)}`);
}

// Throws exactly where `canonical` does, without building the text. Anything doubtful, very deep nesting
// included, is left to `canonical` to judge.
export function checkStorable(value) {
  if (!plainlyStorable(value, 0)) canonical(value);
}

function plainlyStorable(value, depth) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (depth > 500) return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) if (i in value && !plainlyStorable(value[i], depth + 1)) return false;
    return true;
  }
  if (!isPlain(value)) return false;
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (item !== undefined && !plainlyStorable(item, depth + 1)) return false;
  }
  return true;
}

// Whether two JSON values have the same canonical text: key order and `undefined` keys do not count.
export function sameJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  let extra = 0;
  for (const key of Object.keys(a)) {
    if (a[key] === undefined) continue;
    if (!Object.hasOwn(b, key) || !sameJson(a[key], b[key])) return false;
    extra -= 1;
  }
  for (const key of Object.keys(b)) if (b[key] !== undefined) extra += 1;
  return extra === 0;
}

export const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// A short stand-in for some content (FNV-1a, 64 bits). It tells changes apart, and is no guard against forgery.
export function fingerprint(value) {
  let hash = 0xcbf29ce484222325n;
  const text = canonical(value);
  for (let i = 0; i < text.length; i += 1) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;
export const isTime = value => typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value));
export const ms = value => (value === undefined ? -Infinity : Date.parse(value));

// A new change time: now, but always after every one of `after`, even on a slow clock.
export function nextTime(now, ...after) {
  const floor = after.filter(v => v !== undefined).map(v => Date.parse(v) + 1);
  return new Date(Math.max(new Date(now).getTime(), ...floor)).toISOString();
}

export const specOf = (manifest, name) => (Object.hasOwn(manifest.collections, name)
  ? manifest.collections[name] : manifest.singletons[name]);

export function checkManifest(manifest) {
  const fail = why => { throw new DataError('bad-manifest', `The manifest is wrong: ${why}`); };
  if (!isPlain(manifest) || typeof manifest.app !== 'string' || !manifest.app) fail('app is missing.');
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1) fail('schemaVersion must be 1 or more.');
  if (!isPlain(manifest.collections)) fail('collections is missing.');
  const names = [...Object.keys(manifest.collections), ...Object.keys(manifest.singletons ?? {})];
  if (new Set(names).size !== names.length || names.some(n => RESERVED_TOP.includes(n) || n === '__proto__')) {
    fail('a collection or singleton name is repeated or reserved.');
  }
  for (const name of names) {
    const groups = specOf(manifest, name).groups ?? {};
    if (Object.values(groups).some(g => !Array.isArray(g?.fields))) fail(`a group has no list of fields (${name}).`);
    if (Object.values(groups).some(g => g.revives !== undefined && typeof g.revives !== 'boolean')) {
      fail(`revives must be true or false (${name}).`);
    }
    // A union group is one list with no mark: its items are joined, so there is nothing to vouch for.
    if (Object.values(groups).some(g => g.union !== undefined && typeof g.union !== 'boolean')) {
      fail(`union must be true or false (${name}).`);
    }
    if (Object.values(groups).some(g => g.union && (g.fields.length !== 1 || g.mark !== undefined))) {
      fail(`a union group has exactly one field and no mark (${name}).`);
    }
    const times = Object.values(groups).map(g => g.time);
    const fields = Object.values(groups).flatMap(g => g.fields);
    if (Object.keys(groups).some(g => ['default', 'main', '*'].includes(g))) fail(`"default", "main" and "*" are reserved group names (${name}).`);
    const { immutable = [] } = specOf(manifest, name);
    if (!Array.isArray(immutable) || immutable.some(f => typeof f !== 'string' || RESERVED_FIELDS.includes(f))) {
      fail(`immutable must list the app's own fields (${name}).`);
    }
    for (const [own, { mark, fields: held }] of Object.entries(groups)) {
      if (mark === undefined) continue;
      const covered = mark.covers === 'main' || mark.covers === 'default'
        || (mark.covers !== own && Object.hasOwn(groups, mark.covers));
      if (!covered || !held.includes(mark.field) || !held.includes(mark.basis) || mark.field === mark.basis
        || [mark.strong, mark.fallback, mark.empty].some(v => typeof v !== 'string')) {
        fail(`a mark is incomplete or names what is not there (${name}.${own}).`);
      }
    }
    if (new Set(times).size !== times.length || new Set(fields).size !== fields.length) {
      fail(`a time field or field is in two groups (${name}).`);
    }
    if (times.some(x => !x || RESERVED_FIELDS.includes(x) || fields.includes(x))
      || fields.some(x => RESERVED_FIELDS.includes(x))) fail(`a reserved field is used in a group (${name}).`);
  }
  for (const { from, to, ids } of manifest.references ?? []) {
    if (!Object.hasOwn(manifest.collections, from) || !Object.hasOwn(manifest.collections, to)
      || typeof ids !== 'function') fail('a reference names an unknown collection or has no ids function.');
  }
}

// A fingerprint of what decides how data merges: collections, groups, immutable fields, singletons and reference
// ends. Functions and `schemaVersion` are left out. An app pins the two together, so that a change of shape cannot
// pass without a new version.
export function shapeOf(manifest) {
  const sorted = list => [...list].sort(compare);
  const group = ({ time, fields, revives, union, mark }) => ({
    time, fields: sorted(fields), revives: revives !== false, union: union === true,
    ...(mark && { mark: {
      field: mark.field, basis: mark.basis, covers: mark.covers === 'main' ? 'default' : mark.covers,
      strong: mark.strong, fallback: mark.fallback, empty: mark.empty,
    } }),
  });
  const specs = held => Object.fromEntries(Object.entries(held).map(([name, { groups = {}, immutable = [] }]) => [name, {
    groups: Object.fromEntries(Object.entries(groups).map(([key, value]) => [key, group(value)])),
    immutable: sorted(immutable),
  }]));
  return fingerprint({
    collections: specs(manifest.collections),
    singletons: specs(manifest.singletons ?? {}),
    references: sorted((manifest.references ?? []).map(({ from, to }) => canonical([from, to]))),
  });
}

// The groups of a record, the default one first: {name, time, has(key)}, and `fields` for all but the default.
export function groupsOf(spec) {
  const groups = Object.entries(spec.groups ?? {});
  const taken = new Set([...RESERVED_FIELDS, ...groups.flatMap(([, g]) => [g.time, ...g.fields])]);
  return [
    { name: 'default', time: 'updatedAt', revives: true, has: key => !taken.has(key) },
    ...groups.map(([name, g]) => ({
      name, time: g.time, fields: g.fields, revives: g.revives !== false, union: g.union === true,
      has: key => g.fields.includes(key),
    })),
  ];
}

export const groupValues = (record, group) => Object.fromEntries(
  Object.entries(record ?? {}).filter(([key, v]) => group.has(key) && v !== undefined),
);

// What is wrong with the form of one record, as text, or null. The app's own rules are not checked here.
export function recordProblem(record, spec, singleton, groups = groupsOf(spec)) {
  if (!isPlain(record)) return 'is not an object';
  if (!singleton && (typeof record.id !== 'string' || !record.id)) return 'has no ID';
  if (singleton && record.deletedAt !== undefined) return 'cannot be deleted';
  if (record.createdAt !== undefined && !isTime(record.createdAt)) return 'has an unreadable createdAt';
  if (record.deletedAt !== undefined && !isTime(record.deletedAt)) return 'has an unreadable deletedAt';
  for (const group of groups) {
    const used = group.name === 'default' || record[group.time] !== undefined
      || group.fields.some(field => Object.hasOwn(record, field) && record[field] !== undefined);
    if (used && !isTime(record[group.time])) return `needs a valid ${group.time}`;
    if (group.union && record[group.fields[0]] !== undefined && !Array.isArray(record[group.fields[0]])) {
      return `needs a list in ${group.fields[0]}`;
    }
  }
  return null;
}

// Throws on a form that merge cannot handle safely.
export function checkShape(data, manifest) {
  if (!isPlain(data)) throw new DataError('malformed', 'The data is not an object.');
  for (const name of Object.keys(manifest.collections)) {
    // Only a collection that is not there counts as empty. null is damage.
    const list = data[name] === undefined ? [] : data[name];
    if (!Array.isArray(list)) throw new DataError('malformed', `"${name}" is not a list.`);
    const seen = new Set();
    const spec = manifest.collections[name];
    const groups = groupsOf(spec);
    for (const record of list) {
      const problem = recordProblem(record, spec, false, groups);
      if (problem) throw new DataError('invalid-record', `A record in "${name}" ${problem}: ${record?.id ?? ''}`);
      if (seen.has(record.id)) {
        throw new DataError('duplicate-id', `Two records in "${name}" have the same ID, "${record.id}".`);
      }
      seen.add(record.id);
    }
  }
  for (const name of Object.keys(manifest.singletons ?? {})) {
    if (data[name] === undefined) continue;
    const problem = recordProblem(data[name], manifest.singletons[name], true);
    if (problem) throw new DataError('invalid-record', `"${name}" ${problem}.`);
  }
}

export const knownKeys = manifest => new Set([
  ...RESERVED_TOP, ...Object.keys(manifest.collections), ...Object.keys(manifest.singletons ?? {}),
]);

// A copy with every collection present and in order of ID, for comparing.
export function normalize(data, manifest) {
  const out = structuredClone(data);
  for (const name of Object.keys(manifest.collections)) {
    out[name] = (out[name] ?? []).sort((a, b) => compare(a.id, b.id));
  }
  return out;
}

// No records, deletion marks, unknown data or edited settings.
export function isBlank(data, manifest) {
  const known = knownKeys(manifest);
  return Object.keys(manifest.collections).every(name => !data[name]?.length)
    && Object.entries(manifest.singletons ?? {}).every(([name, spec]) => !data[name]
      || groupsOf(spec).every(g => data[name][g.time] === undefined || Date.parse(data[name][g.time]) === 0))
    && Object.keys(data).every(key => known.has(key) || data[key] === undefined);
}

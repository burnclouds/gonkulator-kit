// Merging two copies of one data file, by a manifest. Pure: inputs are never changed.
// The merged data does not depend on which copy is `base`; the report is told from `base`.

import {
  DataError, canonical, checkManifest, checkShape, compare, fingerprint, groupValues, groupsOf, isBlank, knownKeys, ms,
  nextTime, specOf,
} from './records.js';

const DAY = 24 * 60 * 60 * 1000;
const SIDES = ['base', 'incoming'];

// Whether a record is live by its own times, in the groups that revive. A change at the moment of deletion loses.
export const selfLive = (record, spec) => record.deletedAt === undefined
  || groupsOf(spec).some(g => g.revives && ms(record[g.time]) > ms(record.deletedAt));

// Map of collection to Set of live IDs: live by itself, or referenced by a live record.
export function liveIds(data, manifest) {
  const live = new Map();
  const byId = new Map();
  const queue = [];
  for (const [name, spec] of Object.entries(manifest.collections)) {
    live.set(name, new Set());
    byId.set(name, new Map((data[name] ?? []).map(r => [r.id, r])));
    for (const record of byId.get(name).values()) {
      if (selfLive(record, spec)) {
        live.get(name).add(record.id);
        queue.push([name, record]);
      }
    }
  }
  while (queue.length) {
    const [name, record] = queue.pop();
    for (const { from, to, ids } of manifest.references ?? []) {
      if (from !== name) continue;
      for (const id of ids(record) ?? []) {
        if (byId.get(to).has(id) && !live.get(to).has(id)) {
          live.get(to).add(id);
          queue.push([to, byId.get(to).get(id)]);
        }
      }
    }
  }
  return live;
}

// An edit of a record: each group with a changed field gets a new time. `undefined` removes a field.
export function editRecord(record, changes, spec, now) {
  const out = structuredClone({ ...record, ...changes });
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  for (const group of groupsOf(spec)) {
    if (canonical(groupValues(record, group)) !== canonical(groupValues(out, group))) {
      out[group.time] = nextTime(now, record[group.time], record.deletedAt);
    }
  }
  return out;
}

// An edit that always leaves the record live, even where the values are what it already had.
export function putRecord(record, changes, spec, now) {
  const out = editRecord(record, changes, spec, now);
  return selfLive(out, spec) ? out : restoreRecord(out, spec, now);
}

// The distinct items of a list, in the order a union group keeps them: by canonical text.
export function unionOrder(list) {
  const byText = new Map(list.map(item => [canonical(item), item]));
  return [...byText.keys()].sort(compare).map(text => byText.get(text));
}

// The values of a union group of two records. Lists alike stay as they are; otherwise the distinct items of both.
function unionValues([a, b], { fields: [field] }) {
  if (canonical(a) === canonical(b)) return a;
  return { [field]: unionOrder([...(a[field] ?? []), ...(b[field] ?? [])]) };
}

// For an undo that takes back only part of a record: each group that holds the values `saved` has gets the time
// `saved` has, or none. Where the deletion marks differ, `next` is returned as it is, since an older time could
// then leave the record deleted.
export function asSaved(next, saved, spec) {
  if (!saved || next.deletedAt !== saved.deletedAt) return next;
  const out = structuredClone(next);
  for (const group of groupsOf(spec)) {
    if (canonical(groupValues(next, group)) !== canonical(groupValues(saved, group))) continue;
    if (saved[group.time] === undefined) delete out[group.time];
    else out[group.time] = saved[group.time];
  }
  return out;
}

// Reverses a deletion, contents as they are.
export function restoreRecord(record, spec, now) {
  const times = groupsOf(spec).map(g => record[g.time]);
  return { ...structuredClone(record), updatedAt: nextTime(now, ...times, record.deletedAt) };
}

// A deletion mark that follows every change time of the record, keeping its contents.
export function deleteRecord(record, spec, now) {
  const times = groupsOf(spec).map(g => record[g.time]);
  return { ...structuredClone(record), deletedAt: nextTime(now, ...times, record.deletedAt) };
}

const markOf = (spec, group) => {
  const mark = spec.groups?.[group]?.mark;
  if (!mark) throw new Error(`The group "${group}" has no mark.`);
  return mark;
};

// The fields that a mark vouches for, as a fingerprint.
function basisOf(record, spec, mark) {
  const name = mark.covers === 'main' ? 'default' : mark.covers;
  return fingerprint(groupValues(record, groupsOf(spec).find(g => g.name === name)));
}

// What a mark reads as: the strong value only while what it covers is as it was when marked.
export function effectiveMark(record, spec, group) {
  const mark = markOf(spec, group);
  const value = record[mark.field] ?? mark.empty;
  if (value !== mark.strong) return value;
  return record[mark.basis] === basisOf(record, spec, mark) ? value : mark.fallback;
}

export function setMark(record, spec, group, value, now) {
  const mark = markOf(spec, group);
  const basis = value === mark.empty ? undefined : basisOf(record, spec, mark);
  return editRecord(record, { [mark.field]: value, [mark.basis]: basis }, spec, now);
}

// The marks of `record` that are stored as strong and do not hold, where one of `copies` had it holding. With
// `newlySet`, also where a copy did not have it at all.
export function marksInvalidated(record, copies, spec, { newlySet = false } = {}) {
  const found = [];
  for (const [group, { mark }] of Object.entries(spec.groups ?? {})) {
    if (!mark || record[mark.field] !== mark.strong || effectiveMark(record, spec, group) === mark.strong) continue;
    const news = copies.some(copy => copy
      && (effectiveMark(copy, spec, group) === mark.strong || (newlySet && copy[mark.field] !== mark.strong)));
    if (news) found.push({ group, field: mark.field, stored: mark.strong, reads: mark.fallback });
  }
  return found;
}

// The marks that one of `copies` reads as strong and `record` does not even store as strong: a later, weaker mark
// took their place. A stored strong value that no longer holds is `marksInvalidated`'s to say. `copies` are
// [base, incoming]; one that is not live is passed as undefined.
function marksWeakened(record, copies, spec) {
  const found = [];
  for (const [group, { mark }] of Object.entries(spec.groups ?? {})) {
    if (!mark || record[mark.field] === mark.strong) continue;
    const at = copies.findIndex(copy => copy && effectiveMark(copy, spec, group) === mark.strong);
    if (at >= 0) {
      found.push({ group, field: mark.field, from: SIDES[at], was: mark.strong, reads: effectiveMark(record, spec, group) });
    }
  }
  return found;
}

export const unresolved = report => report.conflicts.filter(c => c.choice === null);

const later = (a, b) => {
  if (a === undefined || b === undefined) return a ?? b;
  if (ms(a) !== ms(b)) return ms(a) > ms(b) ? a : b;
  return compare(a, b) <= 0 ? a : b;
};
const earlier = (a, b) => {
  if (a === undefined || b === undefined) return a ?? b;
  if (ms(a) !== ms(b)) return ms(a) < ms(b) ? a : b;
  return compare(a, b) <= 0 ? a : b;
};

const listed = record => (Array.isArray(record.notTaken) ? record.notTaken : []);
const passedOver = (a, b, ...more) => [...new Set([...listed(a), ...listed(b), ...more])].sort(compare);

// One version of a record, told by its field groups and their times.
const version = (record, spec) => fingerprint(groupsOf(spec).map(g => [record[g.time] ?? null, groupValues(record, g)]));

const differingImmutable = (a, b, spec) => (spec.immutable ?? [])
  .filter(field => canonical(a[field] ?? null) !== canonical(b[field] ?? null));

// One record from both copies. `ties` are the groups changed at one moment in two ways.
function joinRecords(a, b, spec, choices, keyOf) {
  if (!a || !b) return { record: structuredClone(a ?? b), ties: [], lost: [] };
  const parts = [];
  const ties = [];
  // Older values of `b` that differ and so are not taken.
  const lost = [];
  if (a.id !== undefined) parts.push(['id', a.id]);
  const createdAt = earlier(a.createdAt, b.createdAt);
  if (createdAt !== undefined) parts.push(['createdAt', createdAt]);
  for (const group of groupsOf(spec)) {
    const values = [groupValues(a, group), groupValues(b, group)];
    const texts = values.map(canonical);
    const times = [a[group.time], b[group.time]];
    let pick = 0;
    let time = later(...times);
    if (group.union) {
      // Nothing is left out, so there is never a tie or a skipped value.
      parts.push(...Object.entries(unionValues(values, group)));
      if (time !== undefined) parts.push([group.time, time]);
      continue;
    }
    if (ms(times[0]) !== ms(times[1])) {
      pick = ms(times[0]) > ms(times[1]) ? 0 : 1;
      if (pick === 0 && times[1] !== undefined && texts[0] !== texts[1]) {
        lost.push({ group: group.name, kept: values[0], incoming: values[1], times: { kept: times[0], incoming: times[1] } });
      }
    } else if (texts[0] !== texts[1]) {
      const key = keyOf(group.name);
      const choice = choices.get(key) ?? null;
      // Until chosen, the same one from either side.
      pick = choice ? SIDES.indexOf(choice) : (texts[0] < texts[1] ? 0 : 1);
      ties.push({ key, revives: group.revives, group: group.name, time: group.time, choice, base: values[0], incoming: values[1] });
    }
    time = ms(times[0]) === ms(times[1]) ? time : times[pick];
    parts.push(...Object.entries(values[pick]));
    if (time !== undefined) parts.push([group.time, time]);
  }
  const deletedAt = later(a.deletedAt, b.deletedAt);
  if (deletedAt !== undefined) parts.push(['deletedAt', deletedAt]);
  const notTaken = passedOver(a, b);
  if (notTaken.length) parts.push(['notTaken', notTaken]);
  return { record: structuredClone(Object.fromEntries(parts)), ties, lost: structuredClone(lost) };
}

// What the app's own check says of one record. A check that cannot run counts as a failure.
function problems(spec, record) {
  try {
    return spec.validate?.(structuredClone(record)) ?? [];
  } catch (error) {
    return [error.message];
  }
}

// The groups of two copies that are each valid may not be valid together.
const clash = (a, b, record, spec) => a !== undefined && b !== undefined && problems(spec, record).length > 0
  && !problems(spec, a).length && !problems(spec, b).length;

const lastTime = (record, spec) => groupsOf(spec).map(g => record[g.time]).reduce(later, undefined);

// Which whole record stands until one is chosen: the one changed last, the same from either side.
function latest(a, b, spec) {
  const rank = record => {
    const groups = groupsOf(spec);
    const last = Math.max(...groups.map(g => ms(record[g.time])));
    const content = canonical(groups.map(g => [record[g.time] ?? null, groupValues(record, g)]));
    return [last, content];
  };
  const [x, y] = [rank(a), rank(b)];
  if (x[0] !== y[0]) return x[0] > y[0] ? 0 : 1;
  return x[1] <= y[1] ? 0 : 1;
}

// One copy's record taken whole, in place of the mixed one. A union group stays joined, or the other copy's items
// would return at the next merge.
function wholeRecord(source, joined, spec) {
  const parts = [];
  if (joined.id !== undefined) parts.push(['id', joined.id]);
  if (joined.createdAt !== undefined) parts.push(['createdAt', joined.createdAt]);
  for (const group of groupsOf(spec)) {
    const from = group.union ? joined : source;
    parts.push(...Object.entries(groupValues(from, group)));
    if (from[group.time] !== undefined) parts.push([group.time, from[group.time]]);
  }
  if (joined.deletedAt !== undefined) parts.push(['deletedAt', joined.deletedAt]);
  if (joined.notTaken !== undefined) parts.push(['notTaken', joined.notTaken]);
  return structuredClone(Object.fromEntries(parts));
}

const versionParts = v => String(v).split('.').map(Number);
function higherVersion(a, b) {
  if (a === undefined || b === undefined) return a ?? b;
  const [x, y] = [versionParts(a), versionParts(b)];
  if (![...x, ...y].every(Number.isFinite)) return compare(String(a), String(b)) >= 0 ? a : b;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? a : b;
  }
  return compare(String(a), String(b)) <= 0 ? a : b;
}

// Refuses what must not be merged. True if a blank `base` takes the identity of `incoming`.
function adopts(base, incoming, manifest) {
  if (base.app !== manifest.app || incoming.app !== manifest.app) {
    throw new DataError('wrong-app', `Not merged: the app is "${incoming.app}" and "${base.app}", not "${manifest.app}".`);
  }
  if (base.schemaVersion !== manifest.schemaVersion || incoming.schemaVersion !== manifest.schemaVersion) {
    throw new DataError('wrong-version', 'Not merged: both copies must be brought to the current version first.');
  }
  if (base.fileId === incoming.fileId) return false;
  if (isBlank(base, manifest)) return true;
  throw new DataError('different-file', `Not merged: this is a different data file (${incoming.fileId}, not ${base.fileId}).`);
}

function futureWarnings(copies, manifest, now) {
  const limit = new Date(now).getTime() + DAY;
  const found = new Map();
  const look = (collection, record) => {
    const fields = [...groupsOf(specOf(manifest, collection)).map(g => g.time), 'createdAt', 'deletedAt'];
    for (const field of fields) {
      if (record[field] !== undefined && ms(record[field]) > limit) {
        const warning = { type: 'future', collection, id: record.id ?? null, field, time: record[field] };
        found.set(canonical(warning), warning);
      }
    }
  };
  for (const data of copies) {
    for (const name of Object.keys(manifest.collections)) for (const record of data[name] ?? []) look(name, record);
    for (const name of Object.keys(manifest.singletons ?? {})) if (data[name]) look(name, data[name]);
  }
  return [...found.values()];
}

// A chosen whole record gets a new time on every group either copy uses, or the other's groups would return.
function retime(record, spec, copies, { byItself, deletedAt }, now) {
  const groups = groupsOf(spec);
  const times = copies.flatMap(copy => groups.map(g => copy[g.time])).filter(x => x !== undefined);
  // A deleted record stays deleted: the least time that beats both, with the mark no earlier.
  const time = byItself
    ? nextTime(now, ...times, deletedAt)
    : new Date(Math.max(...times.map(ms)) + 1).toISOString();
  for (const g of groups) if (copies.some(copy => copy[g.time] !== undefined)) record[g.time] = time;
  if (!byItself && ms(record.deletedAt) < ms(time)) record.deletedAt = time;
}

const put = (target, key, value) => Object.defineProperty(target, key, {
  value, enumerable: true, writable: true, configurable: true,
});

/**
 * @param {object} base the data in hand
 * @param {object} incoming the other copy
 * @param {object} manifest see docs/manifest-contract.md
 * @param {{now?: string|Date, choices?: Object<string,'base'|'incoming'>}} [options]
 * @returns {{result: object, report: object}}
 */
export function merge(base, incoming, manifest, { now, choices = {} } = {}) {
  checkManifest(manifest);
  checkShape(base, manifest);
  checkShape(incoming, manifest);
  const adopt = adopts(base, incoming, manifest);
  const chosen = new Map(Object.entries(choices));
  if (chosen.size && now === undefined) throw new Error('A choice needs `now` for its new time.');
  for (const side of chosen.values()) {
    if (!SIDES.includes(side)) throw new DataError('unknown-choice', 'A choice is "base" or "incoming".');
  }

  // A blank base has nothing to keep but its own unedited settings, which give way.
  const own = adopt ? { kitVersion: base.kitVersion } : base;
  const result = { app: manifest.app, fileId: incoming.fileId, schemaVersion: manifest.schemaVersion };
  const kitVersion = higherVersion(own.kitVersion, incoming.kitVersion);
  if (kitVersion !== undefined) result.kitVersion = kitVersion;

  const tied = [];
  const skipped = [];
  const settle = (collection, id, spec, a, b, singleton) => {
    let { record, ties, lost } = joinRecords(a, b, spec, chosen, group => JSON.stringify([collection, id, group]));
    let whole = null;
    const kinds = a && b ? differingImmutable(a, b, spec) : [];
    // A version that an earlier choice passed over gives way without being asked about again.
    const before = kinds.length ? [listed(b).includes(version(a, spec)), listed(a).includes(version(b, spec))] : [];
    if (before[0] !== before[1]) {
      record = wholeRecord(before[0] ? b : a, record, spec);
      ties = [];
      // The other copy is not taken: said, as any value left out is. `times` are each record's latest.
      lost = before[1] ? [{ group: '*', kept: a, incoming: b, times: { kept: lastTime(a, spec), incoming: lastTime(b, spec) } }] : [];
    } else if (kinds.length || clash(a, b, record, spec)) {
      const key = JSON.stringify([collection, id, '*']);
      const choice = chosen.get(key) ?? null;
      const errors = kinds.length ? kinds.map(field => `"${field}" differs`) : problems(spec, record);
      const pick = choice ? SIDES.indexOf(choice) : latest(a, b, spec);
      // Kept from before: whether the mixed record stood by itself, and the times its new ones must pass.
      whole = { key, choice, errors, byItself: singleton || selfLive(record, spec), deletedAt: record.deletedAt };
      record = wholeRecord([a, b][pick], record, spec);
      // Timed now, so that what is live is judged by the record as it will be.
      if (choice) {
        retime(record, spec, [a, b], whole, now);
        if (kinds.length) record.notTaken = passedOver(a, b, version([a, b][1 - pick], spec));
      }
      lost = [];
    }
    if (ties.length || whole) tied.push({ collection, id, spec, record, ties, whole, singleton, a, b });
    skipped.push(...lost.map(one => ({ collection, id, ...one })));
    return record;
  };
  for (const [name, spec] of Object.entries(manifest.collections)) {
    const mine = new Map((own[name] ?? []).map(r => [r.id, r]));
    const theirs = new Map((incoming[name] ?? []).map(r => [r.id, r]));
    result[name] = [...new Set([...mine.keys(), ...theirs.keys()])].sort(compare)
      .map(id => settle(name, id, spec, mine.get(id), theirs.get(id), false));
  }
  for (const [name, spec] of Object.entries(manifest.singletons ?? {})) {
    if (own[name] === undefined && incoming[name] === undefined) continue;
    result[name] = settle(name, null, spec, own[name], incoming[name], true);
  }

  // Data this version does not know is kept whole. It has no change time, so two values need a choice.
  const known = knownKeys(manifest);
  const conflicts = [];
  const unknown = [...new Set([...Object.keys(own), ...Object.keys(incoming)])].filter(k => !known.has(k)).sort(compare);
  for (const key of unknown) {
    const a = Object.hasOwn(own, key) ? own[key] : undefined;
    const b = Object.hasOwn(incoming, key) ? incoming[key] : undefined;
    let value = a === undefined ? b : a;
    if (a !== undefined && b !== undefined && canonical(a) !== canonical(b)) {
      const id = JSON.stringify(['$top', key, null]);
      const choice = chosen.get(id) ?? null;
      value = choice ? (choice === 'base' ? a : b) : (canonical(a) < canonical(b) ? a : b);
      conflicts.push({ key: id, collection: key, id: null, group: null, choice, base: a, incoming: b });
    }
    if (value !== undefined) put(result, key, structuredClone(value));
  }

  // Conflicts and new times, by what is live once the choices are in.
  const warnings = [];
  const live = liveIds(result, manifest);
  // A choice may leave another chosen record dead, so those keys stay good.
  const keys = new Set(conflicts.map(c => c.key));
  for (const { collection, id, spec, record, ties, whole, singleton, a, b } of tied) {
    const isLive = singleton || live.get(collection).has(id);
    if (whole) {
      // The one whole-record choice takes the place of any choice by group.
      for (const tie of ties) keys.add(tie.key);
      keys.add(whole.key);
      if (!isLive) {
        warnings.push({ type: 'deadConflict', collection, id, base: structuredClone(a), incoming: structuredClone(b) });
      } else {
        conflicts.push({
          key: whole.key, collection, id, group: '*', choice: whole.choice, base: a, incoming: b, errors: whole.errors,
        });
      }
      continue;
    }
    const byItself = singleton || selfLive(record, spec);
    if (!isLive) {
      warnings.push({ type: 'deadConflict', collection, id, base: structuredClone(a), incoming: structuredClone(b) });
    }
    for (const tie of ties) {
      keys.add(tie.key);
      if (isLive) {
        conflicts.push({ key: tie.key, collection, id, group: tie.group, choice: tie.choice, base: tie.base, incoming: tie.incoming });
      }
      if (!tie.choice) continue;
      if (byItself) {
        record[tie.time] = nextTime(now, record[tie.time], record.deletedAt);
      } else {
        // A deleted record stays deleted: the least time that beats the tie, with the mark no earlier.
        record[tie.time] = new Date(ms(record[tie.time]) + 1).toISOString();
        if (tie.revives && ms(record.deletedAt) < ms(record[tie.time])) record.deletedAt = record[tie.time];
      }
    }
  }
  for (const key of chosen.keys()) {
    if (!keys.has(key)) throw new DataError('unknown-choice', `There is no conflict for the choice ${key}.`);
  }
  conflicts.sort((a, b) => compare(a.key, b.key));

  const report = describe(base, incoming, result, manifest, adopt);
  report.conflicts = structuredClone(conflicts);
  report.skipped = skipped;
  report.warnings.push(...warnings);
  if (now !== undefined) report.warnings.push(...futureWarnings([base, incoming], manifest, now));
  return { result, report };
}

// Live records that point at a record which is not there at all.
function missingReferences(data, manifest, live) {
  const found = new Map();
  for (const { from, to, ids } of manifest.references ?? []) {
    const present = new Set((data[to] ?? []).map(r => r.id));
    for (const record of data[from] ?? []) {
      if (!live.get(from).has(record.id)) continue;
      for (const targetId of ids(record) ?? []) {
        if (targetId === undefined || targetId === null || targetId === '' || present.has(targetId)) continue;
        const warning = { type: 'missingReference', collection: from, id: record.id, target: to, targetId };
        found.set(canonical(warning), warning);
      }
    }
  }
  return [...found.values()];
}

// What `result` changes in `base`.
function describe(base, incoming, result, manifest, adopt) {
  const report = { added: [], changed: [], removed: [], restored: [], skipped: [], conflicts: [], warnings: [] };
  const wasLive = liveIds(base, manifest);
  const isLive = liveIds(result, manifest);
  const theirsLive = liveIds(incoming, manifest);
  const item = (collection, id, before, after, more) => structuredClone({ collection, id, before, after, ...more });
  report.warnings.push(...missingReferences(result, manifest, isLive));

  for (const [name, spec] of Object.entries(manifest.collections)) {
    const before = new Map((base[name] ?? []).map(r => [r.id, r]));
    const theirs = new Map((incoming[name] ?? []).map(r => [r.id, r]));
    for (const record of result[name]) {
      const { id } = record;
      const old = before.get(id);
      const live = isLive.get(name).has(id);
      if (live && !selfLive(record, spec)) report.warnings.push({ type: 'referencedDeleted', collection: name, id });
      if (manifest.warn && old && theirs.has(id) && canonical(old) !== canonical(theirs.get(id))) {
        const found = manifest.warn(structuredClone({ collection: name, base: old, incoming: theirs.get(id), merged: record }));
        for (const one of found ?? []) {
          report.warnings.push({ type: 'app', collection: name, id, ...(typeof one === 'string' ? { message: one } : one) });
        }
      }
      if (live) {
        // Two copies that are alike cannot make a mark newly invalid.
        const copies = old && theirs.has(id) && canonical(old) !== canonical(theirs.get(id)) ? [old, theirs.get(id)] : [];
        for (const found of marksInvalidated(record, copies, spec)) {
          report.warnings.push({ type: 'markInvalidated', collection: name, id, ...found });
        }
        const marked = copies.length && [
          wasLive.get(name).has(id) ? old : undefined, theirsLive.get(name).has(id) ? theirs.get(id) : undefined,
        ];
        for (const found of marked ? marksWeakened(record, marked, spec) : []) {
          report.warnings.push({ type: 'markWeakened', collection: name, id, ...found });
        }
      }
      if (!old) {
        report.added.push(item(name, id, undefined, record, { live }));
        continue;
      }
      const was = wasLive.get(name).has(id);
      // A deletion that is new here and does not hold.
      const overridden = live && record.deletedAt !== undefined && ms(record.deletedAt) > ms(old.deletedAt);
      // Or one that was live only by reference and now stands by itself.
      const revived = live && !selfLive(old, spec) && selfLive(record, spec);
      if (live && (!was || overridden || revived)) {
        report.restored.push(item(name, id, old, record, { reason: selfLive(record, spec) ? 'edited' : 'referenced' }));
      } else if (was && !live) report.removed.push(item(name, id, old, record));
      else if (canonical(old) !== canonical(record)) report.changed.push(item(name, id, old, record, { live }));
    }
  }

  const known = knownKeys(manifest);
  const singles = new Set(Object.keys(manifest.singletons ?? {}));
  for (const key of Object.keys(result).filter(k => !known.has(k) || singles.has(k))) {
    const old = Object.hasOwn(base, key) && !(adopt && singles.has(key)) ? base[key] : undefined;
    if (old === undefined) report.added.push(item(key, null, undefined, result[key]));
    else if (canonical(old) !== canonical(result[key])) report.changed.push(item(key, null, old, result[key]));
  }
  return report;
}

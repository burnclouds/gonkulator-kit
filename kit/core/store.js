// The copy kept on this device. Nothing is written unless the whole operation succeeds.
// The data is kept as its file text, which is also the mark of what a review was made from.

import { indexedDBBackend } from './backends.js';
import { checkIdentity, createEnvelope, parse, serialize, validate } from './envelopes.js';
import { liveIds, marksInvalidated, merge, selfLive, unionOrder, unresolved } from './merge.js';
import {
  DataError, canonical, checkManifest, checkShape, fingerprint, groupValues, groupsOf, isPlain, knownKeys, ms, nextTime,
  normalize, sameJson, specOf,
} from './records.js';

export { memoryBackend, indexedDBBackend, databaseName } from './backends.js';

const DATA = 'data';
const UNDO = 'undo';
const SAVED = 'stepEndedBySave';
const PRE_UPGRADE = 'preUpgrade';
const BEFORE_REPAIR = 'beforeRepair';
const CALCULATOR = 'calculatorState';
// Device values are prefixed, so that no key of the app's can reach the data or the undo copy.
const DEVICE = 'device:';
const isDeviceKey = key => typeof key === 'string' && key !== '';
const savedKey = (destination, fileId) => `lastSaved:${JSON.stringify([destination, fileId])}`;

const ok = more => ({ ok: true, ...more });
const refused = (code, message, more) => ({ ok: false, code, message, ...more });

const comparable = (data, manifest) => {
  const { kitVersion, ...rest } = normalize(data, manifest);
  return canonical(rest);
};

// Whether two readings of the data hold the same: records count by ID, in any order.
function sameContents(before, after, manifest) {
  const own = (data, key) => (Object.hasOwn(data, key) ? data[key] : undefined);
  const names = new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(manifest.collections)]);
  return [...names].every(name => {
    const [a, b] = [own(before, name), own(after, name)];
    if (!Object.hasOwn(manifest.collections, name)) {
      return a === undefined || b === undefined ? a === b : sameJson(a, b);
    }
    const mine = new Map((a ?? []).map(r => [r.id, r]));
    // IDs are not repeated in checked data.
    return mine.size === (b ?? []).length && (b ?? []).every(r => mine.has(r.id) && sameJson(mine.get(r.id), r));
  });
}

// What is wrong with an edit, as text, or null. A record may not vanish, and what changes needs a later time.
// With `saved`, the last saved copy of this data, a change may also be taken back to exactly what it holds.
function editProblem(before, after, manifest, saved) {
  for (const key of ['app', 'fileId', 'schemaVersion']) {
    if (after[key] !== before[key]) return `An edit cannot change ${key}.`;
  }
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) return `An edit cannot take out "${key}".`;
  }
  // `kept` is the record as `saved` has it, or undefined.
  const check = (name, old, next, kept) => {
    const spec = specOf(manifest, name);
    if (old.createdAt !== undefined && next.createdAt !== old.createdAt) return `An edit cannot change createdAt in "${name}".`;
    for (const field of [...(spec.immutable ?? []), 'notTaken']) {
      if (canonical(old[field] ?? null) !== canonical(next[field] ?? null)) {
        return `An edit cannot change ${field} in "${name}". Delete the record and create another.`;
      }
    }
    for (const group of groupsOf(spec)) {
      const changed = canonical(groupValues(old, group)) !== canonical(groupValues(next, group));
      const forward = changed ? ms(next[group.time]) > ms(old[group.time]) : ms(next[group.time]) >= ms(old[group.time]);
      const putBack = () => kept !== undefined && next[group.time] === kept[group.time]
        && canonical(groupValues(next, group)) === canonical(groupValues(kept, group));
      if (!forward && !putBack()) return `A change in "${name}" needs a later ${group.time}.`;
    }
    // The deletion mark as `saved` has it, absent included, stands whatever it does to the record.
    if (kept !== undefined && next.deletedAt === kept.deletedAt) return null;
    if (old.id !== undefined && next.deletedAt !== undefined && next.deletedAt === old.deletedAt
      && canonical(old) !== canonical(next) && !selfLive(next, spec)) {
      return `An edit in "${name}" would leave the record deleted. Put it again to bring it back.`;
    }
    if (next.deletedAt !== old.deletedAt) {
      if (next.deletedAt === undefined || ms(next.deletedAt) < ms(old.deletedAt)) {
        return `A deletion mark in "${name}" cannot be taken back. Edit the record to restore it.`;
      }
      if (groupsOf(spec).some(g => ms(next[g.time]) >= ms(next.deletedAt))) {
        return `A deletion in "${name}" must be later than every change.`;
      }
    }
    return null;
  };
  for (const name of Object.keys(manifest.collections)) {
    const current = new Map(after[name].map(r => [r.id, r]));
    const kept = new Map((saved?.[name] ?? []).map(r => [r.id, r]));
    for (const old of before[name]) {
      if (!current.has(old.id)) {
        // A record that was never saved may be taken out again.
        if (saved && !kept.has(old.id)) continue;
        return `An edit cannot take a record out of "${name}". Mark it deleted.`;
      }
      const next = current.get(old.id);
      // An untouched record passes every rule.
      if (sameJson(old, next)) continue;
      const problem = check(name, old, next, kept.get(old.id));
      if (problem) return problem;
    }
  }
  for (const name of Object.keys(manifest.singletons ?? {})) {
    const problem = before[name] !== undefined && !sameJson(before[name], after[name])
      && check(name, before[name], after[name], saved?.[name]);
    if (problem) return problem;
  }
  return null;
}

function invalidatedBy(before, after, manifest) {
  const warnings = [];
  for (const [name, spec] of Object.entries(manifest.collections)) {
    const old = new Map(before[name].map(r => [r.id, r]));
    for (const record of after[name]) {
      // An unchanged record cannot have a newly invalid mark.
      const was = old.get(record.id);
      if (was && sameJson(was, record)) continue;
      for (const found of marksInvalidated(record, [old.get(record.id) ?? {}], spec, { newlySet: true })) {
        warnings.push({ type: 'markInvalidated', collection: name, id: record.id, ...found });
      }
    }
  }
  return warnings;
}

export function openStore({ manifest, backend = indexedDBBackend({ app: manifest.app }), now = () => new Date() }) {
  checkManifest(manifest);
  // What each review would write, out of the caller's reach.
  const reviews = new WeakMap();
  const replacements = new WeakMap();
  // The last stored text that passed every check, and its reading: {raw, data}. It is used only while the stored
  // text is that very text, so a write from anywhere else is read and checked anew. `data` never leaves the store:
  // callers get their own reading of `raw`.
  let kept;
  const isKept = raw => kept !== undefined && kept.raw === raw;
  const keptState = data => ({ state: 'ready', data, upgradedFrom: null, warnings: [] });
  // Old or short data is not kept: writing over it must still save the original. Nor is text marked as a copy,
  // because kept text is handed out as it reads, marker and all.
  const keepable = stored => stored.state === 'ready' && stored.upgradedFrom === null && !stored.warnings.length
    && !stored.marked;

  // `raw` is undefined when nothing is stored. Anything else that cannot be read is read-only, never empty.
  function readStored(raw) {
    if (raw === undefined) return { state: 'empty' };
    const parsed = typeof raw === 'string' ? parse(raw, manifest)
      : refused('malformed', 'The stored data cannot be read.');
    if (!parsed.ok) return { state: 'readonly', code: parsed.code, message: parsed.message, raw };
    return {
      state: 'ready', data: parsed.data, upgradedFrom: parsed.upgradedFrom, warnings: parsed.warnings,
      ...(parsed.copy && { marked: true }),
    };
  }
  // Which data a stored value is, or undefined if it does not say.
  function fileIdOf(raw) {
    if (isKept(raw)) return kept.data.fileId;
    try {
      return JSON.parse(raw)?.fileId;
    } catch {
      return undefined;
    }
  }
  // The refusals of a device value, as what a transaction returns, or null.
  const otherData = (raw, fileId) => (fileId !== undefined && raw !== undefined && fileIdOf(raw) !== fileId
    ? { result: refused('different-file', 'The data on this device is not what that value belongs to.') } : null);
  // Nothing is put where there is no data, so that a removal is not followed by leftovers from another tab.
  const putDevice = (raw, key, value, fileId) => otherData(raw, fileId) ?? (value !== undefined && raw === undefined
    ? { result: refused('empty', 'There is no data on this device.') } : null);
  const readOnly = stored => refused('read-only', stored.message, { reason: stored.code, raw: stored.raw });

  // The file text for `data`, checked by reading it back.
  function textFor(data) {
    let text;
    try {
      text = serialize(data);
    } catch (error) {
      return refused('malformed', error.message);
    }
    const back = parse(text, manifest);
    if (!back.ok) return back;
    if (back.warnings.length) return refused('missing-collection', `"${back.warnings[0].collection}" is left out.`);
    return ok({ text, data: back.data });
  }

  // What an edit of `before` gives, held to the rules of an edit and of the file.
  function checkEdit(before, next, saved) {
    if (typeof next?.then === 'function') return refused('bad-edit', 'An edit cannot be asynchronous.');
    // Seen here: the check below would upgrade the text, and so hide it.
    if (next?.schemaVersion < before.schemaVersion) return refused('bad-edit', 'An edit cannot lower schemaVersion.');
    const checked = textFor(next);
    if (!checked.ok) return checked;
    const problem = editProblem(before, checked.data, manifest, saved);
    return problem ? refused('bad-edit', problem) : checked;
  }

  // Whether `saved` can be what `data` was saved as.
  function savedFits(saved, data) {
    if (!isPlain(saved) || ['app', 'fileId', 'schemaVersion'].some(key => saved[key] !== data[key])) return false;
    // A list left out would read as never saved, and let its records be removed.
    if (Object.keys(manifest.collections).some(name => saved[name] === undefined)) return false;
    try {
      checkShape(saved, manifest);
      return true;
    } catch {
      return false;
    }
  }

  // The stored values for `device` ({key: value}) and `lastSaved` ([{destination, text}]) beside data of `fileId`.
  function besides(device, lastSaved, fileId) {
    const values = {};
    for (const [key, value] of Object.entries(device)) {
      if (!isDeviceKey(key)) return refused('bad-key', 'A device key is a non-empty string.');
      values[DEVICE + key] = value;
    }
    for (const { destination, text } of lastSaved) {
      const parsed = parseSaved(text);
      if (!parsed.ok) return parsed;
      if (parsed.data.fileId !== fileId) {
        return refused('different-file', 'The data that takes its place is not what that text belongs to.');
      }
      values[savedKey(destination, fileId)] = { text, at: new Date(now()).toISOString() };
    }
    return ok({ values });
  }

  // Data from an older version is kept as it was when first written over.
  const writes = (raw, text, stored) => ({
    [DATA]: text,
    ...(stored.upgradedFrom && { [PRE_UPGRADE]: { text: raw, version: stored.upgradedFrom, at: new Date(now()).toISOString() } }),
    // Text that was short of something is kept as it was too.
    ...(stored.warnings?.length && { [BEFORE_REPAIR]: raw }),
  });

  // The one-level undo: what was there, what was written, by what, the caller's name for it, and `was`: the earlier
  // device values and baselines to put back with it.
  const undoRecord = (before, after, kind, label, was) => ({
    before, after, kind, id: crypto.randomUUID(), at: new Date(now()).toISOString(), ...(label !== undefined && { label }), ...(was && { was }),
  });
  // The values that `writes` is about to replace, `undefined` where there is none.
  const earlier = (read, values) => Object.fromEntries(Object.keys(values).map(key => [key, read[key]]));
  // Why there is nothing that can be undone, or null.
  const undoRefusal = (undo, data, saved) => {
    if (!undo && saved) return refused('saved', 'Saved; this change can no longer be undone.');
    if (!undo) return refused('nothing-to-undo', 'There is nothing to undo.');
    if (typeof undo.after !== 'string' || (undo.kind === 'change' && typeof undo.before !== 'string')
      || data !== undo.after) return refused('changed', 'The data has changed since, so it was not undone.');
    return null;
  };

  // A text that can be remembered as what a destination holds, or why not.
  function parseSaved(text) {
    const parsed = parse(text, manifest);
    if (parsed.ok && parsed.copy) return refused('is-copy', 'This is a copy, so it is not a place to save to.');
    return parsed;
  }

  const copyWarnings = (warnings, copy) => (warnings ?? []).map(one => ({ ...one, copy }));

  // Records that the selected ones point at, which the backup has and the data in hand does not show by itself.
  function referencedBy(selections, current, backup) {
    const backupLive = liveIds(backup, manifest);
    const picked = new Set(selections.map(({ collection, id = null }) => JSON.stringify([collection, id])));
    const seen = new Set(picked);
    const queue = [...selections];
    const found = [];
    while (queue.length) {
      const { collection, id } = queue.shift();
      const record = backup[collection]?.find?.(r => r.id === id);
      if (!record) continue;
      for (const { from, to, ids } of manifest.references ?? []) {
        if (from !== collection) continue;
        for (const target of ids(record) ?? []) {
          const key = JSON.stringify([to, target]);
          if (seen.has(key) || !backupLive.get(to).has(target)) continue;
          seen.add(key);
          queue.push({ collection: to, id: target });
          const mine = current[to].find(r => r.id === target);
          if (!mine || !selfLive(mine, specOf(manifest, to))) found.push({ collection: to, id: target });
        }
      }
    }
    return found.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  }

  function makeReview({ mark, stored, pair, choices, result, report, kind, extra }) {
    const errors = validate(result, manifest);
    // Whether there is anything to write, and whether there is anything to tell.
    const unchanged = stored.state === 'ready' && comparable(stored.data, manifest) === comparable(result, manifest);
    const nothingToChange = unchanged && !unresolved(report).length && !report.skipped.length && !report.warnings.length;
    const review = ok({
      kind, errors, nothingToChange, result: structuredClone(result), report: structuredClone(report),
      // What the merge was made from, so that the app's checks need not read the data again.
      base: structuredClone(pair[0]), incoming: structuredClone(pair[1]),
      ...structuredClone(extra),
    });
    reviews.set(review, {
      mark, stored, pair, choices, kind, extra, unchanged,
      data: result,
      open: unresolved(report).length,
      errors: errors.length,
    });
    return review;
  }

  // The data in hand and a second file of the same data, or a refusal.
  function readPair(raw, text, options) {
    const stored = readStored(raw);
    if (stored.state === 'readonly') return readOnly(stored);
    const parsed = parse(text, manifest, options);
    if (!parsed.ok) return parsed;
    const incoming = parsed.data;
    const base = stored.data ?? createEnvelope(manifest, { fileId: incoming.fileId });
    const identity = checkIdentity(base, incoming, manifest);
    if (identity === 'wrong-app' || identity === 'different-file') {
      return refused(identity, 'This is different data, so it was not merged.', {
        current: { app: base.app, fileId: base.fileId }, other: { app: incoming.app, fileId: incoming.fileId },
      });
    }
    const warnings = [...copyWarnings(stored.warnings, 'stored'), ...copyWarnings(parsed.warnings, 'incoming')];
    return ok({ stored, base, incoming, warnings, copy: parsed.copy, kind: stored.state === 'empty' || identity === 'adopt' ? 'adopt' : 'merge' });
  }

  return {
    async getBackup() {
      const backup = await backend.get(PRE_UPGRADE);
      // Earlier kits kept only the original text.
      if (typeof backup === 'string') {
        let version = null;
        try {
          version = JSON.parse(backup)?.schemaVersion ?? null;
        } catch {
          // The original can still be downloaded.
        }
        return { text: backup, version, at: null };
      }
      return backup ?? null;
    },

    async clearBackup() {
      return backend.transact([], () => ({ writes: { [PRE_UPGRADE]: undefined }, result: ok() }));
    },

    async load() {
      const raw = await backend.get(DATA);
      if (isKept(raw)) return keptState(JSON.parse(raw));
      const stored = readStored(raw);
      if (!keepable(stored)) {
        const { marked, ...state } = stored;
        return state;
      }
      kept = { raw, data: stored.data };
      return { ...stored, data: JSON.parse(raw) };
    },

    // For Save and for the backup that replace needs: the stored text as it is.
    async exportText() {
      const text = await backend.get(DATA);
      return text === undefined ? refused('empty', 'There is no data on this device.') : ok({ text });
    },

    // Only where nothing is stored.
    async create(data) {
      const checked = textFor(data);
      if (!checked.ok) return checked;
      return backend.transact([DATA], read => (read[DATA] !== undefined
        ? { result: refused('not-empty', 'There is already data on this device.') }
        : { writes: { [DATA]: checked.text }, result: ok() }));
    },

    // `edit` is synchronous, gets a copy of the data as stored now, and returns the new data or null. With `saved`,
    // the parsed data last saved, the edit may also take changes back to what it holds.
    async change(edit, { saved, undo } = {}) {
      let keep;
      const result = await backend.transact([DATA], read => {
        const raw = read[DATA];
        const stored = isKept(raw) ? keptState(kept.data) : readStored(raw);
        if (stored.state === 'empty') return { result: refused('empty', 'There is no data to change.') };
        if (stored.state === 'readonly') return { result: readOnly(stored) };
        if (saved !== undefined && !savedFits(saved, stored.data)) {
          return { result: refused('bad-saved', 'That is not a saved copy of this data.') };
        }
        const clean = keepable(stored);
        if (clean) keep = { raw, data: stored.data };
        const next = edit(clean ? JSON.parse(raw) : structuredClone(stored.data));
        if (next === null) return { result: ok({ written: false }) };
        const checked = checkEdit(stored.data, next, saved);
        if (!checked.ok) return { result: checked };
        // Said, so that an edit which did nothing is not taken for one that was kept.
        if (sameContents(stored.data, checked.data, manifest)) return { result: ok({ written: false }) };
        const warnings = invalidatedBy(stored.data, checked.data, manifest);
        keep = { raw: checked.text, data: checked.data };
        const values = writes(raw, checked.text, stored);
        if (undo) {
          values[UNDO] = undoRecord(raw, checked.text, 'change', undo.label);
          values[SAVED] = undefined;
        }
        return { writes: values, result: ok({ written: true, warnings }) };
      });
      // Only once the write has finished.
      if (keep) kept = keep;
      return result;
    },

    // Writes nothing. Open, Import and sync all start here.
    async previewMerge(text, options = {}) {
      const mark = await backend.get(DATA);
      const pair = readPair(mark, text, options);
      if (!pair.ok) return pair;
      const { stored, base, incoming, kind, warnings, copy } = pair;
      const { result, report } = merge(base, incoming, manifest, { now: now() });
      report.warnings.push(...warnings);
      return makeReview({
        mark, stored, pair: [base, incoming], choices: {}, result, report, kind, extra: { warnings, copy },
      });
    },

    // A new review with these choices added. Their new times are fixed now.
    chooseConflicts(review, choices) {
      const held = reviews.get(review);
      if (!held) return refused('unknown-review', 'Look at the changes again.');
      const all = { ...held.choices, ...choices };
      let merged;
      try {
        merged = merge(...held.pair, manifest, { now: now(), choices: all });
      } catch (error) {
        if (error instanceof DataError) return refused(error.code, error.message);
        throw error;
      }
      merged.report.warnings.push(...held.extra.warnings);
      return makeReview({ ...held, choices: all, ...merged });
    },

    // Writes exactly what was reviewed, if the data is still what the review was made from. In the same step: what
    // `edit` adds to the merged data (as in `change`; null adds nothing), `device` values, `lastSaved` texts, and
    // `label` kept with the undo. `device` and `lastSaved` are written even when the data stays as it was.
    async applyMerge(review, { edit, device = {}, lastSaved = [], label } = {}) {
      const held = reviews.get(review);
      if (!held) return refused('unknown-review', 'Look at the changes again.');
      if (held.open) return refused('unresolved-conflicts', 'Choose for every conflict first.');
      if (held.errors) return refused('invalid-result', 'The merged data would not be valid.');
      const checked = textFor(held.data);
      if (!checked.ok) return refused('invalid-result', checked.message);
      const extra = besides(device, lastSaved, checked.data.fileId);
      if (!extra.ok) return extra;
      const { values } = extra;
      return backend.transact([DATA, UNDO, ...Object.keys(values)], read => {
        const raw = read[DATA];
        if (raw !== held.mark) return { result: refused('changed', 'The data changed since this review. Look again.') };
        let { text } = checked;
        let { unchanged } = held;
        const next = edit ? edit(structuredClone(checked.data)) : null;
        if (next !== null) {
          const edited = checkEdit(checked.data, next);
          if (!edited.ok) return { result: edited };
          text = edited.text;
          unchanged = held.stored.state === 'ready'
            && comparable(held.stored.data, manifest) === comparable(edited.data, manifest);
        }
        if (unchanged) {
          if (lastSaved.length && read[UNDO]?.kind === 'change') {
            values[UNDO] = undefined;
            values[SAVED] = true;
          }
          return { writes: values, result: ok({ written: false }) };
        }
        const was = held.kind === 'adopt' ? earlier(read, values) : undefined;
        return {
          writes: { ...writes(raw, text, held.stored), ...values, [SAVED]: undefined, [UNDO]: undoRecord(raw, text, held.kind, label, was) },
          result: ok({ written: true }),
        };
      });
    },

    // Puts back what the last recorded operation wrote over, unless the data has changed since. Where there was no data
    // before, everything the store holds goes.
    async undo(expected) {
      const result = await backend.transact([DATA, UNDO, SAVED], read => {
        const undo = read[UNDO];
        const refusal = undoRefusal(undo, read[DATA], read[SAVED]);
        if (refusal) return { result: refusal };
        if (expected !== undefined && expected !== (undo.id ?? undo.at)) {
          return { result: refused('moved', 'The data changed since you were asked, so nothing was undone.') };
        }
        if (undo.before === undefined) return { clear: true, result: ok() };
        return { writes: { [DATA]: undo.before, ...undo.was, [UNDO]: undefined }, result: ok() };
      });
      // The data let go of is not held on to in memory either.
      if (result.ok) kept = undefined;
      return result;
    },

    // Whether `undo` would work now, and what it would reverse. Writes nothing.
    async undoInfo() {
      return backend.transact([DATA, UNDO, SAVED], read => {
        const undo = read[UNDO];
        const covers = undo && {
          kind: undo.kind ?? null, at: undo.at ?? null, id: undo.id ?? null, ...(undo.label !== undefined && { label: undo.label }),
        };
        return { result: { ...(undoRefusal(undo, read[DATA], read[SAVED]) ?? ok()), ...covers } };
      });
    },

    // What a replace would lose or change. Writes nothing. Any data file of this app, whatever its identity.
    async previewReplace(text, options = {}) {
      const mark = await backend.get(DATA);
      const parsed = parse(text, manifest, options);
      if (!parsed.ok) return parsed;
      const stored = readStored(mark);
      const incoming = parsed.data;
      const current = stored.data;
      const lost = { currentOnly: [], differing: [], incomingOnly: [], unknown: [] };
      const look = (collection, id, mine, theirs) => {
        if (mine === undefined) lost.incomingOnly.push({ collection, id, incoming: theirs });
        else if (theirs === undefined) lost.currentOnly.push({ collection, id, current: mine });
        else if (canonical(mine) !== canonical(theirs)) lost.differing.push({ collection, id, current: mine, incoming: theirs });
      };
      if (current) {
        for (const name of Object.keys(manifest.collections)) {
          const mine = new Map(current[name].map(r => [r.id, r]));
          const theirs = new Map(incoming[name].map(r => [r.id, r]));
          for (const id of new Set([...mine.keys(), ...theirs.keys()])) look(name, id, mine.get(id), theirs.get(id));
        }
        for (const name of Object.keys(manifest.singletons ?? {})) {
          if (current[name] !== undefined || incoming[name] !== undefined) look(name, null, current[name], incoming[name]);
        }
        const known = knownKeys(manifest);
        const own = (data, key) => (Object.hasOwn(data, key) ? data[key] : undefined);
        for (const key of new Set([...Object.keys(current), ...Object.keys(incoming)])) {
          const [mine, theirs] = [own(current, key), own(incoming, key)];
          if (known.has(key)) continue;
          if (mine === undefined || theirs === undefined || canonical(mine) !== canonical(theirs)) {
            lost.unknown.push({ key, current: mine, incoming: theirs });
          }
        }
      }
      const review = ok({
        kind: 'replace',
        unreadable: stored.state === 'readonly',
        current: current ? { fileId: current.fileId } : null,
        base: current ? structuredClone(current) : null,
        incoming: structuredClone(incoming),
        copy: parsed.copy,
        warnings: [...copyWarnings(stored.warnings, 'stored'), ...copyWarnings(parsed.warnings, 'incoming')],
        ...structuredClone(lost),
      });
      replacements.set(review, { mark, stored, next: serialize(incoming), fileId: incoming.fileId });
      return review;
    },

    // Replace is never a merge. `backup` must be the stored text, which the user has been given as a file.
    // In the same step: `edit` of the incoming data, `device` values and `lastSaved` texts as in `applyMerge`
    // (`lastSaved` is checked against the incoming data), and `label` kept with the undo. With `discard: true`,
    // everything the store holds is cleared first and no undo copy is kept.
    async replace(review, { backup, edit, device = {}, lastSaved = [], label, discard = false } = {}) {
      const held = replacements.get(review);
      if (!held) return refused('unknown-review', 'Look at what would be replaced again.');
      const extra = besides(device, lastSaved, held.fileId);
      if (!extra.ok) return extra;
      const { values } = extra;
      const clear = discard === true;
      const result = await backend.transact([DATA, ...Object.keys(values)], read => {
        const raw = read[DATA];
        if (raw !== held.mark) return { result: refused('changed', 'The data changed since this review. Look again.') };
        if (raw !== undefined && backup !== raw) {
          return { result: refused('backup-required', 'Download a backup of the data as it is now first.') };
        }
        let text = held.next;
        if (edit) {
          const incoming = JSON.parse(held.next);
          const next = edit(structuredClone(incoming));
          if (next !== null) {
            const edited = checkEdit(incoming, next);
            if (!edited.ok) return { result: edited };
            text = edited.text;
          }
        }
        if (clear) return { clear, writes: { [DATA]: text, ...values }, result: ok() };
        const undo = undoRecord(raw, text, 'replace', label, earlier(read, values));
        return { writes: { ...writes(raw, text, held.stored), ...values, [SAVED]: undefined, [UNDO]: undo }, result: ok() };
      });
      // The data let go of is not held on to in memory either.
      if (clear && result.ok) kept = undefined;
      return result;
    },

    // The records that a backup holds differently: [{collection, id, current, backup, currentLive, backupLive}].
    async compareBackup(text) {
      const pair = readPair(await backend.get(DATA), text);
      if (!pair.ok) return pair;
      const { base, incoming } = pair;
      const [mine, theirs] = [liveIds(base, manifest), liveIds(incoming, manifest)];
      const differences = [];
      for (const name of Object.keys(manifest.collections)) {
        const current = new Map(base[name].map(r => [r.id, r]));
        for (const record of incoming[name]) {
          const old = current.get(record.id);
          const currentLive = mine.get(name).has(record.id);
          const backupLive = theirs.get(name).has(record.id);
          if (!old || currentLive !== backupLive || canonical(old) !== canonical(record)) {
            differences.push({ collection: name, id: record.id, current: old, backup: record, currentLive, backupLive });
          }
        }
      }
      for (const name of Object.keys(manifest.singletons ?? {})) {
        const [current, saved] = [base[name], incoming[name]];
        if (saved !== undefined && (current === undefined || canonical(current) !== canonical(saved))) {
          differences.push({ collection: name, id: null, current, backup: saved, currentLive: current !== undefined, backupLive: true });
        }
      }
      return ok({ differences: structuredClone(differences) });
    },

    // A review that brings back the selected [{collection, id}] with new change times. Commit with applyMerge.
    async previewRestore(text, selections) {
      const mark = await backend.get(DATA);
      const pair = readPair(mark, text);
      if (!pair.ok) return pair;
      const { stored, base, incoming } = pair;
      // Restoring into blank data would file the records under the wrong identity.
      if (pair.kind === 'adopt') return refused('empty', 'There is no data to restore into. Open the file instead.');
      const time = now();
      const next = structuredClone(base);
      const backupLive = liveIds(incoming, manifest);
      const removedFields = [];
      const picked = selections.map(({ collection, id = null }) => JSON.stringify([collection, id]));
      if (new Set(picked).size !== picked.length) return refused('duplicate-selection', 'A record is selected twice.');
      for (const { collection, id = null } of selections) {
        const single = Object.hasOwn(manifest.singletons ?? {}, collection);
        if (!single && !Object.hasOwn(manifest.collections, collection)) return refused('not-in-backup', `There is no "${collection}".`);
        const saved = single ? incoming[collection] : incoming[collection].find(r => r.id === id);
        if (!saved) return refused('not-in-backup', 'The backup does not have that record.');
        if (!single && !backupLive.get(collection).has(id)) return refused('deleted-in-backup', 'That record is deleted in the backup.');
        const current = single ? base[collection] : base[collection].find(r => r.id === id);
        const record = structuredClone(saved);
        // A union group cannot lose an item: what is in hand stays, and the backup's other items join it.
        for (const group of current ? groupsOf(specOf(manifest, collection)).filter(g => g.union) : []) {
          const [field] = group.fields;
          const have = new Set((current[field] ?? []).map(canonical));
          const more = (saved[field] ?? []).filter(item => !have.has(canonical(item)));
          if (more.length) record[field] = unionOrder([...(current[field] ?? []), ...more]);
          else if (current[field] === undefined) delete record[field];
          else record[field] = structuredClone(current[field]);
        }
        // By its own times: a record shown only because it is referenced is still deleted.
        const gone = current !== undefined && !single && !selfLive(current, specOf(manifest, collection));
        let bumped = false;
        const bump = group => {
          record[group.time] = nextTime(time, current?.[group.time], saved[group.time], current?.deletedAt, saved.deletedAt);
          // Only a reviving group brings a deleted record back.
          bumped ||= group.revives;
        };
        const groups = groupsOf(specOf(manifest, collection));
        for (const group of groups) {
          const differs = !current || canonical(groupValues(current, group)) !== canonical(groupValues(record, group));
          const used = group.name === 'default' || saved[group.time] !== undefined || current?.[group.time] !== undefined;
          if (differs && used) bump(group);
          else if (current?.[group.time] !== undefined) record[group.time] = current[group.time];
        }
        // Only the deletion is being reversed.
        if (gone && !bumped) bump(groups[0]);
        const spec = specOf(manifest, collection);
        // Another kind of record: take the backup whole, and say that the current version is passed over.
        if (current && (spec.immutable ?? []).some(f => canonical(current[f] ?? null) !== canonical(saved[f] ?? null))) {
          for (const group of groups) {
            if (current[group.time] !== undefined || saved[group.time] !== undefined) bump(group);
          }
          const passed = fingerprint(groups.map(g => [current[g.time] ?? null, groupValues(current, g)]));
          record.notTaken = [...new Set([...(current.notTaken ?? []), ...(saved.notTaken ?? []), passed])].sort();
        }
        // A restore never deletes: a record in hand keeps its own mark, or none.
        if (current?.deletedAt !== undefined) record.deletedAt = current.deletedAt;
        else if (current) delete record.deletedAt;
        // The merge keeps the passed-over list, so it is not a field that goes.
        const fields = Object.keys(current ?? {}).filter(k => k !== 'notTaken' && !Object.hasOwn(record, k));
        if (fields.length) removedFields.push({ type: 'fieldsRemoved', collection, id, fields });
        if (single) next[collection] = record;
        else if (current) next[collection] = next[collection].map(r => (r.id === id ? record : r));
        else next[collection].push(record);
      }
      const { result, report } = merge(base, next, manifest, { now: time });
      const { warnings } = pair;
      report.warnings.push(...removedFields, ...warnings);
      const bringAlong = referencedBy(selections, result, incoming);
      return makeReview({
        mark, stored, pair: [base, next], choices: {}, result, report, kind: 'restore',
        extra: { warnings: [...removedFields, ...warnings], bringAlong, copy: pair.copy },
      });
    },

    // What was last written to one destination for one data file. Give exactly the text written there.
    async setLastSaved(destination, text) {
      const parsed = parseSaved(text);
      if (!parsed.ok) return parsed;
      const key = savedKey(destination, parsed.data.fileId);
      // Only beside the data it is a text of: a late save must not put file text back after a removal.
      return backend.transact([DATA, key, UNDO], read => {
        const raw = read[DATA];
        if (raw === undefined) return { result: refused('empty', 'There is no data on this device.') };
        if (fileIdOf(raw) !== parsed.data.fileId) {
          return { result: refused('different-file', 'The data on this device is not what that text belongs to.') };
        }
        const values = { [key]: { text, at: new Date(now()).toISOString() } };
        if (read[UNDO]?.kind === 'change') {
          values[UNDO] = undefined;
          values[SAVED] = true;
        }
        return { writes: values, result: ok() };
      });
    },
    async getLastSaved(destination, fileId) {
      return await backend.get(savedKey(destination, fileId)) ?? null;
    },

    // For this device only: never part of the data file. A value may be anything IndexedDB can hold, a file
    // handle included; `undefined` deletes it.
    async getDevice(key) {
      if (!isDeviceKey(key)) throw new TypeError('A device key is a non-empty string.');
      return await backend.get(DEVICE + key) ?? null;
    },
    // With `fileId`, refused when other data is stored.
    async setDevice(key, value, { fileId } = {}) {
      if (!isDeviceKey(key)) return refused('bad-key', 'A device key is a non-empty string.');
      return backend.transact([DATA, DEVICE + key], read => putDevice(read[DATA], key, value, fileId)
        ?? { writes: { [DEVICE + key]: value }, result: ok() });
    },
    // Reads and writes one device value in one step: `fn` is synchronous, gets the value or null, and returns the
    // new one; `undefined` deletes.
    async updateDevice(key, fn, { fileId } = {}) {
      if (!isDeviceKey(key)) return refused('bad-key', 'A device key is a non-empty string.');
      return backend.transact([DATA, DEVICE + key], read => {
        const other = otherData(read[DATA], fileId);
        if (other) return other;
        const value = fn(read[DEVICE + key] ?? null);
        if (typeof value?.then === 'function') return { result: refused('bad-edit', 'An update cannot be asynchronous.') };
        return putDevice(read[DATA], key, value, fileId) ?? { writes: { [DEVICE + key]: value }, result: ok() };
      });
    },

    // Removes everything this store holds: data, undo, baselines and device values. `backup` must be the stored
    // text, checked in the same step as the removal. A stored value that is not text cannot be copied out as a
    // file and nothing can replace it, so it may be removed without one. The empty database itself stays:
    // deleting it can be held up by another tab and then land on newer work.
    async deleteDatabase({ backup } = {}) {
      const result = await backend.transact([DATA], read => {
        const raw = read[DATA];
        if (typeof raw === 'string' && backup !== raw) {
          return { result: refused('backup-required', 'Download a copy of the data as it is now first.') };
        }
        return { clear: true, result: ok() };
      });
      if (result.ok) kept = undefined;
      return result;
    },

    // For this device only: never part of the data file.
    async getCalculatorState() {
      return await backend.get(CALCULATOR) ?? null;
    },
    async setCalculatorState(state) {
      return backend.transact([CALCULATOR], () => ({ writes: { [CALCULATOR]: state }, result: ok() }));
    },
  };
}

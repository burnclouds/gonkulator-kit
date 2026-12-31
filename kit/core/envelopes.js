// The data file: reading, writing, identity, version and validation.

import {
  COPY_MARKER, DataError, RESERVED_TOP, checkManifest, checkShape, checkStorable, isBlank, isPlain,
} from './records.js';

const refused = (code, message, more) => ({ ok: false, code, message, ...more });

// A new, empty data file.
export function createEnvelope(manifest, { fileId = crypto.randomUUID(), kitVersion } = {}) {
  return {
    app: manifest.app,
    fileId,
    schemaVersion: manifest.schemaVersion,
    ...(kitVersion !== undefined && { kitVersion }),
    ...Object.fromEntries(Object.keys(manifest.collections).map(name => [name, []])),
  };
}

// 'same', 'adopt' (a blank `base` takes the other's identity), 'wrong-app' or 'different-file'.
export function checkIdentity(base, incoming, manifest) {
  if (base.app !== manifest.app || incoming.app !== manifest.app) return 'wrong-app';
  if (base.fileId === incoming.fileId) return 'same';
  return isBlank(base, manifest) ? 'adopt' : 'different-file';
}

// Errors from the app's own rules, as [{collection, id, message}].
export function validate(data, manifest) {
  return errorsIn(data, manifest, structuredClone);
}

// A validator gets `copy(record)`, so that it cannot change the data.
function errorsIn(data, manifest, copy) {
  const errors = [];
  const check = (collection, spec, record) => {
    const id = record.id ?? null;
    for (const message of spec.validate?.(copy(record)) ?? []) errors.push({ collection, id, message });
  };
  for (const [name, spec] of Object.entries(manifest.collections)) {
    for (const record of data[name] ?? []) check(name, spec, record);
  }
  for (const [name, spec] of Object.entries(manifest.singletons ?? {})) {
    if (data[name] !== undefined) check(name, spec, data[name]);
  }
  return errors;
}

// {ok: true, data, copy, upgradedFrom, warnings} or {ok: false, code, message}. Nothing is ever partly accepted.
// `copy` is the copy marker, or null; `data` never holds it.
// `assumeIdentity` ({app, fileId}) is for a file from before identities, once the user says it is the same data.
export function parse(text, manifest, { assumeIdentity } = {}) {
  checkManifest(manifest);
  let data;
  try {
    data = JSON.parse(text);
    if (!isPlain(data)) return refused('malformed', 'This is not a data file.');
    checkStorable(data);
  } catch {
    return refused('malformed', 'This file cannot be read.');
  }
  // Any value there means a copy: the safe reading of a marker this version does not know.
  const copy = Object.hasOwn(data, COPY_MARKER) ? (isPlain(data[COPY_MARKER]) ? data[COPY_MARKER] : {}) : null;
  delete data[COPY_MARKER];
  if (data.app !== undefined && data.app !== manifest.app) {
    return refused('wrong-app', `This file belongs to "${data.app}", not "${manifest.app}".`, { app: data.app });
  }
  if (data.app === undefined || data.fileId === undefined) {
    if (!assumeIdentity) return refused('no-identity', 'This file does not say which data it is.');
    data.app ??= assumeIdentity.app;
    data.fileId ??= assumeIdentity.fileId;
  }
  if (typeof data.fileId !== 'string' || !data.fileId || data.app !== manifest.app) {
    return refused('malformed', 'This file has no usable identity.');
  }
  const version = data.schemaVersion;
  if (!Number.isInteger(version) || version < 1) return refused('malformed', 'This file has no usable version.');
  if (version > manifest.schemaVersion) {
    return refused('newer-version', 'This file was written by a newer version of the app. Update the app.');
  }
  for (let from = version; from < manifest.schemaVersion; from += 1) {
    const step = manifest.upgrades?.[from];
    if (!step) return refused('missing-upgrade', `There is no upgrade from version ${from}.`);
    try {
      const next = step(structuredClone(data));
      if (!isPlain(next)) throw new Error('No data came back.');
      // Identity is not for an upgrade to change.
      data = { ...next, app: data.app, fileId: data.fileId, schemaVersion: from + 1 };
      delete data[COPY_MARKER];
    } catch (error) {
      return refused('upgrade-failed', `The upgrade from version ${from} failed: ${error.message}`);
    }
  }
  let errors;
  const warnings = [];
  const upgraded = version < manifest.schemaVersion;
  try {
    // Without an upgrade, this is what was checked above.
    if (upgraded) checkStorable(data);
    checkShape(data, manifest);
    for (const name of Object.keys(manifest.collections)) {
      if (data[name] !== undefined) continue;
      warnings.push({ type: 'missingCollection', collection: name });
      data[name] = [];
    }
    // Validators may get a second reading of the text to spoil, which is far cheaper than copying each record.
    // Upgraded data is not what the text says, so there each record is copied.
    errors = upgraded ? validate(data, manifest) : errorsIn(JSON.parse(text), manifest, record => record);
  } catch (error) {
    return refused(error instanceof DataError ? error.code : 'invalid-record', error.message);
  }
  if (errors.length) {
    return refused('invalid-record', `${errors[0].collection} ${errors[0].id ?? ''}: ${errors[0].message}`, { errors });
  }
  return { ok: true, data, copy, upgradedFrom: upgraded ? version : null, warnings };
}

// The identity stands first, where it is easy to find.
function textOf(data, copy) {
  checkStorable(data);
  const head = RESERVED_TOP.filter(key => key !== COPY_MARKER && data[key] !== undefined).map(key => [key, data[key]]);
  const rest = Object.entries(data).filter(([key]) => !RESERVED_TOP.includes(key));
  return JSON.stringify(Object.fromEntries([...head, ...(copy ? [[COPY_MARKER, copy]] : []), ...rest]), null, 2);
}

// The data file's text. It is never marked as a copy.
export const serialize = data => textOf(data);

// The text of a saved copy, marked so that the app does not take it for the file it saves to.
export const serializeCopy = (data, { at = new Date() } = {}) => textOf(data, { at: new Date(at).toISOString() });

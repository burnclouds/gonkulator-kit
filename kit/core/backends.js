// Where the store keeps its values. `transact` reads and writes in one step: `work` is synchronous, gets
// {key: value} and returns {writes, clear, result}. A value of undefined in `writes` deletes; `clear` first deletes
// everything held. If `work` throws, or the write fails, nothing is written or deleted.

import { isPlain } from './records.js';

// A stand-in file handle: an object with methods of its own or of its class. Built-in kinds are not one.
function isHandle(value) {
  if (value === null || typeof value !== 'object' || Object.prototype.toString.call(value) !== '[object Object]') return false;
  for (let at = value; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
    const methods = Object.entries(Object.getOwnPropertyDescriptors(at));
    if (methods.some(([name, held]) => name !== 'constructor' && typeof held.value === 'function')) return true;
  }
  return false;
}

// As structuredClone, but a fake handle is kept as itself: a clone would fail or lose its methods, where
// IndexedDB gives a real handle back whole.
function cloneWithHandles(value) {
  if (isHandle(value)) return value;
  if (Array.isArray(value)) return value.map(cloneWithHandles);
  if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneWithHandles(item)]));
  return structuredClone(value);
}

// Only device values, and the undo record that keeps earlier ones, may hold handles; everything else is held to what
// can really be stored.
const clone = (key, value) => (key.startsWith('device:') || key === 'undo' ? cloneWithHandles(value)
  : structuredClone(value));

export function memoryBackend(initial = {}) {
  const values = new Map(Object.entries(initial).map(([key, value]) => [key, clone(key, value)]));
  return {
    failWrites: false,
    async get(key) {
      return clone(key, values.get(key));
    },
    async transact(keys, work) {
      const read = Object.fromEntries(keys.map(key => [key, clone(key, values.get(key))]));
      const { writes = {}, clear, result } = work(read);
      const entries = Object.entries(writes).map(([key, value]) => [key, clone(key, value)]);
      if ((entries.length || clear) && this.failWrites) throw new Error('The write failed.');
      if (clear) values.clear();
      for (const [key, value] of entries) {
        if (value === undefined) values.delete(key);
        else values.set(key, value);
      }
      return result;
    },
    dump: () => Object.fromEntries([...values].map(([key, value]) => [key, clone(key, value)])),
  };
}

// The folder keeps apps on one origin apart.
export const databaseName = (app, folder) => `gonkulator:${app}:${folder}`;

const appFolder = () => (globalThis.location ? new URL('.', globalThis.location.href).pathname : '/');

// Kept thin: there is no Node test of this one. Check it in a browser.
export function indexedDBBackend({ app, folder = appFolder(), factory = globalThis.indexedDB }) {
  let opening;
  const open = () => {
    opening ??= new Promise((resolve, reject) => {
      const request = factory.open(databaseName(app, folder), 1);
      request.onupgradeneeded = () => request.result.createObjectStore('kv');
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => { opening = undefined; };
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      opening = undefined;
      throw error;
    });
    return opening;
  };

  // Settles only when the transaction has finished.
  async function run(mode, keys, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('kv', mode, { durability: 'strict' });
      let result;
      let failure;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure ?? transaction.error);
      const store = transaction.objectStore('kv');
      const read = {};
      const finish = () => {
        try {
          const done = work(read);
          result = done.result;
          if (done.clear) store.clear();
          for (const [name, value] of Object.entries(done.writes ?? {})) {
            if (value === undefined) store.delete(name);
            else store.put(value, name);
          }
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      let waiting = keys.length;
      // With nothing to read there is no request to wait for.
      if (!waiting) finish();
      for (const key of keys) {
        const request = store.get(key);
        request.onsuccess = () => {
          read[key] = request.result;
          waiting -= 1;
          if (!waiting) finish();
        };
      }
    });
  }

  return {
    get: key => run('readonly', [key], read => ({ result: read[key] })),
    transact: (keys, work) => run('readwrite', keys, work),
  };
}

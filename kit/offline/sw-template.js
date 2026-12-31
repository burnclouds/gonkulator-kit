// The offline copy of the app. It holds the files listed here and nothing else: none of the user's data is requested
// through it, and no other request is answered or stored.
// Written by the Gonkulator Kit's sw-stamp.mjs from sw-template.js. Do not edit: stamp again after any change.

const APP = __APP__;
const BUILD_FILE = __BUILD_FILE__;
const VERSION = __VERSION__;
const FILES = __FILES__;

// The web address may be shared with other apps, so every cache is named for the app and this folder.
const PREFIX = `${APP}:${self.registration.scope}:shell:`;
const CACHE = `${PREFIX}${VERSION}`;

const address = path => new URL(path, self.registration.scope).href;
const listed = new Set(FILES.map(address));

const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// Every file of the app, fetched afresh and checked against VERSION. `moved` on the error means the server now
// holds something else.
async function fetchFiles() {
  const responses = await Promise.all(FILES.map(path => fetch(new Request(address(path), { cache: 'reload' }))));
  const bad = responses.find(r => !r.ok);
  if (bad) throw Object.assign(new Error('A file of the app could not be fetched.'), { moved: bad.status === 404 });
  const bodies = await Promise.all(responses.map(async r => new Uint8Array(await r.clone().arrayBuffer())));
  const body = path => bodies[FILES.indexOf(path)];
  const encoder = new TextEncoder();
  // BUILD_FILE names VERSION, so it is not part of what VERSION is made from: it is compared whole instead.
  const parts = FILES.filter(path => path !== './' && path !== BUILD_FILE).sort()
    .flatMap(path => [encoder.encode(`${path}\0`), body(path)]);
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  parts.reduce((at, part) => {
    all.set(part, at);
    return at + part.length;
  }, 0);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  const hex = [...digest.slice(0, 6)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const stamp = encoder.encode(`export const BUILD = '${VERSION}';\n`);
  if (hex !== VERSION || !same(body('./'), body('index.html')) || !same(body(BUILD_FILE), stamp)) {
    throw Object.assign(new Error('The files do not match this version.'), { moved: true });
  }
  return responses;
}

// Nothing is stored unless the whole set checks out.
async function fill(cache) {
  const responses = await fetchFiles();
  await Promise.all(FILES.map((path, i) => cache.put(address(path), responses[i])));
}

let repairing = null;
let moved = false;

// Puts back a set the browser has lost part of. If the server has moved on, what is left is dropped, so that the
// page is loaded from one version and not two.
async function repair(cache) {
  const found = await Promise.all(FILES.map(path => cache.match(address(path))));
  if (moved || found.every(Boolean)) return;
  repairing ??= fill(cache)
    .catch(async error => {
      if (!error.moved) return;
      moved = true;
      await Promise.all(FILES.map(path => cache.delete(address(path))));
    })
    .finally(() => { repairing = null; });
  await repairing;
}

async function install() {
  await fill(await caches.open(CACHE));
}

async function activate() {
  const old = (await caches.keys()).filter(name => name.startsWith(PREFIX) && name !== CACHE);
  await Promise.all(old.map(name => caches.delete(name)));
}

// No skipWaiting here: a new version waits until the user asks for it.
self.addEventListener('install', event => event.waitUntil(install()));
self.addEventListener('activate', event => event.waitUntil(activate()));
self.addEventListener('message', event => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.hash = '';
  if (request.mode === 'navigate') url.search = '';
  if (!listed.has(url.href)) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    // Looked at whole when the app is opened, and again if a file turns out to be gone.
    if (request.mode === 'navigate' || !await cache.match(url.href)) await repair(cache);
    return await cache.match(url.href) ?? fetch(request);
  }));
});

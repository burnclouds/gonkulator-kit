# Offline copy and updates (kit 0.6.0)

From Finance Register. Requirement P2. Every app: works offline, a new version waits to be asked for, and tapping the version line checks for one.

| File | What it is |
|---|---|
| `kit/core/update.js` | `openUpdates`: registering, checking, applying. No DOM. |
| `kit/ui/updatebox.js` | `updateNotice`, `versionBox`, `versionLine`. |
| `kit/offline/sw-template.js` | The worker. |
| `kit/offline/sw-stamp.mjs` | `stampApp`, `checkApp`: write `sw.js` and the build file from the template. |

All land flat in the app's `kit/`. The worker itself is written to the app's root, since one under `kit/` could not control the app.

## Adopting it

1. Vendor the kit.
2. Add `tools/sw-version.mjs`. The `id` names the caches: never change it once released. `skip` lists files served but not cached.
   ```js
   import { stampApp } from '../app/kit/sw-stamp.mjs';
   console.log(stampApp({ app: new URL('../app/', import.meta.url), id: 'my-app', skip: [] }));
   ```
3. Keep the hand-set version in the app (`js/version.js`). The build ID is written to `js/build.js` (`build:` changes the path) as `export const BUILD = '…';`.
4. At start:
   ```js
   const updates = openUpdates({ serviceWorker: navigator.serviceWorker, reload: () => location.reload(), blocked });
   const notice = updateNotice(updates);
   const version = versionBox(updates, versionLine(APP_VERSION, BUILD));
   ```
   `blocked()` returns why a reload now would lose something (an open window, a half-typed entry that cannot be kept), or `''`.
5. Put `notice` above every screen and `version.node` at the bottom of the File menu and on the screens with no menu (first run, unreadable data, storage error). Call `version.reset()` when the menu closes or the screen changes.
6. Style `.update`, `.problem`, `.button.small`, `.version` (a button at least 44px high, shown as text), `.version-box`, `.version-status` (hide when `:empty`), `.version-apply`. A `display` rule on any of these must not override `hidden`.
7. In a Content Security Policy, the app's own scripts and requests (`'self'`) must be allowed.
8. Run `node tools/sw-version.mjs` after every change in the app, **a new copy of the kit included**.
9. Add an app test: `assert.deepEqual(checkApp({ app, id, skip }), [])`, with the same options as step 2.

## Things to keep

- The worker never calls `skipWaiting` on its own; only the message `skip-waiting` does.
- The worker is registered with `updateViaCache: 'none'`, so a long `Cache-Control` on the server does not hide a new version.
- Install stores all files or none, checked against the version, so a half-uploaded deploy is refused.
- "This is the latest version" is said only after the server has answered.
- A plain-`http` address other than localhost has no service worker; the version line says so.
- If an app has its own list of files that are served but not cached, add `kit/sw-template.js` and `kit/sw-stamp.mjs`.

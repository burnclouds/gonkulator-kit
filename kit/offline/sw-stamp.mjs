// Writes an app's offline worker (sw.js, from sw-template.js beside this file) and its build file, which the page
// shows. Run after any change in the app, a new copy of the kit included:
//   stampApp({ app: 'path/to/app', id: 'my-app', skip: ['local.json'] })
// Importing this does nothing by itself.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Served with the app but never asked for by the page. An app's `skip` adds to these.
const NOT_SHIPPED = ['sw.js', 'kit/KIT_HASH', 'kit/KIT_VERSION', 'kit/sw-template.js', 'kit/sw-stamp.mjs', 'kit/help-build.mjs'];

const walk = (app, dir = '') => readdirSync(join(app, dir)).flatMap(name => {
  const path = `${dir}${name}`;
  return statSync(join(app, path)).isDirectory() ? walk(app, `${path}/`) : [path];
});
const read = path => (existsSync(path) ? readFileSync(path, 'utf8') : null);

// What the two files should hold, without writing anything.
function plan({ app, id, build = 'js/build.js', skip = [] }) {
  const folder = app instanceof URL ? fileURLToPath(app) : app;
  if (typeof id !== 'string' || !id) throw new Error('An id is needed: it names the app’s caches.');
  const skipped = new Set([...NOT_SHIPPED, ...skip]);
  if (skipped.has(build)) throw new Error(`The build file ${build} cannot be skipped.`);
  // The build file is listed even before it is made. It holds the version, so it is left out of what that is made from.
  const shipped = [...new Set([...walk(folder).filter(path => !skipped.has(path)), build])].sort();

  const hash = createHash('sha256');
  for (const path of shipped.filter(one => one !== build)) hash.update(path).update('\0').update(readFileSync(join(folder, path)));
  const version = hash.digest('hex').slice(0, 12);

  const values = {
    __APP__: JSON.stringify(id),
    __BUILD_FILE__: JSON.stringify(build),
    __VERSION__: JSON.stringify(version),
    __FILES__: JSON.stringify(['./', ...shipped], null, 2),
  };
  let worker = readFileSync(new URL('sw-template.js', import.meta.url), 'utf8');
  for (const [mark, value] of Object.entries(values)) {
    if (!worker.includes(mark)) throw new Error(`sw-template.js has no ${mark}.`);
    worker = worker.replace(mark, () => value);
  }
  const files = [['sw.js', worker], [build, `export const BUILD = '${version}';\n`]];
  return { folder, version, shipped, files };
}

const listed = worker => [...(worker?.match(/const FILES = \[([\s\S]*?)\];/)?.[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)]
  .map(found => found[1]).filter(path => path !== './');

export function stampApp(options) {
  const { folder, version, shipped, files } = plan(options);
  const before = listed(read(join(folder, 'sw.js')));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return {
    version,
    added: shipped.filter(path => !before.includes(path)),
    removed: before.filter(path => !shipped.includes(path)),
  };
}

// The files that stamping would change: none when the app is up to date. For an app's own test.
export function checkApp(options) {
  const { folder, files } = plan(options);
  return files.filter(([path, text]) => read(join(folder, path)) !== text).map(([path]) => path);
}

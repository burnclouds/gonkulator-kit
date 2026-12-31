// Offline copy and new versions, looked for when the page is loaded and when asked. A new version waits until it is
// asked for, and the page is reloaded only when `blocked()` says nothing would be lost. No DOM here. The worker it
// registers is written by sw-stamp.mjs.

// `serviceWorker` is `navigator.serviceWorker`, if there is one. `script` is the worker's path. `blocked()` gives the reason not to reload now,
// or ''. `online()` is false when the browser knows it has no network.
export function openUpdates({ serviceWorker, script = 'sw.js', reload, blocked, online = () => globalThis.navigator?.onLine !== false }) {
  // '' | 'ready' (a new version waits) | 'applying' | 'elsewhere' (it is in use, and this page is the old one).
  let kind = '';
  let message = '';
  let waiting = null;
  // Whether the user pressed in this tab.
  let asked = false;
  // What the last check asked for has to say: '' | 'checking' | 'installing' | 'latest' | 'found' (`kind` tells the
  // rest) | 'install-failed' | 'offline' | 'failed' | 'unavailable'.
  let checked = '';
  // Only the last of several checks has its say.
  let round = 0;
  // The registration, once it is made, and the last new worker it told of.
  let registering = null;
  let newest = null;
  const listeners = [];
  const changed = () => {
    for (const run of listeners) run();
  };
  const set = (next, why = '') => {
    kind = next;
    message = why;
    changed();
  };

  function restart() {
    asked = false;
    const why = blocked();
    // Said first: the browser may still ask before it leaves, and the user may stay.
    set('elsewhere', why);
    if (!why) reload();
  }

  // The new version is in use: reload if it was asked for here, and otherwise only say so.
  function taken() {
    waiting = null;
    if (asked) restart();
    else if (kind !== 'elsewhere') set('elsewhere');
  }

  const inUse = one => one.state === 'activating' || one.state === 'activated';

  function hold(one) {
    waiting = one;
    one.addEventListener('statechange', () => {
      if (waiting !== one) return;
      if (one.state === 'activated') taken();
      else if (one.state === 'redundant') {
        waiting = null;
        asked = false;
        set('');
      }
    });
    set('ready');
  }

  // `update` is false for the first install, which needs no word.
  function watch(one, update) {
    one.addEventListener('statechange', () => {
      if (update && one.state === 'installed' && waiting !== one) hold(one);
    });
  }

  async function register() {
    const registration = await serviceWorker.register(script, { updateViaCache: 'none' });
    const found = () => {
      newest = registration.installing ?? newest;
      if (registration.installing) watch(registration.installing, Boolean(registration.active));
    };
    registration.addEventListener('updatefound', found);
    found();
    if (registration.waiting && registration.active) hold(registration.waiting);
    return registration;
  }

  function start() {
    // Told apart by what was active, not by `controller`, which is null after a forced reload.
    let controlled = Boolean(serviceWorker.controller);
    serviceWorker.addEventListener('controllerchange', () => {
      const was = controlled;
      controlled = true;
      // In the pressing tab the worker itself says when it has activated.
      if (was && !(asked && waiting)) taken();
    });
    registering = register();
    // Without it the app works as before, only not offline.
    registering.catch(() => {});
  }
  if (serviceWorker) start();

  // When `one` has installed, or failed to.
  const installed = one => new Promise(resolve => {
    const look = () => { if (one.state !== 'installing') resolve(); };
    one.addEventListener('statechange', look);
    look();
  });

  // Asks the server whether there is a newer version than the newest one here. 'latest' is said only when it has
  // answered and nothing newer was found.
  async function check() {
    round += 1;
    const mine = round;
    const say = next => {
      if (mine !== round) return;
      checked = next;
      changed();
    };
    if (!serviceWorker) return say('unavailable');
    // Already past looking: this page is the old one.
    if (kind === 'elsewhere' || kind === 'applying') return say('found');
    say('checking');
    try {
      let registration = await registering.catch(() => null);
      // It would not register, or its first install failed and left nothing.
      if (!registration || !(registration.active || registration.waiting || registration.installing)) {
        registering = register();
        registration = await registering;
      }
      const had = Boolean(registration.active);
      const before = newest;
      // The worker is registered never to take its script from the HTTP cache.
      await registration.update();
      const next = registration.installing ?? (newest !== before ? newest : null);
      if (next) {
        if (next.state === 'installing') say('installing');
        await installed(next);
        if (next.state === 'redundant') return say('install-failed');
        if (had) {
          if (waiting !== next && kind !== 'elsewhere') {
            hold(next);
            if (next.state === 'activated') taken();
          }
          return say('found');
        }
      } else if (registration.waiting && had) {
        if (waiting !== registration.waiting) hold(registration.waiting);
        return say('found');
      }
      return say(kind ? 'found' : 'latest');
    } catch (error) {
      if (error?.name === 'SecurityError') return say('unavailable');
      return say(online() ? 'failed' : 'offline');
    }
  }

  return {
    state: () => ({ kind, message }),
    onChange: run => { listeners.push(run); },
    check,
    checked: () => checked,
    // Drops an old answer, so that it is not read as a new one. A check still going stays.
    forget() {
      if (checked === 'checking' || checked === 'installing') return;
      checked = '';
      changed();
    },
    apply() {
      if (kind === 'elsewhere') {
        restart();
        return;
      }
      if (kind !== 'ready') return;
      const why = blocked();
      if (why) {
        set('ready', why);
        return;
      }
      asked = true;
      if (inUse(waiting)) {
        if (waiting.state === 'activated') taken();
        else set('applying');
        return;
      }
      set('applying');
      waiting.postMessage('skip-waiting');
    },
  };
}

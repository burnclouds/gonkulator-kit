// A made-up `navigator.serviceWorker`, and nothing else.
export const tick = () => new Promise(resolve => setTimeout(resolve, 5));

function target() {
  const listeners = {};
  return {
    addEventListener: (name, run) => { (listeners[name] ??= []).push(run); },
    fire: name => { for (const run of listeners[name] ?? []) run(); },
  };
}

export function worker(state) {
  const one = Object.assign(target(), { state, posted: [], postMessage: m => one.posted.push(m) });
  one.to = next => {
    one.state = next;
    one.fire('statechange');
  };
  return one;
}

// `navigator.serviceWorker`, with what the registration holds when the page asks.
export function container({ active = worker('activated'), waiting = null, installing = null, fails = false } = {}) {
  const registration = Object.assign(target(), { active, waiting, installing });
  const sw = Object.assign(target(), {
    controller: active,
    registration,
    asked: [],
    register: async (url, options) => {
      sw.asked.push({ url, options });
      if (fails) throw new Error('not here');
      return registration;
    },
  });
  // A new version arrives and installs.
  sw.arrive = () => {
    const next = worker('installing');
    registration.installing = next;
    registration.fire('updatefound');
    registration.installing = null;
    registration.waiting = next;
    next.to('installed');
    return next;
  };
  return sw;
}

// The help screen: contents by group, a topic, a search, and the address that names each (0.7.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import './dom-stub.js';
import { helpView } from '../kit/ui/helpview.js';

const data = {
  groups: [{ id: 'b', title: 'Second group' }, { id: 'a', title: 'First group' }, { id: 'e', title: 'Empty' }],
  topics: [
    { id: 'apples', group: 'a', title: 'Apples', body: '## How to store apples\nA <b>cool</b> shelf. [Pears](#t/pears/ripening)\n' },
    { id: 'pears', group: 'b', title: 'Pears', body: '## Ripening\n| When | What |\n|---|---|\n| soon | ripe |\n' },
  ],
};

const all = (node, fits, out = []) => {
  if (typeof node === 'string') return out;
  if (fits(node)) out.push(node);
  for (const child of node.childNodes) all(child, fits, out);
  return out;
};
const tags = (node, tag) => all(node, one => one.tagName === tag.toUpperCase());

function world(hash = '') {
  const listeners = {};
  const env = {
    location: { hash, pathname: '/help.html' },
    history: {
      pushed: 0,
      pushState(state, title, url) { this.pushed += 1; env.location.hash = url.slice(url.indexOf('#')); },
      replaceState(state, title, url) { env.location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; },
    },
    addEventListener: (type, run) => { listeners[type] = run; },
    scrollTo() {},
  };
  const view = helpView({ data, env, home: { href: './', label: 'Open the app' } });
  const go = next => { env.location.hash = next; listeners.hashchange(); };
  const input = tags(view.node, 'input')[0];
  const type = text => { input.value = text; for (const run of input.listeners.input ?? []) run(); };
  return { view, env, go, type, input };
}

test('contents: topics under their group, groups in the given order, empty ones left out', () => {
  const { view } = world();
  assert.deepEqual(tags(view.node, 'h2').map(h => h.textContent), ['Second group', 'First group']);
  const links = tags(view.node, 'a').map(a => a.getAttribute('href'));
  assert.ok(links.includes('#t/pears') && links.includes('#t/apples') && links.includes('./'));
});

test('a topic, with its sections anchored, links as links and HTML as text', () => {
  const { view, go } = world();
  go('#t/apples/how-to-store-apples');
  const [heading] = all(view.node, n => n.getAttribute('id') === 'how-to-store-apples');
  assert.equal(heading.textContent, 'How to store apples');
  assert.ok(view.node.textContent.includes('A <b>cool</b> shelf.'));
  assert.equal(tags(view.node, 'b').length, 0);
  assert.ok(tags(view.node, 'a').some(a => a.getAttribute('href') === '#t/pears/ripening'));
  assert.ok(tags(view.node, 'a').some(a => a.getAttribute('href') === '#'), 'a way back to all topics');
});

test('tables are tables, in a box that scrolls by itself', () => {
  const { view } = world('#t/pears');
  assert.equal(tags(view.node, 'table').length, 1);
  assert.equal(all(view.node, n => n.getAttribute('class') === 'help-table')[0].getAttribute('tabindex'), '0');
});

test('typing searches, keeps the query in the address, and Back returns to it', () => {
  const { view, env, type, go, input } = world();
  type('cool');
  type('cool shelf');
  assert.equal(env.location.hash, '#q/cool%20shelf');
  assert.equal(env.history.pushed, 1, 'one step back to the contents, not one per letter');
  assert.deepEqual(tags(view.node, 'mark').map(m => m.textContent), ['cool', 'shelf']);
  go('#t/apples');
  assert.equal(input.value, '');
  go('#q/cool%20shelf');
  assert.equal(input.value, 'cool shelf');
  assert.equal(tags(view.node, 'mark').length, 2);
  type('');
  assert.equal(env.location.hash, '');
});

test('the search box has an example only if the app gives one', () => {
  assert.equal(world().input.getAttribute('placeholder'), null);
  const env = { location: { hash: '' }, addEventListener() {} };
  const view = helpView({ data, env, home: { href: './', label: 'x' }, example: 'pear' });
  assert.equal(tags(view.node, 'input')[0].getAttribute('placeholder'), 'For example: pear');
});

test('nothing found says so', () => {
  const { view, type } = world();
  type('zebra');
  assert.match(view.node.textContent, /Nothing found for “zebra”/);
});

test('an address that names nothing shows the contents and says so', () => {
  for (const hash of ['#t/nothing', '#q/%', '#nonsense']) {
    const { view } = world(hash);
    assert.ok(tags(view.node, 'h2').length, hash);
  }
  assert.match(world('#t/nothing').view.node.textContent, /not found/);
});

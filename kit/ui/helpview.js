// The help screen: topics grouped by function, one topic, or the results of a search. The address after "#" says
// which, so that a section can be linked to and Back works:
//   (nothing)  the contents        #t/<topic>/<section>  a topic        #q/<words>  a search
// Words from the topics always go in as text nodes, never as markup. Imports only helptext.js, its neighbour here
// and in an app's flat copy of the kit.

import { marked, search, sectionsOf, wordsOf } from './helptext.js';

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

const INLINE = { strong: 'strong', em: 'em', code: 'code', link: 'a' };
const inline = nodes => nodes.map(n => (typeof n === 'string' ? n
  : el(INLINE[n.type], n.type === 'link' ? { href: n.href } : {}, inline(n.children))));

function blockNode(block) {
  if (block.type === 'p') return el('p', {}, inline(block.inline));
  if (block.items) {
    return el(block.type, {}, block.items.map((item, i) => el('li', {}, inline(item),
      (block.sub[i] ?? []).map(blockNode))));
  }
  const row = (cells, tag) => el('tr', {}, cells.map(cell => el(tag, tag === 'th' ? { scope: 'col' } : {},
    inline(cell))));
  // Scrolls by itself on a narrow screen, so it can be reached with a keyboard.
  return el('div', { class: 'help-table', tabindex: '0', role: 'group', 'aria-label': 'Table' },
    el('table', {}, el('thead', {}, row(block.head, 'th')), el('tbody', {}, block.rows.map(r => row(r, 'td')))));
}

const hrefOf = (topic, slug) => `#t/${topic.id}${slug ? `/${slug}` : ''}`;
const highlighted = parts => parts.map(part => (part.hit ? el('mark', {}, part.text) : part.text));

const unescape = text => {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
};

// `data` is {groups: [{id, title}], topics: [{id, group, title, body, keywords}]}. `home` is {href, label}, the way
// out. `env` is the window.
export function helpView({ data, env, home, title = 'Help', example }) {
  const input = el('input', {
    type: 'search', id: 'help-search', autocomplete: 'off', ...(example && { placeholder: `For example: ${example}` }),
  });
  const status = el('p', { class: 'help-status', role: 'status' });
  const main = el('main', { class: 'help-main' });
  const node = el('div', { class: 'help' },
    el('header', { class: 'help-top' },
      el('h1', {}, title),
      el('a', { href: home.href }, home.label)),
    el('form', { class: 'help-search', role: 'search' },
      el('label', { for: 'help-search' }, 'Search the help'), input),
    status, main);

  const all = () => el('p', {}, el('a', { href: '#' }, '‹ All topics'));

  function contents(note) {
    main.replaceChildren(...[note && el('p', { class: 'help-note' }, note), ...data.groups.map(group => {
      const topics = data.topics.filter(topic => topic.group === group.id);
      if (!topics.length) return null;
      return el('section', {}, el('h2', {}, group.title), el('ul', {}, topics.map(topic => {
        const sections = sectionsOf(topic).filter(section => section.level === 2);
        return el('li', {}, el('a', { href: hrefOf(topic), class: 'help-topic' }, topic.title),
          sections.length ? el('ul', {}, sections.map(section => el('li', {},
            el('a', { href: hrefOf(topic, section.slug) }, section.heading)))) : null);
      })));
    })].filter(Boolean));
  }

  // The topic, and the heading to go to.
  function show(topic, slug) {
    let target = null;
    const heading = el('h2', { tabindex: '-1' }, topic.title);
    const body = sectionsOf(topic).map(section => {
      const head = section.heading
        ? el(`h${Math.min(section.level + 1, 6)}`, { id: section.slug, tabindex: '-1' }, section.heading) : null;
      if (slug && section.slug === slug) target = head;
      return [head, section.blocks.map(blockNode)];
    });
    main.replaceChildren(all(), el('article', {}, heading, body.flat(2).filter(Boolean)), all());
    return target ?? heading;
  }

  function results(query) {
    const hits = search(data, query);
    const words = wordsOf(query);
    status.textContent = hits.length ? `${hits.length} ${hits.length === 1 ? 'result' : 'results'}` : '';
    main.replaceChildren(all(), hits.length
      ? el('ol', { class: 'help-results' }, hits.map(hit => el('li', {},
        el('a', { href: hrefOf(hit.topic, hit.slug) }, highlighted(marked(
          hit.heading ? `${hit.topic.title}: ${hit.heading}` : hit.topic.title, words))),
        el('p', {}, highlighted(hit.snippet)))))
      : el('p', { class: 'help-note' }, `Nothing found for “${query.trim()}”. Try fewer or shorter words.`));
  }

  // Draws what the address names. `move` is false for the first draw of the contents and while typing.
  function draw(move) {
    const hash = env.location.hash.slice(1);
    const [kind, id, slug] = hash.split('/');
    status.textContent = '';
    if (kind === 'q' && unescape(hash.slice(2)).trim()) {
      const query = unescape(hash.slice(2));
      input.value = query;
      results(query);
      return;
    }
    input.value = '';
    const topic = kind === 't' && data.topics.find(one => one.id === id);
    if (!topic) {
      contents(hash ? 'That page was not found. These are all the topics.' : '');
      if (move) env.scrollTo?.(0, 0);
      return;
    }
    const target = show(topic, slug);
    if (!move && !slug) return;
    env.scrollTo?.(0, 0);
    target.focus?.({ preventScroll: true });
    if (slug) target.scrollIntoView?.();
  }

  input.addEventListener('input', () => {
    const query = input.value;
    const searching = env.location.hash.startsWith('#q/');
    if (!query.trim()) {
      env.history.replaceState(null, '', env.location.pathname);
      status.textContent = '';
      contents('');
      return;
    }
    // One step in the history for a search, however many letters it takes.
    env.history[searching ? 'replaceState' : 'pushState'](null, '', `#q/${encodeURIComponent(query)}`);
    results(query);
  });
  node.addEventListener('submit', event => event.preventDefault());
  env.addEventListener('hashchange', () => draw(true));
  draw(false);
  return { node, show: () => draw(true) };
}

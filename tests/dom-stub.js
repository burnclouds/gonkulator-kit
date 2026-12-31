// Just enough DOM for kit/ui/updatebox.js under `node --test`.
class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = {};
    this.hidden = false;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'hidden') this.hidden = true;
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, run) { (this.listeners[type] ??= []).push(run); }
  append(...nodes) { this.childNodes.push(...nodes); }
  replaceChildren(...nodes) { this.childNodes = nodes; }
  get textContent() { return this.childNodes.map(n => (typeof n === 'string' ? n : n.textContent)).join(''); }
  set textContent(value) { this.childNodes = value === '' ? [] : [String(value)]; }
  // The first node with this class, or this tag, at or below this one.
  find(what) {
    const fits = what.startsWith('.')
      ? (this.getAttribute('class') ?? '').split(' ').includes(what.slice(1))
      : this.tagName === what.toUpperCase();
    if (fits) return this;
    for (const child of this.childNodes) {
      const found = typeof child !== 'string' && child.find(what);
      if (found) return found;
    }
    return null;
  }
  click() { for (const run of this.listeners.click ?? []) run(); }
}

globalThis.document = { createElement: tag => new Node(tag) };

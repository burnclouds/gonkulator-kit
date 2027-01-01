import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHOICES, applyTheme, setThemeChoice, themeChoice } from '../kit/ui/theme.js';

const key = 'test:theme';
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('defaults to the system setting, and ignores unknown values', () => {
  globalThis.localStorage = memory();
  assert.equal(themeChoice(key), 'system');
  localStorage.setItem(key, 'sepia');
  assert.equal(themeChoice(key), 'system');
});

test('stores a valid choice and rejects an invalid one', () => {
  globalThis.localStorage = memory();
  setThemeChoice(key, 'dark');
  assert.equal(themeChoice(key), 'dark');
  setThemeChoice(key, 'sepia');
  assert.equal(themeChoice(key), 'dark');
  assert.deepEqual(CHOICES, ['system', 'light', 'dark']);
});

test('sets and removes data-theme on the root', () => {
  const root = { dataset: {} };
  applyTheme('light', root);
  assert.equal(root.dataset.theme, 'light');
  applyTheme('dark', root);
  assert.equal(root.dataset.theme, 'dark');
  applyTheme('system', root);
  assert.equal('theme' in root.dataset, false);
});

test('a blocked storage still returns the system setting', () => {
  globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(themeChoice(key), 'system');
  assert.doesNotThrow(() => setThemeChoice(key, 'dark'));
});

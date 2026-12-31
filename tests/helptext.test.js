// Help topics: the Markdown subset, the sections of a topic and the text search (0.7.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBlocks, plainText, search, sectionsOf, slugify } from '../kit/ui/helptext.js';

const topic = (id, group, body, more = {}) => ({ id, group, title: id[0].toUpperCase() + id.slice(1), body, ...more });
const data = {
  groups: [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }],
  topics: [
    topic('apples', 'a', 'Apples keep well.\n\n## How to store apples\nUse a **cool**, dry shelf.\n'),
    topic('pears', 'b', '## Ripening\nA pear ripens off the tree. Don’t squeeze it.\n', { keywords: ['orchard'] }),
  ],
};

test('headings get the same anchors as GitHub gives them', () => {
  assert.equal(slugify('2. Transfers'), '2-transfers');
  assert.equal(slugify('Check for a new version'), 'check-for-a-new-version');
  assert.equal(slugify('A payment app’s export (Cash App style)'), 'a-payment-apps-export-cash-app-style');
});

test('blocks: headings, paragraphs, lists and tables', () => {
  const blocks = parseBlocks('## H\nOne\ntwo.\n\n- a\n- b\n  more of b\n\n1. x\n2. y\n\n| K | V |\n|---|---|\n| a \\| b | 2 |\n');
  assert.deepEqual(blocks.map(b => b.type), ['heading', 'p', 'ul', 'ol', 'table']);
  assert.equal(plainText(blocks[1].inline), 'One two.');
  assert.deepEqual(blocks[2].items.map(plainText), ['a', 'b more of b']);
  assert.deepEqual(blocks[4].rows.map(r => r.map(plainText)), [['a | b', '2']]);
});

test('inline: bold, italic, code, links and escapes; raw HTML stays text', () => {
  const [p] = parseBlocks('**Bold *it*** `a*b` [go](#t/x) \\* 2 * 3 *<Name> - x* <img src=x>');
  assert.equal(plainText(p.inline), 'Bold it a*b go * 2 * 3 <Name> - x <img src=x>');
  assert.deepEqual(p.inline.filter(n => typeof n !== 'string').map(n => n.type), ['strong', 'code', 'link', 'em']);
});

test('a link that does not stay in the page is only its words', () => {
  const [p] = parseBlocks('[x](javascript:alert(1)) [y](https://example.test) [z](other.md)');
  assert.ok(p.inline.every(n => typeof n === 'string' || n.type !== 'link'));
  assert.ok(plainText(p.inline).startsWith('x'));
});

test('sections follow the headings, with an anchor each and no anchor twice', () => {
  const found = sectionsOf(topic('t', 'a', 'Intro.\n\n## Same\n1\n\n### Same\n2\n'));
  assert.deepEqual(found.map(s => [s.slug, s.heading, s.level]), [['', '', 1], ['same', 'Same', 2], ['same-1', 'Same', 3]]);
});

test('search needs every word, in any capitals, in titles, headings or text', () => {
  const hit = query => search(data, query).map(h => `${h.topic.id}/${h.slug}`);
  assert.deepEqual(hit('COOL shelf'), ['apples/how-to-store-apples']);
  assert.deepEqual(hit('apples shelf'), ['apples/how-to-store-apples'], 'a word from the topic title counts');
  assert.deepEqual(hit('store'), ['apples/how-to-store-apples']);
  assert.deepEqual(hit('ripen orchard'), ['pears/ripening'], 'keywords count');
  assert.deepEqual(hit("don't"), ['pears/ripening'], 'either apostrophe');
  assert.deepEqual(hit('cool pear'), []);
  assert.deepEqual(hit('   '), []);
});

test('a hit has a snippet with the words marked', () => {
  const long = { groups: data.groups, topics: [topic('long', 'a', `## H\n${'word '.repeat(80)}needle ${'word '.repeat(80)}`)] };
  const [found] = search(long, 'needle');
  const marked = found.snippet.filter(part => part.hit).map(part => part.text);
  assert.deepEqual(marked, ['needle']);
  const text = found.snippet.map(part => part.text).join('');
  assert.ok(text.length < 200 && text.startsWith('…') && text.endsWith('…'), text);
});

test('hits in a heading or title come first', () => {
  const two = { groups: data.groups, topics: [topic('one', 'a', '## Other\nabout tea\n'), topic('two', 'a', '## Tea\nhot\n')] };
  assert.deepEqual(search(two, 'tea').map(h => h.topic.id), ['two', 'one']);
});

test('a list may hold lists', () => {
  const [list] = parseBlocks('- a\n  wrapped\n  - b\n    more\n  - c\n- d\n');
  assert.deepEqual(list.items.map(plainText), ['a wrapped', 'd']);
  assert.deepEqual(list.sub[0][0].items.map(plainText), ['b more', 'c']);
  assert.equal(list.sub[1], null);
});

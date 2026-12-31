// Help topics written in a small part of Markdown: parsing, sections and text search. No DOM, no imports, so that
// it loads both here and in an app's flat copy of the kit.
//
// Understood: headings (## to ####), paragraphs, "- " and "1. " lists (and lists under their items), tables, **bold**, *italic*, `code`,
// [links](#in-this-page) and "\" before a mark. Everything else, HTML included, is ordinary text.

export function slugify(heading) {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
}

// Gives each heading its anchor, a number added where one is taken.
export function slugger() {
  const used = new Set();
  return heading => {
    const base = slugify(heading);
    let slug = base;
    for (let i = 1; used.has(slug); i += 1) slug = `${base}-${i}`;
    used.add(slug);
    return slug;
  };
}

// Where `mark` closes, from `from`; escapes and code spans are stepped over.
function closer(text, mark, from) {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > 0) i = end;
    } else if (mark === '**' && text.startsWith('**', i)) {
      return text[i + 2] === '*' ? i + 1 : i;
    } else if (mark === '*' && text[i] === '*') {
      if (text[i + 1] === '*') i += 1;
      else if (!/\s/.test(text[i - 1])) return i;
    }
  }
  return -1;
}

// A list of strings and {type: 'strong' | 'em' | 'code' | 'link', children, href}.
export function parseInline(text) {
  const out = [];
  let plain = '';
  const push = (...nodes) => {
    if (plain) out.push(plain);
    plain = '';
    out.push(...nodes);
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\' && /[\\`*_[\]()#|<>.!-]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1];
      i += 1;
      continue;
    }
    if (c === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > 0) {
        push({ type: 'code', children: [text.slice(i + 1, end)] });
        i = end;
        continue;
      }
    }
    if (c === '*') {
      const mark = text[i + 1] === '*' ? '**' : '*';
      const start = i + mark.length;
      const end = /^\S/.test(text.slice(start)) ? closer(text, mark, start + 1) : -1;
      if (end > 0) {
        push({ type: mark === '**' ? 'strong' : 'em', children: parseInline(text.slice(start, end)) });
        i = end + mark.length - 1;
        continue;
      }
      plain += mark;
      i = start - 1;
      continue;
    }
    if (c === '[') {
      const link = /^\[((?:\\.|[^\]\\])*)\]\(((?:[^()\s]|\([^()\s]*\))*)\)/.exec(text.slice(i));
      if (link) {
        const [whole, words, href] = link;
        // Only a place in the same page is a link.
        if (href.startsWith('#')) push({ type: 'link', href, children: parseInline(words) });
        else push(...parseInline(words));
        i += whole.length - 1;
        continue;
      }
    }
    plain += c;
  }
  push();
  return out;
}

export const plainText = nodes => nodes.map(n => (typeof n === 'string' ? n : plainText(n.children))).join('');

const HEADING = /^(#{1,4}) +(.*)$/;
const ITEM = /^(-|\d+\.) +(.*)$/;
const DIVIDER = /^\|[\s:|-]+\|\s*$/;
const cells = line => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => parseInline(cell.trim()));

export function parseBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const blocks = [];
  const starts = i => HEADING.test(lines[i]) || ITEM.test(lines[i])
    || (lines[i].startsWith('|') && DIVIDER.test(lines[i + 1] ?? ''));
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const heading = HEADING.exec(line);
    if (!line.trim()) i += 1;
    else if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, inline: parseInline(heading[2].trim()) });
      i += 1;
    } else if (line.startsWith('|') && DIVIDER.test(lines[i + 1] ?? '')) {
      const table = { type: 'table', head: cells(line), rows: [] };
      for (i += 2; lines[i]?.startsWith('|'); i += 1) table.rows.push(cells(lines[i]));
      blocks.push(table);
    } else if (ITEM.test(line)) {
      const ordered = line[0] !== '-';
      const items = [];
      // Indented lines from an item's own list on, by item.
      const under = [];
      while (i < lines.length) {
        const item = ITEM.exec(lines[i]);
        if (item && (item[1] !== '-') === ordered) items.push(item[2]);
        else if (!item && /^\s+\S/.test(lines[i])) {
          const at = items.length - 1;
          if (under[at] || ITEM.test(lines[i].trim())) (under[at] ??= []).push(lines[i]);
          else items[at] += ` ${lines[i].trim()}`;
        }
        else if (lines[i].trim() || (ITEM.exec(lines[i + 1] ?? '')?.[1] !== '-') !== ordered
          || !ITEM.test(lines[i + 1] ?? '')) break;
        i += 1;
      }
      const sub = items.map((_, at) => {
        if (!under[at]) return null;
        const indent = under[at][0].search(/\S/);
        return parseBlocks(under[at].map(one => one.slice(Math.min(indent, one.search(/\S/)))).join('\n'));
      });
      blocks.push({ type: ordered ? 'ol' : 'ul', items: items.map(parseInline), sub });
    } else {
      const words = [line.trim()];
      for (i += 1; i < lines.length && lines[i].trim() && !starts(i); i += 1) words.push(lines[i].trim());
      blocks.push({ type: 'p', inline: parseInline(words.join(' ')) });
    }
  }
  return blocks;
}

// A topic cut at its headings: {slug, heading, level, blocks}. What comes before the first has no slug.
export function sectionsOf(topic) {
  const slug = slugger();
  const sections = [{ slug: '', heading: '', level: 1, blocks: [] }];
  for (const block of parseBlocks(topic.body)) {
    if (block.type === 'heading') {
      const heading = plainText(block.inline);
      sections.push({ slug: slug(heading), heading, level: block.level, blocks: [] });
    } else sections.at(-1).blocks.push(block);
  }
  return sections.filter((section, i) => i > 0 || section.blocks.length);
}

const blockText = block => {
  if (block.items) {
    return block.items.map((item, i) => [plainText(item), ...(block.sub[i] ?? []).map(blockText)].join(' · '))
      .join(' · ');
  }
  if (block.type === 'table') return [block.head, ...block.rows].map(row => row.map(plainText).join(' – ')).join(' · ');
  return plainText(block.inline);
};

// Lower case and plain quotes, one character for one, so that places found in it are places in the text.
const fold = text => Array.from({ length: text.length }, (_, i) => {
  const low = text[i].toLowerCase();
  return low.length === 1 ? low.replace(/[‘’]/, '\'').replace(/[“”]/, '"') : text[i];
}).join('');

export const wordsOf = query => [...new Set(fold(query).split(/\s+/).filter(Boolean))];

// The text in parts, {text, hit}, with every place a word occurs marked.
export function marked(text, words) {
  const low = fold(text);
  const ranges = [];
  for (const word of words) {
    for (let at = low.indexOf(word); at >= 0; at = low.indexOf(word, at + word.length)) {
      ranges.push([at, at + word.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const parts = [];
  let done = 0;
  for (const [from, to] of ranges) {
    if (to <= done) continue;
    const start = Math.max(from, done);
    if (start > done) parts.push({ text: text.slice(done, start), hit: false });
    parts.push({ text: text.slice(start, to), hit: true });
    done = to;
  }
  if (done < text.length) parts.push({ text: text.slice(done), hit: false });
  return parts;
}

const SNIPPET = 160;
function snippetOf(text, words) {
  const low = fold(text);
  const found = words.map(word => low.indexOf(word)).filter(at => at >= 0);
  let from = found.length ? Math.max(0, Math.min(...found) - 60) : 0;
  if (from) from = text.indexOf(' ', from) + 1 || from;
  let to = Math.min(text.length, from + SNIPPET);
  if (to < text.length) to = Math.max(text.lastIndexOf(' ', to), from + SNIPPET / 2);
  return marked(`${from ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`, words);
}

// The sections holding every word of the query, in the topic's title, its keywords, the heading or the text:
// [{topic, slug, heading, snippet}]. Those naming a word in the title or heading come first.
export function search(data, query) {
  const words = wordsOf(query);
  if (!words.length) return [];
  const hits = [];
  for (const topic of data.topics) {
    sectionsOf(topic).forEach((section, index) => {
      const text = section.blocks.map(blockText).join(' ');
      const [title, heading, body, keywords] = [topic.title, section.heading, text, (topic.keywords ?? []).join(' ')]
        .map(fold);
      if (!words.every(word => [title, heading, body, keywords].some(one => one.includes(word)))) return;
      // Words found only in what the whole topic shares give one result, not one for each section.
      if (index && !words.some(word => heading.includes(word) || body.includes(word))) return;
      const rank = words.filter(word => heading.includes(word)).length * 2
        + words.filter(word => title.includes(word)).length;
      hits.push({ topic, slug: section.slug, heading: section.heading, snippet: snippetOf(text, words), rank });
    });
  }
  return hits.sort((a, b) => b.rank - a.rank).map(({ rank, ...hit }) => hit);
}

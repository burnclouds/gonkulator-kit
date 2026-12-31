// Turns a folder of Markdown files and its help.json into a module of help topics, so that the files stay the only
// source: node help-build.mjs <folder> <out.js>
//
// help.json: {"groups": [{"id", "title"}], "topics": [{"id", "group", "file", "title"?, "keywords"?,
// "sections"?, "rest"?}]}. A topic is a whole file, or, with "sections", those "##" sections of it. One topic of a
// file cut up has "rest": true; it takes the opening and every section no topic names, with a notice for the latter.
// The build stops on anything it would lose or break: a file in no topic, a section that is not there, a link that
// leads nowhere, or Markdown that helptext.js does not understand.
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { slugger, parseInline, plainText } from './helptext.js';

const UNSUPPORTED = [
  [/^\s*(```|~~~)/, 'a code block'], [/^\s*>/, 'a quotation'], [/!\[/, 'an image'],
  [/^\s*[*+] /, 'a list not marked with "-"'],
  [/^#{5,} /, 'a heading deeper than ####'], [/^(-{3,}|\*{3,}|={3,})\s*$/, 'a rule or underlined heading'],
];
const LINK = /\]\(([^()\s]*)\)/g;

// `files` is {name: text}. Returns {data, notices}.
export function buildHelp(manifest, files) {
  const fail = message => { throw new Error(message); };
  const notices = [];
  const groups = manifest.groups.map(({ id, title }) => ({ id, title }));
  const ids = new Set();
  for (const topic of manifest.topics) {
    if (ids.has(topic.id) || !/^[a-z0-9-]+$/.test(topic.id)) fail(`${topic.id}: two topics have this ID, or it is not a-z, 0-9 and "-".`);
    ids.add(topic.id);
    if (!groups.some(group => group.id === topic.group)) fail(`${topic.id}: there is no group ${topic.group}.`);
    if (!Object.hasOwn(files, topic.file)) fail(`${topic.id}: ${topic.file} is not there.`);
  }

  const lines = new Map(manifest.topics.map(topic => [topic.id, []]));
  const titles = new Map();
  // 'file#anchor', and 'file' for the file as a whole, to where it now is.
  const places = new Map();
  for (const name of Object.keys(files).sort()) {
    const of = manifest.topics.filter(topic => topic.file === name);
    if (!of.length) fail(`${name} is in no topic of help.json.`);
    const rest = of.length === 1 && !of[0].sections ? of[0] : of.find(topic => topic.rest);
    if (!rest || of.filter(topic => topic.rest).length > 1) fail(`${name}: exactly one of its topics needs "rest": true.`);
    const named = new Map(of.flatMap(topic => (topic.sections ?? []).map(heading => [heading, topic])));
    const fileSlug = slugger();
    const topicSlugs = new Map(of.map(topic => [topic.id, slugger()]));
    const seen = new Set();
    places.set(name, `#t/${rest.id}`);
    let topic = rest;
    files[name].split(/\r?\n/).forEach((line, i) => {
      for (const [pattern, what] of UNSUPPORTED) if (pattern.test(line)) fail(`${name}, line ${i + 1}: ${what} is not supported.`);
      const heading = /^(#{1,4}) +(.*)$/.exec(line);
      if (heading) {
        const text = plainText(parseInline(heading[2].trim()));
        const level = heading[1].length;
        const slug = fileSlug(text);
        if (level === 1) {
          if (titles.has(name)) fail(`${name}: more than one "#" title.`);
          titles.set(name, text);
          places.set(`${name}#${slug}`, `#t/${rest.id}`);
          return;
        }
        if (level === 2) {
          topic = named.get(text) ?? rest;
          seen.add(text);
          if (of.length > 1 && !named.has(text)) notices.push(`${name}: "${text}" is named by no topic; it is in ${rest.id}.`);
        }
        places.set(`${name}#${slug}`, `#t/${topic.id}/${topicSlugs.get(topic.id)(text)}`);
      }
      lines.get(topic.id).push(line);
    });
    if (!titles.has(name)) fail(`${name}: there is no "#" title.`);
    for (const heading of named.keys()) if (!seen.has(heading)) fail(`${name}: there is no section "${heading}".`);
  }

  const topics = manifest.topics.map(({ id, group, file, title, keywords }) => {
    const body = lines.get(id).join('\n').trim().replace(LINK, (whole, href) => {
      const [path, anchor] = href.split('#');
      const at = places.get(anchor === undefined ? path : `${path || file}#${anchor}`);
      if (!at) fail(`${file}: the link to "${href}" leads nowhere.`);
      return `](${at})`;
    });
    return { id, group, title: title ?? titles.get(file), body: `${body}\n`, ...(keywords && { keywords }) };
  });
  return { data: { groups, topics }, notices };
}

export const helpModule = data => '// Made from the manual by help-build.mjs. Edit the Markdown, not this file.\n'
  + `export const HELP = ${JSON.stringify(data, null, 1)};\n`;

export function buildHelpFolder(folder) {
  const files = Object.fromEntries(readdirSync(folder).filter(name => name.endsWith('.md'))
    .map(name => [name, readFileSync(join(folder, name), 'utf8')]));
  return buildHelp(JSON.parse(readFileSync(join(folder, 'help.json'), 'utf8')), files);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [folder, out] = process.argv.slice(2);
  if (!out) {
    console.error('Use: node help-build.mjs <folder of Markdown with help.json> <out.js>');
    process.exit(1);
  }
  try {
    const { data, notices } = buildHelpFolder(folder);
    writeFileSync(out, helpModule(data));
    for (const notice of notices) console.log(notice);
    console.log(`${data.topics.length} help topics written to ${out}.`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

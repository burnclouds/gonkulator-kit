// The tool that turns a folder of Markdown files and a manifest into a data module (0.7.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHelp, helpModule } from '../kit/ui/help-build.mjs';

const manifest = () => ({
  groups: [{ id: 'g', title: 'G' }, { id: 'h', title: 'H' }],
  topics: [
    { id: 'one', group: 'g', file: 'one.md' },
    { id: 'main', group: 'g', file: 'big.md', rest: true, sections: ['Keep'] },
    { id: 'part', group: 'h', file: 'big.md', title: 'Part', sections: ['Picked'], keywords: ['k'] },
  ],
});
const files = () => ({
  'one.md': '# One\nSee [the part](big.md#picked), [deeper](big.md#inside), [all](big.md) and [here](#top).\n\n## Top\nx\n',
  'big.md': '# Big\nIntro.\n\n## Keep\nk\n\n## Picked\np [keep](#keep)\n\n### Inside\ni\n',
});

test('titles, chosen sections and links that name the topic', () => {
  const { data, notices } = buildHelp(manifest(), files());
  assert.deepEqual(notices, []);
  const [one, main, part] = data.topics;
  assert.deepEqual([one.title, main.title, part.title], ['One', 'Big', 'Part']);
  assert.ok(one.body.includes('[the part](#t/part/picked)'));
  assert.ok(one.body.includes('[deeper](#t/part/inside)'));
  assert.ok(one.body.includes('[all](#t/main)'));
  assert.ok(one.body.includes('[here](#t/one/top)'));
  assert.ok(!one.body.startsWith('# One'));
  assert.ok(main.body.includes('Intro.') && main.body.includes('## Keep') && !main.body.includes('Picked'));
  assert.ok(part.body.startsWith('## Picked') && part.body.includes('### Inside'));
  assert.ok(part.body.includes('[keep](#t/main/keep)'));
  assert.deepEqual(part.keywords, ['k']);
});

test('a new section goes to the rest topic, with a notice', () => {
  const some = files();
  some['big.md'] += '\n## Brand new\nn\n';
  const { data, notices } = buildHelp(manifest(), some);
  assert.ok(data.topics[1].body.includes('## Brand new'));
  assert.match(notices.join(), /Brand new/);
});

test('it stops rather than drop or break something', () => {
  const broken = (change, message) => {
    const m = manifest();
    const f = files();
    change(m, f);
    assert.throws(() => buildHelp(m, f), message);
  };
  broken((m, f) => { f['extra.md'] = '# E\n'; }, /extra\.md is in no topic/);
  broken(m => m.topics.push({ id: 'x', group: 'g', file: 'gone.md' }), /gone\.md/);
  broken(m => { m.topics[2].sections = ['Missing']; }, /Missing/);
  broken(m => { delete m.topics[1].rest; }, /rest/);
  broken(m => { m.topics[0].group = 'zz'; }, /zz/);
  broken(m => { m.topics[1].id = 'one'; }, /two topics/);
  broken((m, f) => { f['one.md'] += '[no](big.md#nowhere)\n'; }, /nowhere/);
  broken((m, f) => { f['one.md'] += '[no](https://example.test)\n'; }, /example\.test/);
  for (const bad of ['```\ncode\n```', '> quoted', '![i](a.png)', '* star', '#### ok\n##### deep']) {
    broken((m, f) => { f['one.md'] += `\n${bad}\n`; }, /one\.md/);
  }
});

test('the command line writes a module that can be imported, the same every time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'help-'));
  try {
    writeFileSync(join(dir, 'help.json'), JSON.stringify(manifest()));
    for (const [name, text] of Object.entries(files())) writeFileSync(join(dir, name), text);
    writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
    const out = join(dir, 'data.js');
    execFileSync(process.execPath, [fileURLToPath(new URL('../kit/ui/help-build.mjs', import.meta.url)), dir, out]);
    const { HELP } = await import(pathToFileURL(out));
    assert.deepEqual(HELP, buildHelp(manifest(), files()).data);
    assert.ok(helpModule(HELP).startsWith('//'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

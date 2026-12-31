# Help screen (kit 0.7.0)

A help screen made from an app's manual: topics grouped by function, a text search, and an address for every section. Nothing in it knows what the app is about.

## Files
| File | What it is |
|---|---|
| `kit/ui/helptext.js` | The Markdown subset, sections and search. No DOM. |
| `kit/ui/helpview.js` | `helpView({ data, env, home, title?, example? })`, the screen. Returns `{ node, show }`. |
| `kit/ui/help-build.mjs` | Node tool: a folder of Markdown and its `help.json` to a data module. |

The tool sits in `ui/` so that `./helptext.js` resolves both in the kit and in an app's flat copy. The app should leave it out of its offline list.

## In an app
1. Write the manual as Markdown, one `#` title to a file, with "How to ..." headings.
2. Add `help.json` beside it (form in the head of `help-build.mjs`).
3. `node app/kit/help-build.mjs docs/manual app/js/helpdata.js`, after every manual change. Test that the module equals `helpModule(buildHelpFolder(folder).data)`, so that it cannot go stale.
4. Give the screen a page of its own (`help.html`) and open it in a new tab: it then needs no data, and nothing half typed is disturbed.

```js
import { HELP } from './helpdata.js';
import { helpView } from '../kit/helpview.js';
const view = helpView({ data: HELP, env: window, home: { href: './', label: 'Open the app' } });
document.getElementById('app').replaceChildren(view.node);
// Once it is in the page: a linked section can only be scrolled to and focused then.
view.show();
```

## Addresses
`#` the contents, `#t/<topic>` a topic, `#t/<topic>/<section>` a section, `#q/<words>` a search. A section's name is its heading in lower case, punctuation dropped, spaces as `-`.

## Markdown understood
Headings `##` to `####`, paragraphs, `-` and `1.` lists (nested by indenting), tables, `**bold**`, `*italic*`, `` `code` ``, `\` escapes and links to `file.md`, `file.md#section` or `#section`. HTML is shown as text. Code blocks, quotations, images, outside links and `*` or `+` bullets stop the build. All text reaches the page as text nodes.

## Search
Every word must be found, in any capitals, in the topic title, its `keywords`, a heading or the section's text. Parts of words match. `’` and `'` are the same.

## Styling
The app styles `.help`, `.help-top`, `.help-search`, `.help-status`, `.help-main`, `.help-topic`, `.help-results`, `.help-table`, `.help-note` and `mark`. `.help-table` needs `overflow-x: auto` for narrow screens.

## Not tried
Screen readers, Firefox, Safari, a real phone.

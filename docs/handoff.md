# Handoff: Kit core (Slice 1, Task 1A)

**Date:** 2026-12-29
**Current state is in the latest dated section at the end.** Status when Task 1A was built: the seven must-fix findings of the Opus review and the owner's two decisions (marks, immutable fields) are in; neither has been reviewed. A browser check of the IndexedDB backend is still needed before the slice closes.

## Changes
- `kit/core/`: `records.js`, `merge.js`, `envelopes.js`, `store.js`, `backends.js`.
- `KIT_VERSION` (0.2.0), `package.json` (`"type": "module"` only).
- `tests/`: `fixtures.js` and four test files, invented data.
- `docs/manifest-contract.md`.

## Review fixes (2026-12-29)
- M1 `report.skipped`; `nothingToChange` is false with skipped items or warnings.
- M2 whole-record conflict (`group: '*'`) when two valid copies mix into an invalid record.
- M3 `previewReplace`; `replace` now takes that preview, not text.
- M4 `putRecord`; `change` refuses an edit that leaves a record deleted and reports `written: false` for no change.
- M5 restore judges "deleted" by the record's own times.
- M6 `missingReference` warnings; restore previews list `bringAlong`.
- M7 `null` collections refused; missing ones warned of, the stored original kept as `beforeRepair`; `create` and `change` never write one out.
- Small: a group without `fields` fails the manifest check; repeated selections and unknown choices are refusals.

## Owner decisions (2026-12-29)
- Marks: a group's `mark`, with `effectiveMark`, `setMark`, `marksInvalidated`, warning `markInvalidated`.
- Immutable fields: a collection's `immutable`; a difference is a whole-record conflict. A new record field, `notTaken`, keeps a made choice from being asked again.

## Minor groups (kit 0.2.0)
- A group's `revives: false`: its changes never restore a deleted record. Changed: `records.js`, `merge.js` (liveness, tie on a reference-kept record), `store.js` (restore).
- `change` still refuses any edit that leaves a record deleted, a minor-group one included.

## Left for later (seen in the review's proof scripts; its own list was not passed on)
- `change` and `merge` take about a second at 10,000 records; not profiled.
- `preUpgrade` and `beforeRepair` are kept but no store method reads them back, so the app cannot offer them for download.
- `compareBackup` does not list records that only the current data has.
- `change` accepts an unknown top-level value set to `null`.
- A record time at the end of year 9999 cannot be edited.
- An impossible date such as 30 February is accepted as a time.
- A blank store's unedited settings are dropped on adoption if the file has none.
- A malformed record can make an `ids` function throw out of `previewMerge` when no validator catches it first.
- Undo is one level: a later merge loses the undo of a replace.
- The default database folder differs between `/app`, `/app/` and a worker script's path.
- `referencedDeleted` and other lasting warnings keep `nothingToChange` false on every review of that data.

## Tests
- Run: `node --test tests/*.test.js` (Node 20), 99 pass, 0 fail.
- Includes generated cases: 3000 triples (order, repeat, three-way), 3000 pairs with every conflict chosen, 4000 pairs for the whole-record path, 4000 with marks, kinds and deletions, 6000 triples with minor groups.
- Timing, 10,000 reconciled records, Node, memory backend: change one record about 1 s, merge 0.7-1.2 s, load 0.2 s. Hashing is a small part (about 15 ms per 10,000).
- Not run: the IndexedDB backend (no Node test), any browser check.

## Judgment calls and spec gaps (for review)
1. A tie on a record that stays deleted is not a conflict; a `deadConflict` warning holds both versions.
2. A choice for a record kept only by a reference, or left deleted by another choice, gets the old time + 1 ms, not "now", so it is not restored. Its `deletedAt` moves up to that time if needed. So any later edit elsewhere beats the choice, even one made before it.
3. Until chosen, a tie shows the same provisional version from either side.
4. Unknown top-level data has no change time: two different values are a conflict, and it comes back on the next merge with an unchanged other copy.
5. `createdAt` takes the earlier value; `kitVersion` the higher, and it alone does not count as a change.
6. A restore time also passes the deletion time, and a restore never adds a deletion mark to a record in hand. A group that already matches the backup is not re-timed, so a newer copy elsewhere can still change it.
7. A restore replaces whole groups; fields that go are listed (`fieldsRemoved`).
8. `replace` accepts a different `fileId` but not a different `app` (it would leave unreadable data). It is allowed over unreadable data with the exact raw text as backup.
9. Undo is one level and is refused once the data has changed.
10. `lastSaved` is keyed by destination and `fileId`.
11. A file without `schemaVersion` is refused, even with a confirmed identity. Flightlog and Dipstick adoption will need a rule.
12. `requirements.md` section 5 lists `appId`, name, field types and more; this manifest has `app` and only what merge, files and storage use.
13. Whole numbers above the safe range in unknown fields are rounded by `JSON.parse`; app validators catch known ones.
14. The store has no channel or change event for other tabs (S6): `change` and apply cannot overwrite silently, but the app must reload its view.
15. A whole-record choice (`*`) picks contents, not deletion: the record stays live if either copy changed it after the deletion.
16. `notTaken` was not in the spec. Without it a choice between two kinds would be asked again at every sync with a copy that still holds the other.
17. A deletion made later on the version not taken deletes the chosen record too: it has the same ID.
18. A version not taken gives way without a question; the review shows the change, or lists it as skipped.
19. `markInvalidated` is raised for a record in both copies where one had the mark holding, so it repeats until that copy catches up.
20. Fingerprints are 64-bit FNV-1a: enough to notice a change, not a security measure.

## Next step
Review of these fixes, then Task 1B (copy into `finance-register/app/kit/` with a content hash).

## 2026-12-29: round 2 review, can-wait list (no must-fix)
Rules for Task 1B: read marks only through `effectiveMark`; set them with `setMark` after other fields; validators accept a stale `reconciled` and a group time with no fields; repeat `chooseConflicts` until none are open.

1. Speed: at 20,000 entries `change` 1.5 s, preview 2.6 s. Look before Finance Slice 2.
2. Screen should separate "nothing to write" from "things to know" (`skipped` and warnings repeat).
3. A mark can hold again silently if values return to what was marked.
4. No warning explains removal by deleting a passed-over version.
5. `previewReplace` lists deleted records without a `live` flag.
6. `compareBackup` omits current-only records.
7. A choice on a deleted or reference-kept record loses to any later-timed edit.
8. No method reads `preUpgrade`, `beforeRepair` or a refused undo copy.
9. Undo is one level; a merge after Replace overwrites the pre-Replace copy.
10. Non-text stored data can never be replaced.
11. `change` can alter or null unknown top-level data.
12. An `ids` function can throw on malformed data.
13. Year 9999 end time makes a record uneditable.
14. Node accepts `2026-02-30` as a time.
15. Malformed `notTaken` is accepted then dropped.
16. An `immutable` field named like a built-in makes merge throw (use `Object.hasOwn`).
17. Blank store adopting a file without `settings` drops defaults unreported.
18. Database folder follows the page address; apps should pass `folder`.
19. Files without `schemaVersion` need a rule before Flightlog and Dipstick adopt.
20. Differing unknown top-level data is asked at every sync.
21. Huge whole numbers in unknown fields round on reading; cents fields need safe-integer validators.
22. No change event for other tabs; reload on a `changed` refusal.

## 2026-12-29: Slice 3, task 3A, kit speed (kit 0.2.1)

**Status:** Built, 116 tests pass. Needs the Opus review. Not copied into the app. IndexedDB not timed.

- `store.js`: one remembered `{raw, data}`, used by `load` and `change` only while the stored text equals `raw`. `change` compares records directly and skips the edit rules for untouched ones.
- `envelopes.js`, `records.js`: `checkStorable` in place of `canonical` as a check; validators get a second reading of the text, not a clone per record; field groups worked out once per collection. New exports `checkStorable`, `sameJson`.
- Every written record is still validated.
- At 20,000 entries with the finance manifest, Node, memory backend. Bare `store.change` add: 3.0 s before, 0.26-0.30 s after. The app's `run(addEntry)`: 3.1-3.6 s before, 0.34-0.36 s after, so just over the 0.3 s target. After another tab's write, or with no load first: 0.41-0.47 s.
- An edit that returns an older `schemaVersion` is still written (as before), and that text is not remembered.
- Contract now narrower: `validate` depends only on its record, and the manifest is not altered after `openStore`.
- At re-copy: the app's `KIT_VERSION` constant in `schema.js` must become 0.2.1.

## 2026-12-29: 3A review passed (Sonnet)
No must-fix. Later: refuse an edit that lowers `schemaVersion` on upgraded data; `manifest-contract.md` heading still says 0.2.0.

## 2026-12-29: Slice 3, task 3B-1, kit part (kit 0.3.0)

**Status:** Built and copied into `finance-register/app/kit/` (with the 0.2.1 speed changes, which the app did not yet have). Kit 136 tests pass, app 143 pass. Not reviewed. Not checked in a browser: IndexedDB, storing a real file handle, and clearing a real database (only against a fake factory).

- Copy marker (`copyMarker`, `serializeCopy`, `parse().copy`); `base` and `incoming` on reviews; `undoInfo`; `getDevice`/`setDevice`; `memoryBackend` keeps fake handles; `deleteDatabase`; `change` refuses a lowered `schemaVersion`. Shapes are in `manifest-contract.md`.
- New tests: `tests/device.test.js`. One test in `cache.test.js` pinned the old behaviour (an older version number was written) and now expects the refusal.

Judgment calls:
1. `setLastSaved` refuses a marked copy (`is-copy`).
2. Any marker value counts as a copy; the file is not refused for it.
3. Stored text that already holds a marker (only possible if kit 0.2 kept it as unknown data) is read without it, and dropped at the next write.
4. A replace preview's `incoming` is now the whole file, so `incoming.fileId` still reads; `base` is new beside `current`.
5. `undoInfo` answers `ok` only when `undo` would work.
6. Superseded by the review fix below.

## 2026-12-29: 3B-1 kit, review must-fix (removal)

**Fixed:** `deleteDatabase` checked nothing, so it could erase another tab's later change, and a blocked delete could land on newer work. It is now `deleteDatabase({ backup })`: one transaction that compares the stored text and clears the store. `factory.deleteDatabase` is never called; backend `destroy` and `onBlocked` are gone. `setLastSaved` needs stored data of the same `fileId`; `setDevice` needs stored data to put a value. Limits are under "After a removal" in `manifest-contract.md`.

Kit 139 tests pass, app 143 pass; re-copied, `KIT_VERSION` stays 0.3.0. Not re-reviewed. The reviewer's browser script (headless Chromium, real IndexedDB) shows the refusal, removal under a waiting tab and a same-tick change behaving as described; real file handles are still not checked.

Judgment calls: a stored value that is not text is removed without a backup (it cannot be exported as a file, and `replace` cannot overwrite it); `undefined` (deleting a device value) is always allowed; the empty database is left in place.

## 2026-12-29: lessons from the apps written back (docs only)

`requirements.md` (B7, B8, E7, two lessons), `file-menu-pattern.md` (header tools, ordinary saves, device files), `sync-and-merge.md` (Finance row). No code changed. Finance's `app/kit/` matches `kit/core`; kit tests 139 pass.

Kit gaps reported by Finance, for later:
1. No way to delete an old `lastSaved` text, so copies pile up in the browser.
2. Entries an app adds after `applyMerge` need a second write, which ends undo.
3. A Quick Save with nothing to merge takes about 4 s at 20,000 entries (Node, memory backend).

Not confirmed: a re-review of the `deleteDatabase` fix. Not tried: real file pickers, so app open and save code stays out of the kit.

## Lessons from Finance Register reviews (2026-12-29)
- Added to `requirements.md` section 7 and `file-menu-pattern.md` ("Found in review"). Documentation only; no kit code changed.
- Sources: `finance-register/docs/handoff/review-3b1-3a2-slice2-2026-12-29.md` and `redact-quotes-2026-12-29.md`.
- The kit's Remove fix was reviewed and holds.
- Finance Register's two must-fixes (false "saved" button) were fixed the same day; lessons from the fixes added too.

## Leaving a dataset (owner, 2026-12-29)
- Added start new, open another and remove data to `file-menu-pattern.md` and requirement B9, after Flightlog. Documentation only.
- Finance Register builds it next; move shared code into the kit once tried with real pickers.

## Proposed kit change, from Finance Register's "Leaving a dataset" (2026-12-29)
- `store.replace` with a different `fileId` swaps only the data. The save target and baseline are written in later steps, the old data stays as the undo copy, and old last-synced texts cannot be deleted.
- Wanted: a swap that clears all of the old dataset and writes data, target and baseline in one transaction. Settle before any app offers Undo (an Undo would bring the old dataset back with no target).
- Also: stored data that is not text cannot be replaced, only removed.

## 2026-12-29: `replace` in one step (kit 0.4.0)

`store.replace` also takes `device`, `lastSaved` and `discard` (see `manifest-contract.md`). 144 kit tests pass. Copied into the app. Not reviewed; not checked against real IndexedDB.

## 2026-12-30: kit 0.5.0 (Finance Register slice 9, task 1)

Added, all additive except that undoing back to "no data" now clears the whole store: `change(edit, { saved })` and `asSaved`; union groups and `unionOrder`; the `markWeakened` warning; `edit`, `device`, `lastSaved` and `label` in one step on `applyMerge` and `replace`; undo of an adopt or replace puts back device values and baselines; `setDevice` `fileId` guard and `updateDevice`; `replace` keeps `preUpgrade` and `beforeRepair`; empty `transact` works in IndexedDB; `KIT_VERSION`, `shapeOf`, `tools/vendor.mjs`; restore keeps union items. Contract updated.

181 Node tests pass. `tests/browser.html` against real IndexedDB, headless Chromium 153: 12 of 12 (replace keeping undo and with `discard`, a real file handle put back by undo, undo to empty, empty `transact`, abort). Firefox not run. Not reviewed. **Not vendored into any app.**

Preview of an identical file, 20,000 small records, Node 20, memory backend: 1.4 s (0.4.0 on the same data: 1.45 s); of it merge about 1.0 s, parse 0.05 s; a change 0.12 s. The profile is spread (canonical text about a quarter, `joinRecords`, `groupsOf`, time parsing), with no single cause, so nothing was changed.

`vendor.mjs`'s git branch (commit printed, uncommitted changes refused) is untested: the kit is not under git.

## 2026-12-30: kit 0.6.0 (offline copy and tap-the-version update check)

Taken from Finance Register's version-check work (its commit `5262600`, made while this was being done); see `offline-and-updates.md`. New: `core/update.js`, `ui/updatebox.js`, `offline/sw-template.js`, `offline/sw-stamp.mjs`. `vendor.mjs` now copies three folders flat and `.mjs` too, and refuses two files of one name. Tests ported.

Not tried: the generated worker in a real browser (Finance's original was, in headless Chromium). Not reviewed. Not vendored into any app.

## 2026-12-31: kit 0.7.0 (help screen)

New: `ui/helptext.js`, `ui/helpview.js`, `ui/help-build.mjs`, `docs/help.md`, three test files. `vendor.mjs` unchanged (it copies `ui/` already). Not committed, not reviewed. Finance Register holds hand copies of the three new files beside its 0.5.0 kit; run `vendor.mjs` once this is committed.

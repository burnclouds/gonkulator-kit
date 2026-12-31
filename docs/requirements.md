# Gonkulator Kit: framework requirements

**Date:** 2026-12-29
**Status:** Approved by the owner 2026-12-29, with all five recommendations in section 8. Kit 0.7.0 is built (`kit/`); Finance Register is its first user. Lessons added 2026-12-29.
**Reads with:** `sync-and-merge.md` (the merge and data-safety rules, not repeated here) and `../Gonkulator Kit Handoff & Review.md` (module layout and open risks).

## 1. Purpose

One tested base for small personal apps that keep the owner's records in the owner's own files: Flightlog, Finance Register, Dipstick, the Awana Directors Tool, and later ones. A new app should be mostly a description of its records plus the screens only it needs.

**Not goals:** a server, accounts and passwords, a build step required to run, npm runtime dependencies, or one app that reads another's data. The kit holds no app's data, terms or branding.

## 2. Approach

Extract from code that works rather than design everything first.

1. Build the core as Finance Register's first slice, starting from Flightlog's tested code. Expect real work: Flightlog's merge, undo and save code knows about flights.
2. Adopt it in Dipstick next. It is small, so it shows quickly what is not generic. (Its interim safety fix in `sync-and-merge.md` section 4 comes before anything else.)
3. Move Flightlog and Awana only after two apps run on the kit.

A module joins the kit when a second app needs it. Until then it stays in the app, behind a named hook.

## 3. Baseline: every app gets these

### Data
- **B1** One data file per dataset, plain JSON, readable without the app, with `app`, `fileId` and `schemaVersion`.
- **B2** The device copy is stored at every change. The file is the portable copy.
- **B3** Every record has a stable ID and a change time. Deleting leaves a mark.
- **B4** Never drop or rewrite a value silently. Anything capped, rounded, skipped or replaced is named before the user confirms.
- **B5** Keep what the user typed. Matching, renaming and totals are worked out from it, not written over it.
- **B6** Unknown is not zero. A blank that changes a result is shown as unknown or warned about.
- **B7** Imported files may be malformed (owner, 2026-12-29). Try the standard reading first. Repair only when exactly one reading fits a recognised header, and say what was repaired; otherwise refuse. A file refused under its own delimiter is not retried under another. First use: Finance Register bank import (Slice 5); notes in `finance-register/docs/handoff/redact-quotes-2026-12-29.md`.
- **B9** Every app can start new, open a different file in place of the current data, and remove its data from the browser (`file-menu-pattern.md`, "Leaving a dataset"; owner, 2026-12-29).
- **B8** A merge can break a rule that entry enforces (two accounts with one name). The app checks such rules after each merge and names what it finds.

### Saving and sync
- **S1** **Quick Save** in the header; open, save as, save a copy and the choice of destination in the File menu (`file-menu-pattern.md`). Device file or Google Drive (`drive.file` scope, write only if unchanged since read).
- **S2** The Save button shows saved, unsaved, saving and just saved. A chip gives the unsaved count and opens the list.
- **S3** "Saved" is tracked per destination. "All changes saved" must be true of the place Save goes.
- **S4** The unsaved list shows before and after, with Undo per change. Where undo could break another copy (a new record another device may already use), there is no Undo and the list says why.
- **S5** A reminder after many changes or a long time, and an offline notice.
- **S6** Two tabs on one device never silently overwrite each other.

### Entry
- **E1** Type-to-search for every list that can grow, matching any part, with "New…" in place.
- **E2** Autofill from history: recent values first, shown as a suggestion, never replacing what was typed.
- **E3** The fields needed for a routine entry come first. The rest are folded away.
- **E4** A half-typed form survives a reload, another tab and an app update.
- **E5** **Aliases.** Several names count as one record (renamed airport, one person typed two ways, payee, vehicle). The match is stored as its own record, can be undone, and travels with the data.
- **E6** Every list of records has a visible way to add one, not only from inside an entry form.
- **E7** Typing during a write is not lost. Writes queue, and a failed entry stays in view until put back or discarded.

### Screens and analytics
- **U1** Phone first: works at 320 px, large touch targets, numeric keyboards, light and dark.
- **U2** Header and File menu as in `file-menu-pattern.md`.
- **U3** Tables sort and filter on every column, with number ranges, and one reset for all.
- **U3a** Filters, sort, search and place in a list stay until the user clears them or opens different data. Viewing, editing, saving, cancelling or deleting a record and going back must not drop them. A record outside the current filter after an edit is said to be so. Each filtered screen is tested: filter, open a record, go back.
- **U4** Every figure and bar opens the records behind it: year, month, entry. Its headline matches what was tapped, and totals add up.
- **U5** Patterns over time: busiest or costliest month, week and day; this year against the same date last year; trends. Week start is a setting (Sunday for current apps). Partial years are listed but left out of averages.
- **U6** Pop-up tools keep their entries until cleared.

### Platform and safety
- **P1** Plain HTML, CSS and ES modules, relative paths, served by any static host.
- **P2** Works offline. An update waits for **Update ready** and never loses typed work. Tapping the version line checks for one (`offline-and-updates.md`).
- **P3** Text from the user or a file reaches the page only as text, never as markup. Strict content security policy, no outside requests except chosen sync.
- **P4** Storage, cache and channel names are per app and folder; an app removes only its own.
- **P5** No real data in the code, tests, samples or repository. A names check runs before every push.
- **P6** A retired address or version redirects, and never deletes what is stored on the device.
- **P7** Help inside the app, written as features are built.

### Working method
- **W1** Tests with `node --test` on invented data, including a fake Drive.
- **W2** `AGENTS.md`, `CLAUDE.md`, a task inbox and one handoff file per task.
- **W3** Design and coordination in the main session; a smaller model implements; a stronger one reviews data safety and anything that could show a wrong number. Commit, push and publish only on the owner's word.

## 4. Hooks: designed for, built when needed

| Hook | What the app supplies | First users |
|---|---|---|
| Value types | Money in whole cents; hours, miles; rounding and display | Finance, Dipstick |
| Child lines | Parts that must add up to the parent (splits) | Finance |
| Linked records | One record seen from two sides (transfer) | Finance |
| Status from history | A rule returning ok, due, expired or unknown, with its reason | Flightlog currency, bills due, oil due |
| Recurring and due queue | Schedule, then accept, edit or skip | Finance, Dipstick |
| Importers and exporters | Column map, coercion, duplicate keys; list of values a destination cannot hold | Flightlog, Finance |
| Calculators | Inputs, formulas, warnings | Flightlog, Finance |
| Printed forms | Layout and figures | Flightlog, Awana |
| Attachments | Files or reports tied to a record | Dipstick lab reports |
| Closed or archived records | Hidden from entry, kept in history | Finance |
| Reference list | A built-in public list to pick new records from | Flightlog airports |
| Automatic save | When to save unasked, and what to do with a clash nobody can be asked about | Awana |
| Shared use | Several people on one file, conflict review, who entered it | Awana, Finance |
| Outside service | A third-party connection with its own sign-in | Awana roster service |
| Encryption, Nextcloud | Inactive stubs until a later phase | Finance |

## 5. What an app declares

One manifest. Exact types belong in `manifest-contract.md`.

- `appId`, name, `schemaVersion` and upgrade steps
- Collections: fields and types, required ones, field groups for merge
- References between collections, and which records keep others alive
- Alias rules: which collections can be matched or renamed
- Search and autofill: what history suggests for which field
- Duplicate keys for imports
- Summaries: measures, groupings, date field
- Status rules, tools, importers and exporters
- Pages, and File menu items of its own

## 6. Apps against the hooks

| | Flightlog | Finance Register | Dipstick | Awana |
|---|---|---|---|---|
| State | In use | Designed | Single page in use | In use |
| Main record | Flight | Entry | Event | Night, person |
| Things named | Aircraft, airports, people | Accounts, categories, payees | Units | People, rooms, teams |
| Status from history | Currency | Bills, budget | Oil and sample due | Awards, attendance |
| Distinctive | FAA totals and forms | Splits, transfers, reconcile | Lab results, wear rate | Roster service, slides, shared editing |

The Awana column comes from reading parts of `database/dev/app/`, not all of it. Confirm it with that project before relying on it.

## 7. Lessons to build in from the start

Each came from a fault found in review or use.

- A save indicator that ignores the destination can say "saved" when Drive does not have the change.
- A name match or alias edited on two devices needs the same merge treatment as any record.
- Undoing an added record can orphan another device's entries.
- A filter or pop-up kept open can show records that have since been removed.
- Retyping a value carried from one tool to another, or changing its unit setting, must convert it or ask, never relabel it.
- Filters that drop when a record is viewed or edited make the user set them again every time (reported in Flightlog).
- A check that pages load is not a check that links can be tapped.
- A browser may refuse a file picker or sign-in window opened after an `await` in the click: call it first.
- A device still running an older cached version may ignore or drop newly stored data. Try each new stored item against the released version.
- Text or numbers that only look right on a desktop fail at phone width.
- A confirmation that shows a figure (a balance when closing an account) must pass that figure with the action and ask again if it has changed.
- Testing a helper is not testing its use: removing the screen's call to a fix left every test green. Test the call site and that a notice is actually shown.
- Scroll position must survive leaving by navigation too, not only edit and cancel.
- Compare names with one folding rule everywhere. Two rules let "A  B" and "A B" pass as two accounts and then fail to match as a transfer.
- A button that cannot act while a save is queued must say so or queue the action.
- State kept by ID (a failure reason) must be cleared when the item goes, or the ID never reused.
- Imports (see B7): count repairs for the chosen delimiter only, test that a clean file reports none, and keep the source's text as written.
- Tests written after the code missed false "saved" states. Write save and import tests first, from the failure cases.
- With hash routing, record scroll as it happens and only while the address matches the screen: a `#` link jumps to the top before `hashchange` fires.
- Check a test by breaking the guard it covers. A spy installed after start-up passed without testing anything.
- A test DOM stub can hide a crash (`NodeList` has no `map`): check each new window in a real browser.
- Git ignoring a private folder does not stop a sync client uploading it. Keep real exports outside synced folders.

## 8. Decisions (owner, 2026-12-29)

1. **Approach:** extract the kit while Finance Register is built. Do not finish the kit first.
2. **Sharing:** the kit is copied into each app, with a version stamp and a test that it was not edited.
3. **Models:** the kit ships the Claude split (W3). Each app may override it.
4. **Minify:** no. Awana keeps its own pinned tool.
5. **Web origin:** apps on one origin count as able to read each other's data. Money data gets its own origin.

## 9. Still to write

`app-adoption-guide.md` (needed before Dipstick adopts the kit). The merge truth table is in `sync-and-merge.md`.

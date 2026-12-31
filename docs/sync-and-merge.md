# Gonkulator Kit: merge and data safety

**Date:** 2026-12-29
**Status:** Approved by the owner 2026-12-29. These rules apply to every app and the kit.

## 1. The rule (every app and the kit)

**Opening, importing, restoring or syncing never overwrites data without a warning.** It merges, and shows what will change first.

1. Every app has a merge. It is the default for **Open** and for Drive sync.
2. Order for Open, Import and sync: read the whole input, validate it, check its identity, merge in memory, show a review, then commit in one transaction. Cancel or any failure changes nothing.
3. The review names what will be added, changed, removed, restored, skipped and in conflict. With nothing to change, say so.
4. **Replace** is a separate, named action. It states what will be lost, downloads a backup first, and asks for confirmation. Copies on other devices can bring replaced records back at their next merge; the warning says so.
5. **Restore** from an older backup is not a plain merge, which would keep the newer data and deletions. Compare the backup with the current data and let the user bring back selected records, which get new change times; or use Replace.
6. **Import** (CSV, bank files) only adds or updates rows the user accepted in a staging preview.
7. **Save** and sync re-check the destination. If it changed since it was read, merge and review before writing.
8. Stored data that cannot be read is never replaced by a blank or sample. Open read-only, keep the raw text, offer it as a download.
9. A failed data upgrade leaves the stored data as it was.
10. Before applying a merge or replace, keep a copy of the earlier data on the device so it can be undone. The exception is a replace the user asked to be for good (Start new, Open another): it keeps nothing, and says so before confirming.
11. A save destination is always merge-previewed before it is written, even if it looks unchanged.
12. A download is not proof of a save: the user confirms it, and it is never a merge baseline.
13. Opening a file does not move an existing save destination without asking.
14. Where the browser empties a picked file, warn before the picker.
15. Removing data is refused if it changed since the backup copy.

Screen details for 11 to 15 are in `file-menu-pattern.md`.

## 2. File identity

Every data file carries `app`, `fileId` (random, set when the data is created) and `schemaVersion`.

- A blank app adopts the file's identity.
- A different `app` or `fileId` is not merged. Name both and offer Cancel or Replace (rule 4).
- A newer `schemaVersion` is refused.
- A file from before identities existed: ask the user whether it is the same data.

## 3. Merge contract

An app's manifest lists its collections and, for each, its **field groups**. A group has one change time.

| Case | Result |
|---|---|
| Record in one copy only | Kept |
| Group differs, one change time is newer | Newer group wins |
| Same change time, different content | Conflict: the user chooses, and the choice gets a new change time |
| Deleted in one, unchanged since in the other | Stays deleted |
| Any group changed after the deletion | Record returns, reported as restored |
| Change time equals deletion time | Deletion wins |
| Deleted record still referenced by a live one | Treated as live, and reported |
| Same ID twice in one collection | File refused |

- A record is live if it has no `deletedAt`, any group's change time is later than it, or a live record references it. This is computed, and no change time is altered. Merged `deletedAt` is the later of the two.
- A manifest may mark a minor group as not reviving (for example a bank ID or row order): a change to it never restores a deleted record. The main group always revives.
- A deletion mark keeps the record's full contents.
- Conflict choices and their new change times are fixed at review. Applying checks that the stored data is still what was reviewed.
- A new change time is the later of now and the old time plus 1 ms, so a slow clock cannot lose an edit. A deletion time follows the record's latest group time the same way.
- Times more than 24 hours ahead are flagged in the review.
- Fields that must agree (an amount and its parts) belong to one group.
- Merging is the same in either order, and repeating it changes nothing. Tests check both.
- File-level settings are records too: merged by change time and shown in the review.

### Marks (owner, 2026-12-29)
A mark such as "reconciled" vouches for the record as it was when marked, so it is judged after the rest of the record has merged.

- The mark is in its own field group and stores a fingerprint of the fields it covers.
- If the merged fields differ from that fingerprint, a reconciled mark no longer holds: it reads as cleared, and the review says so.
- This is computed; no stored value or time is rewritten.
- A field that fixes what a record is (such as `type`) never changes. The app deletes the record and creates a new one.
- If two copies of one record still differ in such a field, the user chooses a whole version. The record keeps a fingerprint of the version passed over (`notTaken`), so the same question is not asked at every sync.

## 4. Where each app stands (code read 2026-12-29, before rules 11 to 15)

No app has been checked against rules 11 to 15.

| App | Merge | Gap |
|---|---|---|
| Finance Register | Merge, data layer, Open, Save, Undo, Restore, Replace and Remove screens built (2026-12-29 and 30); on kit 0.4.0 | Moving to 0.5.0. Real file pickers and real Google untried |
| Flightlog | Open merges and shows a review | Opening a file replaces the device's options with the file's, and the review does not list that |
| Awana Directors Tool | Merge screen and Drive merge | Open replaces the loaded data. It asks only when there are unsaved changes, and offers no merge there. Old-master import is similar |
| Dipstick | **None** | Interim fix done 2026-12-29 (warns and backs up); full merge not built |
| Kit | Built (`kit/core`, 0.5.0) | Sections 1 to 3 are the requirement |

The Awana entry assumes `database/dev/app/` is the current app.

### Dipstick (fix first)
- **Import JSON** replaces all data with no warning, after checking only that `units` and `events` exist.
- If stored data cannot be read, the app loads the sample data. The next save writes over the unreadable data.
- **Interim fix:** before import, download the current data and confirm; when stored data is unreadable, stop saving and offer the raw text.
- **Full fix:** records have IDs but no change times or deletion marks. Add them. For files without them, ask about each differing record, and never treat a missing record as deleted.

### Flightlog
List option changes in the review.

### Awana Directors Tool
When a data file is opened over loaded data that differs, offer **Merge**, **Replace** and **Cancel**. Changes follow that repository's own workflow.

## 5. Order of work

1. Dipstick interim fix.
2. Kit `merge`, `envelopes` and `store`, built for Finance Register Slice 1.
3. Other apps adopt the kit merge one at a time, with their own data conversion. Flightlog last: it stores `updated` times and a separate `deleted` list with special marks.

Apps use a copy of the kit in `app/kit/`, stamped with `KIT_VERSION` and a content hash. A test fails if the copy was edited.

## 6. Corrections to the v2 handoff

- **Storage belongs to the origin, not the path.** Apps under one `<user>.github.io` can read each other's IndexedDB, localStorage and caches. Name databases, keys, caches and channels per app and folder, and delete only your own caches. That stops collisions only; privacy between apps needs separate origins.
- **GitHub Pages:** publishing from a private repository needs a paid plan, and the published site is normally public.
- **Security policy:** start from Flightlog's (`app/index.html`), which lists Google's script, connect and frame sources and sets `base-uri 'none'` and `form-action 'none'`.
- **CSV formula escaping** applies to text columns only, so negative amounts are not altered.
- **Minification** (owner's choice, open): it conflicts with "zero dependencies". If kept, use a pinned tool, as the Awana app does with Terser, and not a hand-written one.
- **Colour contrast** cannot be checked until colour values exist.

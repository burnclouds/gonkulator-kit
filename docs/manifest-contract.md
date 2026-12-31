# Manifest and kit core contract (kit 0.7.0)

Merge rules are in `sync-and-merge.md`. This file gives the shapes. Modules are in `kit/core/`: `merge.js`, `envelopes.js`, `store.js`, with `records.js` (shared) and `backends.js` (storage). The offline copy and update check are in `offline-and-updates.md`.

## Data file

```js
{ app, fileId, schemaVersion, kitVersion?, <collection>: [record], <singleton>: {…} }
```

- **Record:** `id` (non-empty string), `updatedAt`, optional `createdAt`, `deletedAt` and `notTaken` (list of fingerprints, written by the kit), the app's fields.
- **Times:** ISO with a zone, such as `2026-01-01T00:00:00.000Z`. `deletedAt: null` is refused; leave it out.
- **Singleton:** like a record with no `id` and no `deletedAt`. An unedited one has `updatedAt` `1970-01-01T00:00:00.000Z`.
- Unknown fields and unknown top-level keys survive a read. A merge does not mix a group: it takes each group whole from one copy, so an unknown field (part of the `default` group) goes with whichever copy that group is taken from (see Shape and version).
- `copyMarker` is reserved (no collection or singleton may take the name). It marks a text as a saved copy and is no part of the data.

## Copy marker

`serializeCopy(data, { at? })` writes the data with `copyMarker: { at }`; `serialize` never writes it. `parse` takes it out and returns it beside the data as `copy` (`null` for an unmarked text). Any value there counts as marked; one that is not an object reads as `{}`. So it is never stored, merged, compared or carried by replace or restore. Merge and replace previews give it as `copy`, and `setLastSaved` refuses a marked text (`is-copy`). `exportText` and the backup that `replace` checks are the stored text as it is.

## Manifest

```js
{
  app: 'my-app',               // string; requirements.md calls this appId
  schemaVersion: 1,            // integer >= 1
  collections: {
    name: {
      groups: {                                                         // optional
        side: {
          time: 'sideUpdatedAt',
          fields: ['mark', 'basis', 'b'],
          revives: true,                                                // optional
          union: false,                                                 // optional, see Union groups
          mark: {                                                       // optional
            field: 'mark', basis: 'basis', covers: 'main',
            strong: 'reconciled', fallback: 'cleared', empty: 'unreconciled',
          },
        },
      },
      immutable: ['type'],                                              // optional
      validate: record => ['message'],                                  // optional
    },
  },
  singletons: { settings: { groups?, validate? } },                     // optional
  references: [{ from: 'name', to: 'other', ids: record => [id] }],     // optional
  warn: ({ collection, base, incoming, merged }) => ['message' | { message }],  // optional
  upgrades: { 1: data => data },  // from version n to n + 1
}
```

- Every field not named in a group, unknown ones included, is in the `default` group, timed by `updatedAt`.
- A group needs a `fields` list, and its time field on any record that has one of its fields.
- `union` (boolean): see Union groups.
- `revives` (boolean, default `true`): `false` marks a minor group, such as a bank ID or row order. A change to it merges as usual but never restores a deleted record. The `default` group always revives. Because `change` refuses an edit that leaves a record deleted, it also refuses a minor-group edit of a deleted record.
- `default` and `*` are not group names, nor is `main`.
- `id`, `createdAt`, `updatedAt`, `deletedAt` and `notTaken` are the kit's: a group or `immutable` cannot name them.
- A collection that is `null` or not a list is damage and is refused. One that is left out reads as empty, with a `missingCollection` warning.
- A record referenced by a live record is live. `ids` may return `undefined` entries. An ID kept inside another ID needs an `ids` function that reads it.
- `warn` runs for records that both copies hold differently. It gets copies with stored values, so ask `effectiveMark` whether something is reconciled.
- `validate` also runs inside `merge`. If both copies pass and the mixed record fails, it becomes a whole-record conflict.
- `validate` must accept a group's time field with none of its fields: `editRecord` and a whole-record choice leave one, for example on a record changed to a kind without that group.
- `validate` must depend only on the record it is given. The store does not check the same stored text twice (see below).
- The manifest must not be altered after `openStore`.
- Other manifest keys are ignored.

## Shape and version

- **Any new collection, group, mark coverage or union option raises `schemaVersion`,** with an upgrade step, so that an older copy of the app refuses the file (`newer-version`) instead of damaging it. Without that, an older copy takes a whole `default` group over a newer field, reads a mark over an unknown field as broken, and treats an unknown collection as one value to choose.
- `shapeOf(manifest)` is a fingerprint of the collections, groups (fields, time, `revives`, `union`, `mark`), immutable fields, singletons and reference ends. Functions and `schemaVersion` are not in it. **Pin `SCHEMA_VERSION` and `shapeOf(manifest)` together in an app test**, so that a change of shape cannot pass unnoticed.
- Moving a field into a new group needs an upgrade that stamps the group's time.
- **Upgrades are deterministic and work one record at a time:** no clock, no random value, nothing that depends on which other records are there. Two devices upgrade their copies separately and then merge; anything else gives two records or a false conflict. A step that makes an ID gives two records.
- A step is never edited once shipped. It runs before the file's form is checked, so it must pass over what is not a list or not an object and leave the refusal to the kit.
- A merge that changes nothing leaves the stored text as it was, in the old version. When `load` gives `upgradedFrom`, save `serialize(data)`, not `exportText`, or old text can be written over a newer file. The `backup` of `replace` and `deleteDatabase` is still the stored text.
- A data file's `kitVersion` is the kit that made the file. It is not advanced.

## Union groups

`union: true` makes a group of exactly one field, a list, with no `mark`. Items are added and never edited.

- Lists alike are kept as they are. Otherwise the result is the distinct items of both, told apart and **sorted by canonical text**, which makes any number of copies agree in any order.
- `unionOrder(list)` (from `merge.js`) gives that order. Store every new list in it, or a merge with an older copy of the list reorders it and reports a change.
- The time is the later one. Never a conflict, never in `skipped`.
- A whole-record choice takes the union too, and so does a restore: **a merge or restore cannot take an item out** of a record both copies have. An item taken out of one copy returns from the other.

## Public helpers of records.js

`KIT_VERSION`, `COPY_MARKER`, `RESERVED_TOP`, `DataError`, `isPlain`, `canonical`, `sameJson`, `compare`, `fingerprint`, `isTime`, `ms`, `nextTime`, `specOf`, `groupsOf`, `groupValues`, `knownKeys`, `shapeOf`, `checkManifest`, `checkShape`, `normalize`, `isBlank`. `checkStorable` and `recordProblem` are for the kit's own use.

## Marks

A mark vouches for the fields of the group in `covers` (`'main'` is the default group) as they were when it was set. `setMark` stores their fingerprint in `basis`. `strong` holds only while the fingerprint matches; otherwise, or with no basis, it reads as `fallback`. Other values read as stored, and a missing one as `empty`.

- The fingerprint is **part of the file format**: FNV-1a 64 over the UTF-16 code units of the canonical JSON (keys sorted), as 16 hex digits. A test pins it. Changing it, or `canonical`, makes every mark stale.
- Nothing stored is rewritten. **Always read a mark with `effectiveMark`**, in balances, reconcile and warnings. The stored value can say `reconciled` when it no longer holds.
- `validate` sees stored values, so it must accept a stale `reconciled`.
- Set marks only with `setMark`, after the covered fields have their final values.
- A change to the set of covered fields, in an upgrade, makes every mark stale.

## Immutable fields

`change` refuses to alter them (delete the record and create another). Two copies of one ID that differ in one are a whole-record conflict (`group: '*'`). The choice adds a fingerprint of the version not taken to `notTaken` on the record, so that the same version is not asked about again. An edited version of it is.

## merge.js

| Function | Returns |
|---|---|
| `merge(base, incoming, manifest, { now?, choices? })` | `{ result, report }`. Inputs unchanged. Throws `DataError` (`bad-manifest`, `malformed`, `invalid-record`, `duplicate-id`, `wrong-app`, `wrong-version`, `different-file`, `unknown-choice`) |
| `liveIds(data, manifest)` | `Map<collection, Set<id>>`. Use this, not `deletedAt`, to decide what to show |
| `editRecord(record, changes, spec, now)` | New record; changed groups get new times, so a real change also restores a deleted record. `undefined` removes a field |
| `restoreRecord(record, spec, now)` | New record with a later `updatedAt`: reverses a deletion, contents unchanged |
| `putRecord(record, changes, spec, now)` | `editRecord` that always leaves the record live, even with the same values. Use it when the user enters a value over a deleted record |
| `selfLive(record, spec)` | Whether the record is live by its own times in reviving groups, references aside |
| `effectiveMark(record, spec, group)` | What the group's mark reads as |
| `setMark(record, spec, group, value, now)` | New record with the mark, its basis and a new group time |
| `marksInvalidated(record, copies, spec, { newlySet? })` | `[{ group, field, stored, reads }]` |
| `deleteRecord(record, spec, now)` | New record with `deletedAt` after all group times |
| `asSaved(next, savedRecord, spec)` | For an undo that takes back part of a record: each group holding the saved values gets the saved time, or none. `next` itself when the two `deletedAt` differ or there is no saved record |
| `unionOrder(list)` | The distinct items, sorted by canonical text |
| `unresolved(report)` | Conflicts with `choice === null` |

`spec` is `manifest.collections[name]`. `choices` is `{ [conflict.key]: 'base' | 'incoming' }` and needs `now`. Without `now` there are no future-time warnings.

**Report** (told from `base`):

- `added`, `changed`, `removed`, `restored`: `{ collection, id, before?, after }`. `id` is `null` for singletons and unknown top-level data. `added` and `changed` records carry `live`; `restored` carries `reason: 'edited' | 'referenced'`.
- `skipped`: `{ collection, id, group, kept, incoming, times: { kept, incoming } }`: older values of the other copy that differ and are not taken. With `group: '*'` the whole incoming record was passed over by an earlier choice; `times` are each record's latest group time. This includes ordinary local edits that the other copy has not had yet, which merge cannot tell from a lost concurrent edit, so word it neutrally.
- `conflicts`: `{ key, collection, id, group, choice, base, incoming }`; `base` and `incoming` are that group's fields. With `group: '*'` they are the whole records, with `errors` saying why the mix is invalid. The chosen record is taken whole and every group of it is timed again. Until then the one changed last is shown. A `*` choice picks contents, not deletion: the record stays live if either copy changed it after the deletion, whichever is chosen.
- `warnings`: `{ type, collection, id, … }`, type `referencedDeleted`, `deadConflict` (both versions), `future` (`field`, `time`), `app` (`message`), `missingReference` (`target`, `targetId`; a live record points at one that is not there), `markInvalidated` (`group`, `field`, `stored`, `reads`; live records), `missingCollection` (`collection`, `copy: 'stored' | 'incoming'`; from the store), `fieldsRemoved` (`fields`, restore only), `markWeakened` (`group`, `field`, `from: 'base' | 'incoming'`, `was`, `reads`).
- `markWeakened`: a live merged record that both copies hold differently, where the live copy named by `from` reads strong and the merged **stored** value is not the strong one, because a later mark won. A stored strong value that no longer holds is `markInvalidated` instead. An ordinary unmark, not yet in the other copy, raises it too: an app that wants silence there compares with its last synced copy.

**Times of a choice:** a choice on a record that stands by itself is timed "now" (and after the old and deletion times). A choice on a deleted record, or one kept only by a reference, is timed the old time + 1 ms so that it stays deleted. Such a choice beats the tied copy only: any later edit elsewhere, even one made before the choice, wins over it.

## envelopes.js

| Function | Returns |
|---|---|
| `createEnvelope(manifest, { fileId?, kitVersion? })` | A blank data file |
| `parse(text, manifest, { assumeIdentity? })` | `{ ok: true, data, copy, upgradedFrom, warnings }` or `{ ok: false, code, message, errors? }` |
| `serialize(data)` | JSON text; throws on values JSON would change |
| `serializeCopy(data, { at? })` | The same, marked as a copy |
| `checkIdentity(base, incoming, manifest)` | `'same' \| 'adopt' \| 'wrong-app' \| 'different-file'` |
| `validate(data, manifest)` | `[{ collection, id, message }]` |

`parse` codes: `malformed`, `wrong-app`, `no-identity`, `newer-version`, `missing-upgrade`, `upgrade-failed`, `duplicate-id`, `invalid-record`. `assumeIdentity` is `{ app, fileId }`, used only after the user says it is the same data.

## store.js

`openStore({ manifest, backend?, now? })` returns the store. The default backend is `indexedDBBackend({ app })`; `memoryBackend(initial)` is for tests. A backend has `get(key)` and an atomic `transact(keys, work)`; `work` may return `clear: true` to delete everything held before its writes. Every method is async except `chooseConflicts`. Refusals are `{ ok: false, code, message }`; backend failures reject.

| Method | Returns |
|---|---|
| `load()` | `{ state: 'empty' }`, `{ state: 'ready', data, upgradedFrom, warnings }` or `{ state: 'readonly', code, message, raw }` |
| `exportText()` | `{ ok, text }`, the stored text as it is |
| `create(data)` | `{ ok }`; only when nothing is stored. Code `missing-collection` |
| `change(edit, { saved? })` | See Taking a change back. `{ ok, written, warnings? }`, `warnings` of type `markInvalidated`; `written: false` if nothing differs. Refuses (`bad-edit`) a removed record, a change without a later time, a change that leaves a record deleted, a changed identity, a lowered `schemaVersion`, `createdAt`, `notTaken` or immutable field. Refuses invalid data; a thrown `edit` rejects |
| `previewMerge(text, { assumeIdentity? })` | A review; writes nothing |
| `chooseConflicts(review, choices)` | A new review; choice times are fixed now. Codes `unknown-review`, `unknown-choice`. A choice can bring up new conflicts, so repeat until none are open |
| `applyMerge(review, { edit?, device?, lastSaved?, label? })` | `{ ok, written }`; one transaction, see Writing in one step. Codes `unknown-review`, `unresolved-conflicts`, `invalid-result`, `changed`, `bad-key`, `is-copy`, `different-file`, `bad-edit` and those of `parse` |
| `undo()` | `{ ok }`; one level, see Undo; codes `nothing-to-undo`, `changed` |
| `undoInfo()` | `{ ok: true, kind, at, label? }` when `undo` would work now, else `{ ok: false, code, message }` with its codes; `changed` also has `kind` and `at`. `kind` is `'merge'`, `'adopt'`, `'restore'` or `'replace'`; `kind` and `at` are `null` for an undo kept by kit 0.2 |
| `previewReplace(text, { assumeIdentity? })` | What a replace would lose or change; writes nothing. Any `fileId`, same app |
| `replace(review, { backup, edit?, device?, lastSaved?, label?, discard? })` | `{ ok }`; commits that preview. `backup` must equal the stored text. `edit` and `label` as in `applyMerge`, on the incoming data. In the same transaction: `device` `{key: value}` under the device prefix (handles allowed; `undefined` deletes) and `lastSaved` `[{destination, text}]`, exact text, each parsing, unmarked and of the incoming `fileId`. `discard: true` (only the boolean, never inferred from `fileId`) first clears everything the store holds and keeps no undo copy; without it, the undo copy is kept, with `preUpgrade` and `beforeRepair` as `change` keeps them, and other keys stay. Any refusal writes nothing. Codes `unknown-review`, `changed`, `backup-required`, `bad-key`, `is-copy`, `different-file` and those of `parse` |
| `compareBackup(text)` | `{ ok, differences: [{ collection, id, current, backup, currentLive, backupLive }] }` |
| `previewRestore(text, [{ collection, id }])` | A review; codes `not-in-backup`, `deleted-in-backup`, `duplicate-selection`. Its `bringAlong: [{ collection, id }]` lists referenced records of the backup that could be selected too. Commit with `applyMerge` |
| `setLastSaved(destination, text)` / `getLastSaved(destination, fileId)` | `{ ok }` / `{ text, at }` or `null`; codes `is-copy`, `empty` (no data stored), `different-file` (the stored data has another `fileId`, or none that can be read) |
| `setCalculatorState(state)` / `getCalculatorState()` | Device only, never in the data file |
| `setDevice(key, value, { fileId? })` / `getDevice(key)` | Device only. `{ ok }` / the value or `null`. Any value IndexedDB can hold, a file handle included; `undefined` deletes. Putting a value where no data is stored is refused (`empty`). With `fileId`, refused (`different-file`) when other data is stored, deleting included. A key that is not a non-empty string: `bad-key` / rejects |
| `updateDevice(key, fn, { fileId? })` | `{ ok }`. Reads and writes in one transaction: `fn` is synchronous, gets the value or `null`, returns the new one; `undefined` deletes. The same refusals as `setDevice`; an async `fn` is `bad-edit`. It is not a lock across transactions |
| `deleteDatabase({ backup })` | `{ ok }` once everything this store holds is deleted: data, undo, `preUpgrade`, `beforeRepair`, baselines, calculator state and device values. `backup` must equal the stored text, else `backup-required`; with no data, or a stored value that is not text, none is needed. One transaction; the empty database stays |

**Read-only:** when the stored text cannot be read, `load` gives `{ state: 'readonly', code, message, raw }`, and `change` and every preview but `previewReplace` refuse with `{ code: 'read-only', reason: <that code>, message, raw }`. Offer `raw` as a file.

**Taking a change back:** `change(edit, { saved })`, where `saved` is parsed data with the stored data's `app`, `fileId` and `schemaVersion` and every collection present, as `parse` gives it (anything else is refused, `bad-saved`, and `edit` is not called). The edit may then also, record by record:
- leave out a record that `saved` does not have;
- put a group to values **and** time that both equal those in `saved`, though the time goes back;
- give a record the `deletedAt` that `saved` has, absent included. The rule against leaving a record deleted is then skipped for that record.

`createdAt`, `notTaken`, immutable fields and top-level keys keep their rules. References to a removed record are the app's to check.

**Writing in one step:** `edit` in `applyMerge` and `replace` is synchronous, gets a copy of the merged or incoming data, and returns new data or `null` (nothing to add). The result passes the `change` rules and the file check. `device` is `{key: value}` (`undefined` deletes); `lastSaved` is `[{destination, text}]`, checked against the resulting `fileId`. Any refusal or failed write writes nothing. In `applyMerge`, "unchanged" is judged after `edit`: `device` and `lastSaved` are then still written, `written` is `false`, no undo record is made and an earlier one is left as it is. `replace` always writes.

**Undo** puts back the data the last `applyMerge` or `replace` wrote over. Where there was no data before, it clears **everything** the store holds (calculator state and device values included). For an `adopt` or a `replace` it also puts back the earlier values of the `device` and `lastSaved` keys written in that step; after a `merge` or `restore` they stay, since a file still holds what was read from it. It does not reverse device values written by other calls, and there is one level. An app's own "undone" means "as if never done": a file or copy that already holds the undone version brings it back at the next merge, and the review shows it. One limit: after opening over a blank register, then saving elsewhere, then Undo, that new destination's last synced text stays until the data is removed.

**Speed:** `load` and `change` remember the last stored text that passed every check. While the stored text is exactly that text, it is not checked again; any other text is read and checked in full, and everything `change` writes is checked in full every time. Callers always get their own copy. Old or short data is never remembered.

**After a discarding replace:** the old data, undo copy, `preUpgrade`, `beforeRepair`, baselines, calculator state and device values are all gone. A late `setDevice` from another tab is still accepted, so the app should hold one lock around saving and replacing. With `{ fileId }`, `setDevice` and `updateDevice` refuse that late write (`different-file`) when the data now stored is another.

**After a removal:** the check and the deletion are one transaction, so a write from another tab either comes first (and the removal is refused) or finds no data: `change`, `applyMerge` and `replace` of an older review, `setLastSaved` and `setDevice` then write nothing. The exceptions: `create` and a merge reviewed on an empty store start new data, as asked; `setCalculatorState` is not guarded, so it must not be given file text. Once new data exists, a late `setDevice` from a tab that has not noticed the removal is accepted (a `setLastSaved` only if the `fileId` matches), so the app should hold one lock around each save and around removal, and reload other tabs. With `{ fileId }`, `setDevice` and `updateDevice` refuse that late write (`different-file`) when the data now stored is another.

**Review:** `{ ok, kind: 'merge' | 'adopt' | 'restore', result, report, errors, nothingToChange, warnings, base, incoming, copy }`, plus `bringAlong` for a restore. It is a copy for display: changing it does not change what is written. `base` and `incoming` are what was merged, so an app's checks need not read the data again: `base` is the stored data (a blank envelope for an empty store), `incoming` the file as read. For a restore, `incoming` is not the backup file but the current data with the selected records filed in. `nothingToChange` is true only with no change, conflict, skipped item or warning; `applyMerge` returns `written: false` whenever the data would be the same, whatever it says.

**Replace preview:** `{ ok, kind: 'replace', unreadable, current: { fileId } | null, base, incoming, copy, currentOnly, differing, incomingOnly, unknown, warnings }`. The first three hold `{ collection, id, current?, incoming? }`; `unknown` holds `{ key, current, incoming }`. `base` is the whole stored data (`null` if there is none or it cannot be read) and `incoming` the whole file. With unreadable stored data the lists are empty: say so, and offer the raw text.

`preUpgrade` and `beforeRepair` have no method that reads them back yet.

`tools/vendor.mjs <app/kit folder> [--force]` copies the `.js` and `.mjs` files of `kit/core`, `kit/ui` and `kit/offline`, and `KIT_VERSION`, flat into one folder of an app and writes `KIT_HASH`. It refuses two files of one name. It refuses when `KIT_VERSION` and `records.js` differ, when the target's files do not match its `KIT_HASH` (unless `--force`, which overwrites the kit's files and deletes nothing), and, if the kit is a git repository, when it has uncommitted changes.

Stored keys: `data`, `undo`, `preUpgrade`, `beforeRepair` (stored text that lacked a collection, kept when first written over), `lastSaved:…`, `calculatorState`, `device:…`. The `undo` value is `{ before, after, kind, at, label?, was? }`; `was` holds earlier device and `lastSaved` values, `before` is absent where there was no data. `memoryBackend` keeps fake handles (objects with methods) in `device:` values and `undo` by reference; anything else is cloned as IndexedDB would. Database: `gonkulator:<app>:<folder>`.

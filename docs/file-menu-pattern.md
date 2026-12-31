# Gonkulator Kit: header and File menu pattern

**Date:** 2026-12-29. Approved by the owner. Built and published in Flightlog (`drivebook.js`, `filemenu.js`, `tests/drivecopy.test.js`); not yet tried against real Google.

## Header
`App name` · `Help` · the app's quick tools if it has any (Flightlog: "E6B+", up to three pinned calculators, a timer button; they open in the same tab) · `File` · `Quick Save`.
There is no header Open: opening is in the File menu. The line by Quick Save names where it writes, and the unsaved chip opens the list.

## File menu, in order
1. **Open:** from Google Drive · a file on this device · choose another Drive file.
2. **Save:** Save as to Google Drive · Save a copy to Google Drive · save a copy to this device.
3. **Quick Save goes to:** Google Drive or this device, shown as a choice with the current one marked. It is a setting and saves nothing by itself.
4. The app's own tools and sign out.
5. **Start new**, **Open another** and **Remove data from this device**, set apart, each with confirmation (below).
6. Last, the version line, as a button that checks for a new version (`offline-and-updates.md`).

## Leaving a dataset (every app; owner, 2026-12-29)
Every app needs all three, from Flightlog's "Remove from this device" and its first-run screen. Opening a file normally **merges**; these do not.

| Action | Result |
|---|---|
| **Start new** | An empty dataset replaces the one on this device. No save target yet. Nothing of the old one stays in the browser. |
| **Open another** | A different file takes the place of the data on this device, with no merge. It becomes the save target. Nothing of the old one stays in the browser. |
| **Remove data from this device** | Everything this app keeps in the browser is cleared. The first-run screen follows, with Open and Start new. |

- **One shared step before any of them:** say what would be lost (the unsaved count, and whether a file holds the rest) and offer **Save first** or a downloaded copy. Cancel changes nothing.
- **Open another reads and validates the new file before anything goes.** A file that does not load changes nothing. Call the picker from the click. Swap in one transaction (`replace` with `discard: true`, its device values and baseline in the same step), never remove and then load. Start new does the same. Say before confirming that the old data is removed for good.
- **A refusal to merge a different dataset offers Open another,** so the user is not stuck.
- **Removal** clears the database, this app's own `localStorage` and `sessionStorage` keys, half-typed drafts, the save target and any Drive file memory. It never touches files, other apps' keys or the Drive sign-in on other devices.
- It takes the save lock, is refused if the stored data changed since the backup was made, and other tabs reload so that none can write the old data back.
- All of them are reachable when stored data cannot be read; the backup is then the raw text.

## Rules
- **Quick Save:** merge into the current file and write it. No question unless there is something to tell.
- **Save as:** new file, and Quick Save uses it from then on. The old file is left as it is; say that other devices still use it.
- **Save a copy:** new file; nothing about saving changes. A copy is marked so no device picks it up by itself.
- Neither overwrites an existing file. A failure or lost answer changes nothing and makes no duplicate. On a device file picker the app cannot enforce this: see below.
- Opening always merges (`sync-and-merge.md`).
- Label a setting as a setting and an action as an action.
- An ordinary save shows no card; a screen reader is told. Show one only when there is something to tell.

## Device files and downloads (every app; owner, 2026-12-29)
- **Quick Save** always previews a merge of the target's text, even when it looks unchanged, and reads the target again just before writing. It reads back what it wrote before calling it saved.
- **Opening a file** sets the Quick Save target only if none is set; otherwise keep the target and offer to switch.
- **Save as with a file picker:** the browser empties a picked file before the app can look. Warn first ("To use an existing file, choose Open") and suggest a unique dated name. Do not ask for folder access.
- **The button follows what the app has seen.** If the target is unreadable, emptied or behind the last synced text, it goes yellow and stays so after Cancel, until a verified write or an Open of the target.
- **Call a file picker or sign-in straight from the click,** with no `await` before it.
- **Save a copy to this device** is always a download and records nothing, even where there are pickers: a picker could be aimed at the Quick Save file.
- **A download does not count as saved.** The button stays yellow until the user confirms ("Got it"). A download is never used as the merge baseline.
- **Remove data** is refused if the stored data changed since the backup copy was made. Take one lock around each save and each removal, and reload other tabs.

## Found in review; keep these
- Save as with no remembered file first looks for a file already holding this data and starts from it.
- A save that finishes after another tab changed the target must not change the target back.
- Say "Quick Save now uses X" only after that has been recorded.
- After a lost answer or a stop, say a file may already exist and suggest the same name; otherwise suggest a free one.

From the Finance Register 3B-1 review (2026-12-29; fixed there the same day, not yet tried with real pickers):
- **Confirming a review reads the file again** inside the lock before recording what it holds. A review can sit open while a sync client replaces or empties the file.
- **Every read of a known file updates its saved state,** including an Open that is cancelled, refused or a stale copy, and a read that fails (Save as too), for any known file, not only the current target. Identify the known file before the first read that can fail. Then repaint the button.
- **A review says when the file has lost a deletion,** not only lost or older records: compare deletion marks as well as change times.

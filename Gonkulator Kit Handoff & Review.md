> **Historical (2026-12-28), kept for the record.** It lists modules that were never built (`csv.js`, `dedup.js`, `history-index.js`, `ui/`, `sync-drive.js`). The kit as it is: `docs/manifest-contract.md` and `docs/handoff.md`.

# Gonkulator Kit — Handoff, Plan Review & Pre-Implementation Recommendations

**Date:** 2026-12-28  
**Audience:** Incoming architecture / planning agent (do not implement runtime code until the review items below are resolved)  
**Target Family:** Gonkulator Kit (shared vanilla ES module template/framework)  
**Apps in Scope:** Awana Directors Tool (colloquially "gonkulator"), Flightlog, Finance Register, Dipstick

## 1. Purpose of This Handoff
This document packages the current **Gonkulator Kit** design for handoff to another agent to:
1. Fill in concrete module contracts, edge cases, and test matrices.
2. Review the architecture for data-safety, sync, and cross-app coupling risks.
3. Deliver concrete recommendations before any implementation subagent begins coding.

## 2. Delta Summary Since Prior Draft
- **Naming disambiguation:** *Gonkulator Kit* is the shared template/framework. "Gonkulator" as an app name refers colloquially to the **Awana Directors Tool**. Do not import AWANA content into unrelated apps.
- **Module format:** Plain JavaScript using native ES modules (`import`/`export`), zero build step, no npm dependencies, explicit `.js` extensions for `node --test` compatibility, relative paths only.
- **CSV & Dedup promoted to baseline:** Because Flightlog, Finance Register, and Dipstick all need CSV imports and duplicate protection, RFC-4180 CSV parsing, staging preview buckets, and two-tier deduplication move into the kit baseline (`kit/core/csv.js` and `kit/core/dedup.js`). App adapters supply format wrappers (e.g., OFX/QFX), domain coercion (e.g., whole-cent parsing), and key/candidate hooks.
- **Field deduction vs. deduplication:** Keep `dedup.js` strictly for duplicate detection (`exact`, `possible`, within-batch). Keep history-based field/template inference in `history-index.js` (`lookups.rankTemplates`).

## 3. Baseline Kit Architecture (Draft)
```text
gonkulator-kit/
├── kit/
│   ├── core/
│   │   ├── store.js           # IndexedDB wrapper, per-destination lastSaved, calculatorState
│   │   ├── merge.js           # id + updatedAt + deletedAt tombstones + hookable merge
│   │   ├── csv.js             # RFC-4180 parser, BOM/EOL normalization, saved profile mapping
│   │   ├── dedup.js           # Within-batch + exact-key + candidate/fuzzy staging buckets
│   │   ├── history-index.js   # Lookup builders, recent/frequent template ranking, FK resolution
│   │   ├── drilldown.js       # Sunday-start week bucketing, year->month->entry, YoY deltas
│   │   ├── envelopes.js       # Schema version checks, migration runner, notice builder
│   │   └── sync-drive.js      # Google Drive (drive.file, If-Match, revision checks)
│   ├── ui/
│   │   ├── save-button.js     # Blue/yellow/green saving/fade state machine
│   │   ├── unsaved-drawer.js  # "N unsaved changes" chip + per-change Undo
│   │   ├── nudge.js           # 20-change / 15-min overdue outline & mobile bar + offline chip
│   │   ├── notices.js         # Overwritten / skipped / restored report modal/banner
│   │   ├── update-banner.js   # Service Worker "Update ready" controller
│   │   └── calc-shell.js      # Pop-up calculator frame with IndexedDB persistence
│   ├── sw-template.js         # Offline precache + versioned cache busting
│   └── styles/
│       └── kit-tokens.css     # Shared states, chips, drawer, mobile tap targets
├── examples/
│   └── minimal-app/
├── tests/
│   └── *.test.js
└── docs/
    ├── manifest-contract.md
    ├── sync-and-merge.md
    └── app-adoption-guide.md
```

## 4. Plan Review: Risks, Gaps & Ambiguities to Resolve

### High Priority (Data Safety & Merge Correctness)
1. **Record-level vs. field/side-level merge semantics:** `mergeHooks.fieldTimestamps` is sketched, but the exact precedence rules between `deletedAt` tombstones, `updatedAt`, `closedAt`, and per-side transfer fields (`fromClearedAt` / `toClearedAt`) are not yet specified. Define a deterministic truth table so concurrent edits and deletes never resurrect tombstoned records or silently drop a clearing mark.
2. **CSV staging vs. `dedup.js` contract:** Clarify whether `dedup.js` operates on raw normalized rows, pre-mapped draft records, or both, and how user "link/skip/force-import" choices are recorded in `MergeReport` / `unsaved-drawer` for Undo.
3. **Migration failure handling:** `envelopes.js` needs explicit rollback/abort behavior if a `schemaVersion` migration fails partway through—never partially commit a broken envelope to IndexedDB.

### Medium Priority (Architecture & Multi-Repo Ergonomics)
4. **Copy/scaffold vs. git submodule/subtree drift:** A copy/scaffolded kit avoids build/CDN issues, but without a version stamp (e.g., `kitVersion` + source commit hash in `meta`), apps will diverge silently. Specify how `finance-register` and later backfills track kit updates.
5. **History-index scale & rebuild cost:** Rebuilding lookup/template indexes on every mutation can become sluggish on large registers. Define incremental index updates + full-rebuild fallback.
6. **Service Worker scope & multi-app caching:** `sw-template.js` must isolate cache names by `appId` and `appSchemaVersion` so hosting multiple apps on the same static origin or GitHub Pages subpath never collides.

### Low Priority (UX & Phase 2 Boundaries)
7. **Calculator persistence scope:** Clarify whether `calculatorState` is strictly device-local (IndexedDB only) or optionally exported in JSON envelopes, and how "Create Account / Record" handoffs avoid duplicate drafts on reload.
8. **Phase 2 hooks:** Keep WebDAV/Nextcloud and WebCrypto encryption strictly as inactive interface stubs in v1 so implementers do not build half-wired auth/CORS flows.

## 5. Pre-Implementation Recommendations
1. **Lock the merge truth table first:** Write out exact test vectors in `tests/merge-contract.test.js` covering tombstones, `closedAt`, concurrent per-side transfer updates, and restore-after-delete before touching `store.js`.
2. **Separate `core/` IO from `sync-drive.js`:** Inject `fetch`/storage adapters into `sync-drive.js` so tests can use `fakedrive` without monkey-patching globals.
3. **Standardize `ImportStagingResult`:** Return `{ rows, buckets: { unique, exact, possible, intraBatchDupes }, warnings }` from `dedup.js` so UI staging tables stay consistent across Flightlog, Finance Register, and Dipstick.
4. **Add a `kit-manifest` validator:** Run a lightweight schema check at startup in `createKitApp(manifest)` to catch missing hooks or invalid `weekStartsOn` values early.
5. **Gate Finance Register Slice 1 on the kit contract:** Confirm whether Finance Register Slice 1 will import directly from a local `gonkulator-kit` checkout during development or vendor a pinned snapshot.

## 6. Deliverables Requested from the Receiving Agent
- Complete `docs/manifest-contract.md` (exact types, hook signatures, return shapes, error codes).
- Complete `docs/sync-and-merge.md` (merge truth table, tombstone/restore rules, `If-Match` flow, notice format).
- Expand the Slice 1 / kit test matrix (invented fixtures only; `node --test`).
- Note any final sign-off items for the owner before dispatching Sonnet implementer subagents.
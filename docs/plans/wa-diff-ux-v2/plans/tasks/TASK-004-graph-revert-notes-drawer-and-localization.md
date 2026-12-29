# Task Plan: Commit Graph Contextual Revert, Exclusive Notes Drawer, ⌘⇧A Single-Owner Guard & Secondary Views Localization

ID: TASK-004
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-004, FR-005, FR-007, FR-008, FR-009, FR-010, BR-003, OBS-001, DEC-004, DEC-005
Depends on: GATE-001
Parallel group: PG-002
Parallelization class: Parallel-partitioned
Primary engineer: lim (AI delegate: Coordinating Agent)
Agent role/runtime: Frontend Feature & Localization Builder (local subagent)
Agent collaboration pattern: Independent builder
Agent execution size: Medium
Expected agent cycles: 1-2
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-004-graph-notes-localization
Worktree: ../wa-diff-ux-wt-004
Expected write set: `src/features/review/*`, `src/features/graph/*`, `src/features/files-blame/*`, `src/features/inline-edit/*`, `src/components/**`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (audited at GATE-002 & Verifying)

## Objective

Add contextual `Revert Commit` directly on selected commits in `CommitGraphView`, polish `NotesDrawer` as the exclusive non-overlapping right drawer, enforce single-owner `⌘⇧A` shortcut gating in `ReviewOverlaySlot` (spec approval condition #1), localize `review`, `graph`, `files-blame`, `inline-edit`, and `components` into consistent Simplified Chinese with the standard English Git glossary, and eliminate any leaked 9-family spec IDs across these surfaces.

## Execution Context

- Consumes frozen `src/i18n/zhCN.ts` and `src/types/slots.ts` from `TASK-001` (`GATE-001`).
- Spec approval condition #1 requires `src/features/review/ReviewOverlaySlot.tsx:113-128` to restrict its WebView `keydown` handler for `⌘⇧A` to non-Tauri runtimes while handling `app-menu-action: create_annotation` cleanly with `!isEditableTarget(document.activeElement)` so `⌘⇧A` never double-fires in Tauri or hijacks text inputs/CodeMirror.
- Runs in `PG-002` (queued immediately behind the first finishing lane of `PG-001` to respect the 2-lane local capacity cap) with zero write-set overlap against `TASK-002` and `TASK-003`.

## Implementation Boundary

- Must change:
  - Update `src/features/graph/CommitGraphView.tsx`, `GraphFilterBar.tsx`, and `CommitGraphCanvas.tsx`: add in-place `回滚此提交 (Revert)…` action on the selected Commit detail panel (dispatching the typed `wa-diff:git-op` `revert_commit` event pre-populated with commit SHA & subject to trigger confirmation without manual SHA input per `FR-005`), plus `查看此次提交 Diff` and full Simplified Chinese localization.
  - Update `src/features/review/NotesDrawer.tsx`, `AnnotationThread.tsx`, `ReviewOverlaySlot.tsx`, and `ViewedBadge.tsx`: style `NotesDrawer` as a clean docked/flex right panel (not overlapping Diff cards), remove the leaked `scope: {scopeKey}` text in `AnnotationThread.tsx:683`, enforce single-owner `⌘⇧A` handling (`!isTauriRuntime()` for direct `keydown`; subscribe to `WA_DIFF_CREATE_ANNOTATION_EVENT` dispatched from `App.tsx`'s `app-menu-action` handler guarded by `!isEditableTarget(document.activeElement)`), localize all labels/filters/export notices/housekeeping actions (`已审阅`, `需重审`, `复制批注给 AI (Markdown)`), and scrub any internal spec IDs.
  - Localize `src/features/files-blame/*` (`FilesBlameSlot.tsx`, `FileViewerWithBlame.tsx`, `HistoryPanel.tsx`, `RepoFilesTree.tsx`), `src/features/inline-edit/*` (`InlineEditSlot.tsx`, `EditConflictModal.tsx`, `UnsavedDraftGuard.tsx`, `InlineCodeMirror.tsx`), and `src/components/*` (`ErrorBoundary.tsx`, `DiffRendererAdapter.tsx`) into Simplified Chinese preserving the 29-term English Git glossary (`FR-009`) and preserving all `O_NOFOLLOW` disk-conflict and unsaved-draft guard behaviors (`FR-010`).
  - Update `review.test.tsx`, `graph.test.tsx`, `blameHistory.test.tsx`, `inlineEdit.test.tsx`, `ErrorBoundary.test.tsx`, and `DiffRendererAdapter.test.tsx`.
- May change: Helper hooks/utilities inside the listed directories.
- Must not change: Any Rust file, `src/App.tsx`, `src/types/*`, `src/i18n/zhCN.ts`, or peer-lane directories (`src/features/radar/*`, `src/features/diagnostics/*`, `src/features/diff/*`, `src/features/commit-drawer/*`, `src/features/git-ops/*`).

## Planned Steps

1. Add contextual `Revert Commit` action and Chinese localization to `CommitGraphView.tsx` & `GraphFilterBar.tsx`.
2. Refactor `NotesDrawer.tsx` into the docked exclusive right drawer, implement single-owner `⌘⇧A` + `!isEditableTarget` guard in `ReviewOverlaySlot.tsx`, and localize `AnnotationThread.tsx` & `ViewedBadge.tsx`.
3. Localize `files-blame/*`, `inline-edit/*`, and `components/*` with full glossary compliance and 0 spec-ID leaks.
4. Update all 6 test files, run 2 rounds of visual checks for Commit Graph + Notes Drawer + Blame/Inline Edit (`1280×800`, `1440×900`, light/dark) saving PNGs to `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-task004-*.png`.
5. Run typecheck, lint, spec-ID grep, and tests, then commit with `task` event.

## Tests and Evals

- Test files to add/update: `src/features/review/review.test.tsx`, `src/features/graph/graph.test.tsx`, `src/features/files-blame/blameHistory.test.tsx`, `src/features/inline-edit/inlineEdit.test.tsx`, `src/components/ErrorBoundary.test.tsx`, `src/components/diff/DiffRendererAdapter.test.tsx`
- Test layers & real/mock boundary: `Unit` + `Functional`; real Zustand `reviewStore`, `CommitGraphView`, `FilesBlameSlot`, `InlineEditSlot`, and `ErrorBoundary` with mocked typed Tauri IPC; never mock away `isEditableTarget` guards, `O_NOFOLLOW` conflict prompts, or `Outdated` annotation retention.
- Commands: `bun run typecheck && bun run lint && bun test src/features/review/review.test.tsx src/features/graph/graph.test.tsx src/features/files-blame/blameHistory.test.tsx src/features/inline-edit/inlineEdit.test.tsx src/components/ErrorBoundary.test.tsx src/components/diff/DiffRendererAdapter.test.tsx` → exit `0`, 0 failures, 0 leaked spec IDs.
- Required cases: Commit Graph detail panel triggers `wa-diff:git-op` `revert_commit` with exact SHA & subject; `⌘⇧A` triggers once in non-Tauri `keydown`, does NOT fire in Tauri `keydown` (avoiding double-fire with `MenuBuilder`), and ignores calls when focus is inside `input`/`textarea`/`.cm-editor` elements; `NotesDrawer` exports grouped Markdown & renders clean Chinese labels; `EditConflictModal` & `UnsavedDraftGuard` preserve all v1 safety options in Chinese; `ErrorBoundary` reloads cleanly in Chinese; 0 9-family spec IDs in rendered DOM and tooltips.
- Deferred to Verifying (independent-test): Full-app Tauri `app-menu-action` single-fire shortcut check and Commit Graph → Revert → Confirmation E2E (`AC-006`, `AC-007`, `AC-008`, `AC-009`).
- Pass thresholds: All 6 test suites pass, 0 TS/ESLint errors, 0 leaked spec IDs, visual screenshots clean.

## Completion Evidence

Commit SHA on `feat/ux-task-004-graph-notes-localization`, test/lint/typecheck outputs, local screenshot paths under `.codex/tickets/reviews/screenshots/`, and structured execution report.

## Stop Conditions

- Any shared contract mismatch with `src/types/slots.ts` or `wa-diff:git-op` event payload (pause and coordinate with Coordinating Agent).

## Risks and Escalation

- **Risk**: `ReviewOverlaySlot` `⌘⇧A` event name mismatch with `App.tsx` in `TASK-005`. **Mitigation**: Define the custom event name constant (`WA_DIFF_CREATE_ANNOTATION_EVENT`) in `src/types/slots.ts` during `TASK-001` so `TASK-004` and `TASK-005` stay 100% synchronized. **Escalation**: Coordinating Agent.

## Required Handoff

Return the standard agent execution report to Coordinating Agent for review and integration onto `main`.

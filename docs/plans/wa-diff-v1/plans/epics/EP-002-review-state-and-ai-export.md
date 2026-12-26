# Epic Plan: Viewed Progress and Inline AI Review Annotations

ID: EP-002
Status: Draft
Parent phase: PHASE-002
Requirements: FR-010, FR-011, FR-012, FR-013, FR-014, DR-001, DR-002, DR-003, DR-005, IR-005, DEC-004
Depends on: EP-001
Unlocks: GATE-002
Owner: Coordinating Agent (lim owner)
Parallel group: PG-003

## Outcome

Close the human-and-AI code review feedback loop by adding persistent `Viewed` file progress with automatic `Needs Re-review (Stale)` invalidation and line/multi-line Markdown review annotations with `Outdated` retention and one-click grouped Markdown export to the macOS clipboard.

## Feature Map

### FEAT-003 — Viewed Progress Tracking and Diff Fingerprinting

- **Requirements**: `FR-010`, `FR-011`, `DR-002`.
- **Demonstrable outcome**: Marking a file `Viewed` in either All Dirty Overview or single-worktree `Uncommitted` updates both views via shared `scope_key = uncommitted`, persists across restarts, computes `diff_sha256` from working-tree vs `HEAD` (with unborn-`HEAD` empty-tree fallback and > 2 MB untracked `size + mtime_ns` cap per `spec.md` approval condition #4) so staging hunks does not falsely reset `Viewed`, and flips changed files to `Needs Re-review (Stale)` on external edits while keeping untouched files `Viewed`.
- **Task**: `TASK-007`.

### FEAT-004 — Inline Annotations, Outdated Retention and AI Markdown Export

- **Requirements**: `FR-012`, `FR-013`, `FR-014`, `DR-003`, `DR-005`, `IR-005`.
- **Demonstrable outcome**: Hovering `+`, dragging multi-line ranges, or pressing `Cmd+Shift+A` creates SQLite-persisted Markdown annotations across files/worktrees/repos; external edits shifting anchored code mark notes `Outdated` without deleting them; housekeeping never auto-deletes `open`/`outdated` notes; Export/Copy formats grouped Markdown (including detached `HEAD` short-SHA fallback) to the macOS clipboard with optional mark-as-resolved toggle.
- **Task**: `TASK-007`.

## Shared Contracts and Sequencing

- Both `FEAT-003` and `FEAT-004` tightly share `@pierre/diffs` gutter/card review overlays and `ReviewStore` fingerprinting, so they execute cohesively in `TASK-007` (`PG-003`, Lane A) in parallel with `TASK-008` (`EP-003`, Lane B) on disjoint files after `EP-001` integrates.

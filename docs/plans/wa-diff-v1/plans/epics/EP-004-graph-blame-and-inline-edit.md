# Epic Plan: Visual Commit Graph, Blame/History and Safe Inline Diff Editing

ID: EP-004
Status: Draft
Parent phase: PHASE-003
Requirements: FR-008, FR-022, FR-023, FR-024, FR-025, FR-026, FR-027, BR-001, BR-005, DEC-003, DEC-005, DEC-007
Depends on: GATE-002
Unlocks: GATE-003
Owner: Coordinating Agent (lim owner)
Parallel group: PG-004

## Outcome

Complete the final three v1 depth capabilities—a paginated virtualized Canvas/SVG Commit Graph, a lightweight `Files` tree with on-demand Git Blame and file/line historical evolution, and conflict-safe `CodeMirror 6` inline diff editing adhering strictly to the zero-temp-file `O_NOFOLLOW` write contract.

## Feature Map

### FEAT-007 — Paginated Virtualized Canvas/SVG Commit Graph

- **Requirements**: `FR-022`, `FR-023`, `DEC-007`.
- **Demonstrable outcome**: Renders paginated (200 commits/page) multi-branch commit lanes, tags, `HEAD`, linked worktree pointers, and WIP node via a lightweight virtualized Canvas/SVG renderer; supports filtering by branch, author, message, file path, and worktree scope; selecting any commit opens full Commit Inspect diff.
- **Task**: `TASK-010`.

### FEAT-008 — Lightweight Files Tree, Git Blame and File/Line History

- **Requirements**: `FR-008`, `FR-024`, `FR-025`, `DEC-003`.
- **Demonstrable outcome**: `Files` tab browses tracked working-tree/`HEAD` files (including unchanged files); on-demand `git blame --porcelain` gutter annotations and `git log --follow` / `git log -L` file & selected-line evolution work across Diff, Commit, and `Files` views and link directly to originating commit diffs.
- **Task**: `TASK-011`.

### FEAT-009 — Conflict-Safe On-Demand CodeMirror 6 Inline Diff Editing

- **Requirements**: `FR-026`, `FR-027`, `BR-001`, `BR-005`, `DEC-005`.
- **Demonstrable outcome**: Editable regular working-tree UTF-8 text files (≤ 2 MB, non-binary, non-LFS, non-symlink; non-UTF-8 marked read-only; CRLF preserved per `spec.md` approval condition #4) open in on-demand `CodeMirror 6` (Split preserves left read-only base pane + right editor; Unified swaps to single-pane with Preview Diff toggle; partially-staged notice; unsaved-draft navigation/quit guard). Saving acquires per-common-git-dir write mutex, opens with `O_NOFOLLOW`, verifies `(dev, ino, mtime_ns, size, sha256)`, writes safely in-place (`seek(0)` + write + `ftruncate` + `fsync`, zero temp files in target repo), and blocks with Reload/Copy/Strong-Overwrite conflict prompt if modified externally.
- **Task**: `TASK-012`.

## Shared Contracts and Sequencing

- `TASK-010` (`FEAT-007`) and `TASK-011` (`FEAT-008`) run concurrently in `PG-004` on disjoint graph vs blame/files modules; `TASK-012` (`FEAT-009`, sequential high-risk disk-write safety) runs after `TASK-011` integrates before `GATE-003`.

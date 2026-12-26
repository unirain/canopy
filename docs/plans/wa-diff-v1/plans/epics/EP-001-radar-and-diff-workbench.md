# Epic Plan: Multi-Project Radar and Multi-Scope Diff Workbench

ID: EP-001
Status: Draft
Parent phase: PHASE-002
Requirements: FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-009, FR-021, BR-006, NFR-001, NFR-002, NFR-004, DEC-005, DEC-006
Depends on: GATE-001
Unlocks: EP-002, EP-003
Owner: lim (delegated execution: Coordinating Agent)
Parallel group: PG-002

## Outcome

Deliver the centerpiece panoramic experience solving GitHub Desktop's single-repo bottleneck: a real-time Multi-Repo × Worktree Radar Sidebar with filters, Relocate support, and Default External Editor settings (`FR-021`), an **All Dirty Overview** cross-project diff aggregator, and a full review-grade multi-scope `@pierre/diffs` Diff Viewer with safe fallback cards for large/minified/binary/symlink/LFS/submodule entries.

## Feature Map

### FEAT-001 — Workspace Registry, Default Editor Settings, Radar Sidebar and All-Dirty Overview

- **Requirements**: `FR-001`, `FR-002`, `FR-003`, `FR-004`, `FR-009`, `FR-021`, `NFR-001`, `NFR-002`.
- **Demonstrable outcome**: Owner registers workspace roots/repos and configures their preferred default external editor (`FR-021`) from auto-detected host tools; sees all repos and linked worktrees with live branch/detached-SHA, dirty counts, `+ins/-del`, ahead/behind, notes/conflict/non-local indicators; filters/searches instantaneously; handles `Missing on Disk` via `Relocate`/`Remove`; and reviews all dirty files across projects in one grouped **All Dirty Overview** tree and virtualized stream sharing `scope_key = uncommitted`.
- **Task**: `TASK-005`.

### FEAT-002 — Multi-Scope Diff Viewer and Safe Fallback Cards

- **Requirements**: `FR-005`, `FR-006`, `FR-007`, `BR-006`, `NFR-004`, `DEC-005`.
- **Demonstrable outcome**: Owner switches cleanly across `Uncommitted`, `Branch vs Base` (merge-base), `Commits` (single/range), and `Compare Refs` (any two branches/tags/commits); reviews with collapsible file tree, continuous multi-file scroll or single-file focus, Split/Unified toggle, syntax + word-level diff, collapse unchanged, whitespace/wrap, and `F7`/`Shift+F7`/`j`/`k` keyboard navigation; large (>10k lines or >2 MB), minified (>2,000 chars/line), binary, image, symlink, LFS pointer, and submodule entries degrade cleanly to summary cards.
- **Task**: `TASK-006`.

## Shared Contracts and Sequencing

- Consumes frozen IPC DTOs (`src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`), frozen React slots (`src/types/slots.ts`), and core backend services from `GATE-001`.
- `TASK-005` (`src/features/radar/*`, `src-tauri/src/workspace/*`) and `TASK-006` (`src/features/diff/*`, `src-tauri/src/diff/*`) execute in parallel in `PG-002`, integrating `TASK-005` then `TASK-006` into `main` before unlocking `EP-002` and `EP-003`.

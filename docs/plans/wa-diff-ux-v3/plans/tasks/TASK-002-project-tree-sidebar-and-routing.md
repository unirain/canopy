# Task Plan: 2-Level Project-to-Worktree Sidebar, Dirty-Only Filter & Unified Target Routing

ID: TASK-002
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-001, FR-002, FR-003, BR-001, BR-002, DR-002, DEC-001
Depends on: TASK-001, GATE-001
Parallel group: PG-001
Parallelization class: Parallel-independent
Primary engineer: lim
Agent role/runtime: Frontend Radar Builder (local Antigravity subagent / Codex)
Agent collaboration pattern: Independent builder
Agent execution size: Medium
Expected agent cycles: 2
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-002-project-tree-sidebar`
Worktree: `../wa-diff-ux-v3-wt-002`
Expected write set: `src/features/radar/radarStore.ts`, `src/features/radar/RadarSidebar.tsx`, `src/features/radar/IntakeConfirmSheet.tsx`, `src/features/radar/radar.css`, `src/features/radar/radar.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `DR-002` (`UiPrefs`: `dirtyOnly`, `lastSelectedWorktreeId`, `collapsedRepoIds`), frozen `radarStore` exports (`hasActiveConflict`, `useRadarStore`, `resolveTargetWorktree`, `buildRadarTreeRows`)
Delegation level: D3
Monitoring level: M1
Supervision units: 1.0
Overnight-safe: Yes
Integration target/owner: `main` / `lim` (via Coordinator)
Human checkpoint: None (standard review on merge)

## Objective

Replace the flat `待处理 / 全部` sidebar and Review Inbox button with a uniform 2-level collapsible `Project Parent → Worktree Child` tree, a trailing search-bar `仅看有改动` icon filter (`BR-001`), and a unified pure `resolveTargetWorktree` (`BR-002`) covering startup and all multi-repo intakes while preserving `main` compile compatibility until `TASK-005`.

## Execution Context

- Depends on `GATE-001` (`TASK-001` merged to `main` with `UiPrefs` v3 fields).
- Runs in parallel (`PG-001`) with `TASK-003` (`src/components/diff/*`, `src/features/diff/*`, `src/features/files-blame/*`) — 100% disjoint write sets.
- Must preserve `{ hasActiveConflict, useRadarStore }` exports imported by `src/features/git-ops/*`, and keep `onSelectAllDirty?: () => void` optional on `RadarSidebarProps` and `RadarOverlays` (and leave `AllDirtyAggregator.tsx`/`inbox.css` untouched) so untouched `src/App.tsx` compiles cleanly until `TASK-005` wires the new shell.

## Implementation Boundary

- Must change:
  - `src/features/radar/radarStore.ts`: Replace `filter` state with `dirtyOnly: boolean` (synced with `uiPrefs.dirtyOnly`), add `collapsedRepoIds: string[]` (`toggleRepoCollapsed` persisted in `uiPrefs`), `lastSelectedWorktreeId` helper, `resolveTargetWorktree` (`BR-002`: startup restore, single-repo focus, multi-repo dirty-first then first-available for BOTH `confirmWorkspaceIntake` and multi-repo standalone `handleDropIntake`), and `buildRadarTreeRows` (`FR-001`/`FR-002`/`BR-001`: uniform 2-level `project` + `worktree` rows for 1-worktree and multi-worktree repos, alphabetical default with main worktree first, `BR-001` attention-tier sort hiding clean siblings under mixed repos when `dirtyOnly = true`, transient parent expansion while `query.trim()` is non-empty, `missing` repo rows preserved). Keep the temporary `AllDirtyAggregator` state & `loadAllDirtyDiff` shim functional in `radarStore.ts` during `TASK-002` solely so untouched `AllDirtyAggregator.tsx` and its existing tests in `radar.test.tsx` stay 100% green until `TASK-005` atomically deletes `AllDirtyAggregator.tsx`, the `radarStore.ts` shim, and its obsolete test blocks.
  - `src/features/radar/RadarSidebar.tsx` & `src/features/radar/radar.css`: Remove top `待审改动` (`radar-all-dirty-btn`) button and `待处理 / 全部` (`radar-segment`) control from the sidebar JSX; **preserve `.radar-segment` CSS rules in `radar.css`** because `PreferencesModal.tsx:128` and `DiagnosticsDrawer.tsx:146` share `.radar-segment`; add trailing search-bar `仅看有改动` icon toggle (`data-testid="radar-dirty-only-btn"`, `aria-pressed`, explicit tooltip clarifying conflict/missing/dirty/notes/ahead inclusion); render uniform 2-level collapsible tree (`Project Parent` with chevron + repo name + collapsed aggregated conflict/note/dirty badge → `Worktree Child` omitting repeated `repoName`, showing branch/shortSha, linked worktree folder label/tooltip, `+ins/−del`, `↑/↓`, dirty badge, conflict/note dots, and preserving non-local trailing manual-refresh button `radar-manual-refresh-*`); preserve `MissingRow` (`重新定位…`/`移除`); update empty-filter copy to「暂无有改动的仓库」. Keep `@tanstack/react-virtual` virtualization for > 60 rows.
  - `src/features/radar/IntakeConfirmSheet.tsx`: Route `RadarOverlays` navigation strictly through `resolveTargetWorktree` (`BR-002`) rather than falling back to `onSelectAllDirty()` when multiple repos are added; keep `onSelectAllDirty?: () => void` optional until `TASK-005`.
  - `src/features/radar/radar.test.tsx`: Add comprehensive unit/functional tests covering all new tree, filter, search, collapse, and routing behaviors (maintaining net line delta `≥ 0`).
- May change: CSS styles in `src/features/radar/radar.css`.
- Must not change: `src/App.tsx`, `src/features/radar/AllDirtyAggregator.tsx` & `inbox.css` (deleted in `TASK-005`), `src/features/diff/*`, `src/components/diff/*`, `src/features/graph/*`, `src-tauri/**`, or any protected file.

## Planned Steps

1. Open worktree `../wa-diff-ux-v3-wt-002` on `feat/ux-v3-task-002-project-tree-sidebar` from `main` (post-`GATE-001`) and record `tickets.py branch`.
2. Implement `resolveTargetWorktree`, `buildRadarTreeRows`, `dirtyOnly`, and `collapsedRepoIds` in `radarStore.ts`.
3. Refactor `RadarSidebar.tsx`, `IntakeConfirmSheet.tsx`, and `radar.css` to uniform 2-level collapsible Project → Worktree tree + `仅看有改动` icon filter + unified multi-repo post-intake navigation.
4. Expand `radar.test.tsx` with full coverage of `FR-001`, `FR-002`, `FR-003`, `BR-001`, `BR-002`.
5. Run verification commands, check net test line delta `≥ 0`, record `tickets.py task TASK-002 --status Done`, commit cleanly with ticket events, and merge to `main`.

## Tests and Evals

- Test files to add/update: `src/features/radar/radar.test.tsx` (in Expected write set)
- Test layers & real/mock boundary: Unit + Functional (real React + Zustand + `@tanstack/react-virtual` in happy-dom; Tauri `invoke`/events mocked)
- Commands:
  - `bun test src/features/radar/radar.test.tsx` → 0 failed
  - `bun run typecheck && bun run lint && bun test src/` → 0 errors, 0 failed
- Required cases: Absence of `radar-all-dirty-btn` and `radar-filter-pending`/`all`; uniform 2-level tree for both 1-worktree and multi-worktree repos without repeated `repoName`; parent collapse/expand persisted to `collapsedRepoIds` and collapsed summary badges; transient expansion of collapsed parents during non-empty search; `仅看有改动` toggle filtering mixed dirty/clean repos (hiding clean siblings), `BR-001` tier sort, and「暂无有改动的仓库」empty copy; non-local trailing manual-refresh button & missing Relocate/Remove preservation; `BR-002` deterministic routing on startup restore, single-repo intake, parent-folder batch intake, multi-repo standalone drop/pick, and all-missing fallback.
- Deferred to Verifying (independent-test): Playwright WebKit multi-resolution rendering (`1024×680`/`1280×800`/`1440×900` Light/Dark) and end-to-end `Cmd+1` integration (`TASK-005`/`TASK-007`).
- Pass thresholds: 100% tests pass, 0 type/lint errors, 0 leaked 9-family spec IDs, net test line delta `≥ 0`.

## Completion Evidence

Commit SHA on `feat/ux-v3-task-002-project-tree-sidebar`, exact output of `bun test src/features/radar/radar.test.tsx`, `bun run typecheck`, `bun run lint`, and `tickets.py task TASK-002 --status Done` event.

## Stop Conditions

Pause and escalate if: removing `sidebarFilter` references causes type errors in untouched `AllDirtyAggregator.tsx` or `App.tsx`; any `git-ops` cross-store import breaks; or virtualization height calculation misbehaves for collapsed/expanded mixed rows.

## Risks and Escalation

- Risk: Leaving temporary `AllDirtyAggregator` shims in `radarStore.ts` until `TASK-005` or accidentally deleting shared `.radar-segment` styles used by `PreferencesModal` / `DiagnosticsDrawer`. Mitigation: Keep `loadAllDirtyDiff` shim functional for untouched `AllDirtyAggregator` tests until `TASK-005` atomically deletes them together, and explicitly keep `.radar-segment` in `radar.css`. Escalate to Coordinator if any shared contract needs adjustment.

## Required Handoff

Return the standard agent execution report noting any temporary `AllDirtyAggregator`/`onSelectAllDirty` compatibility shims to remove in `TASK-005`, test outputs, and merge readiness for Coordinator integration to `main`.

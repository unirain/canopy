# Task Plan: Single-Worktree 5-Anchor Topbar, Embedded Bottom-Left Commit Box & In-Place Diff/GitOps

ID: TASK-003
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-003, FR-004, FR-005, FR-006, FR-007, FR-009, FR-010, BR-002, BR-003, DR-001, OBS-001, DEC-001, DEC-004, DEC-005
Depends on: GATE-001
Parallel group: PG-001
Parallelization class: Parallel-coordinated
Primary engineer: lim (AI delegate: Coordinating Agent)
Agent role/runtime: Frontend Workbench & GitOps Builder (local subagent)
Agent collaboration pattern: Independent builder
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-003-topbar-commit-gitops
Worktree: ../wa-diff-ux-wt-003
Expected write set: `src/features/diff/*`, `src/features/commit-drawer/*`, `src/features/git-ops/*`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, `src/utils/uiPrefs.ts`, `src/features/radar/radarStore.ts` (consumed exports: `hasActiveConflict`, `isTauriRuntime`, `useRadarStore` fields `editors`, `defaultEditorId`, `loadEditors`, `saveDefaultEditor`, `reposById`, `byWorktreeId`), `src/features/commit-drawer/commitStore.ts` (frozen exports for `TASK-002`: `extractLockPathFromText`, `normalizeAppError`, `useCommitStore.lastError`)
Delegation level: D3
Monitoring level: M1
Supervision units: 3
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (audited at GATE-002 & Verifying)

## Objective

Replace the overloaded 2-row `ScopeBar` and overlapping bottom-right floating `GitOps` toolbar with the single-row 5-anchor macOS `WorkbenchTopbar`, embed the compact GitHub-Desktop-style Commit box at the bottom of the single-worktree file list (`BR-002`), relocate file/untracked-directory/hunk `Discard` in-place, render the Conflict Banner cleanly in-flow above the Diff canvas, localize every component to Simplified Chinese with standard Git terms, and scrub 100% of leaked 9-family spec IDs across `diff`, `commit-drawer`, and `git-ops`.

## Execution Context

- Consumes frozen `DiffBundle.untrackedDirs`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, and `src/utils/uiPrefs.ts` landed in `TASK-001` (`GATE-001`).
- Directly eliminates all 8 baseline leaked-ID/`scope:` files in this domain: `GitOpsOverlays.tsx:770` (`FR-016`), `ExternalOpenMenu.tsx:177` (`FR-021`), `ConfirmModals.tsx:240,370,422,489,514,840,918,1028` (`BR-*`/`FR-020`/`OBS-003`), `CommitDrawer.tsx:448` (`OBS-003`), `FallbackCards.tsx:534` (`BR-006`), `HunkStageControls.tsx:37` (`BR-006`), `BranchWorktreeControls.tsx:665` (`BR-004`), and `DiffWorkbench.tsx:955` (`scope: {rawBundle.scopeKey}`).

## Implementation Boundary

- Must change:
  - Update `src/features/diff/diffStore.ts`: hydrate & persist `layout`, `viewMode`, `collapseUnchanged`, `showWhitespace`, `wordWrap` via `readUiPrefs`/`patchUiPrefs` in `src/utils/uiPrefs.ts` (`DR-001`), and preserve frozen `src/features/commit-drawer/commitStore.ts` exports (`extractLockPathFromText`, `normalizeAppError`, `useCommitStore`) consumed by `TASK-002`.
  - Refactor `src/features/diff/ScopeBar.tsx` into the single-row 5-anchor `WorkbenchTopbar` implementing frozen `WorkbenchTopbarProps` from `src/types/slots.ts` (keeping `DiffWorkbench` default-compatible with legacy `src/App.tsx` via optional `hideInternalTopbar?: boolean` so `App.tsx` in `TASK-005` hosts `WorkbenchTopbar` cleanly across `diff`/`graph`/`files` without duplicating toolbars):
    - Anchor 1: Branch & Worktree Switcher pill (`repo / branch ▾`) opening `BranchWorktreeControls` popover.
    - Anchor 2: Primary View segmented toggle (`改动` / `提交图`).
    - Anchor 3: `ScopeDropdown` defaulting to `未提交改动 ▾` (switching `Branch vs Base`, `Commits`, `Compare Refs`, `浏览仓库全部文件 (⌘P)`); in `files` mode renders active `仓库文件` pill with `返回改动`; ref inputs appear only when non-uncommitted scope is active.
    - Anchor 4: Review utility group (`⚙` View Options popover + `批注 (N)` toggle).
    - Anchor 5: Smart Context-Aware Sync split button (`↑ Push N` / `↓ Pull N` / `Fetch`, disabled with tooltip during unresolved conflicts) with `▾` dropdown housing `Fetch`, `Pull`, `Push`, lazy active-worktree `Stash 暂存管理…` (querying `list_stashes` only for the active Worktree on selection/open/mutation, showing count badge when `> 0`), external editor/terminal/Finder triggers, and separated caution item `安全强推 (--force-with-lease)…` (no bare `--force`).
  - Refactor `src/features/commit-drawer/CommitDrawer.tsx` to export `EmbeddedCommitBox` (implementing frozen `EmbeddedCommitBoxProps` and rendered at the bottom of the single-worktree file pane inside `DiffWorkbench.tsx` / `DiffFileTree.tsx`) while keeping a thin backward-compatible `export function CommitDrawer(...)` shim so untouched `src/App.tsx:8,140` passes `tsc --noEmit` until `TASK-005` removes `.app-bottom-dock`:
    - Default compact footprint (`max-height: 42%` collapsed description / `55%` expanded, preserving `≥ 5` visible file rows at `1024×680` & `1280×800` per `BR-002`); `⌘↵` submits Commit.
    - Clean working tree (`dirtyFileCount === 0`, non-unborn, non-conflicted) collapses to 1-line `工作区干净 · Amend 上一次 Commit` strip expandable on click.
    - Collapsed file tree exposes 1-click `展开文件与 Commit` toggle in Diff header; entering `Ready to Complete Merge / Revert` auto-expands file+Commit pane and hydrates stripped `MERGE_MSG`.
    - Preserve Amend pushed-HEAD rewrite warning + explicit acknowledgment, Hook rejection staged-hunk/draft preservation + expandable full stderr modal with copy button, and `index.lock` retry hint.
  - Update `src/features/diff/DiffFileTree.tsx`, `src/features/diff/DiffWorkbench.tsx`, and `src/features/commit-drawer/HunkStageControls.tsx`:
    - Per-file Stage/Unstage checkboxes in file list; file-header `已审阅`, `编辑`, `Blame`, 1-click `在外部编辑器打开`, and `⋯` overflow menu (`查看文件历史`, `复制相对路径`, confirmed `放弃此文件改动…` / `移到废纸篓…`).
    - Directory-node `⋯` / context action `将未跟踪目录移到废纸篓…` rendered strictly for directories listed in `DiffBundle.untrackedDirs` (spec approval condition #2, invoking `discard_untracked_path` with confirmation).
    - Hunk header bar retains `Stage Hunk` / `Unstage Hunk`, line staging, `+ 批注`, and confirmed `放弃此 Hunk…`.
  - Refactor `src/features/git-ops/GitOpsOverlays.tsx`, `ConflictBanner.tsx`, `ConfirmModals.tsx`, `BranchWorktreeControls.tsx`, `ExternalOpenMenu.tsx`, `StashPanel.tsx`, and `FallbackCards.tsx`:
    - Completely remove the fixed bottom-right 9-button floating toolbar, global manual-path `Discard` panel, and global manual-SHA `Revert` panel (`FR-005`).
    - Render `ConflictBanner` strictly in-flow above the Diff canvas (never `position: fixed` overlapping toolbars or drawers; `Stash` abort disabled per `v1/FR-019`); support optional `hideConflictBanner?: boolean` on `GitOpsOverlaysProps` so `App.tsx` (`TASK-005`) can hoist `ConflictBanner` cleanly above the main column without duplicate rendering while keeping `GitOpsOverlays` purely as the confirmation-modal/toast host.
    - Localize all confirmations, error hints, conflict banners, branch/worktree popovers, stash popovers, empty-worktree Diff state (`DiffWorkbench.tsx:955`, removing `scope: {rawBundle.scopeKey}`), and fallback cards into Simplified Chinese preserving the 29-term English Git glossary (`FR-009`), with 0 leaked 9-family spec IDs in text or `title`/`aria-label`.
  - Update `diff.test.tsx`, `commit.test.tsx`, and `gitOps.test.tsx`.
- May change: Helper files inside `src/features/diff/*`, `src/features/commit-drawer/*`, and `src/features/git-ops/*`.
- Must not change: Any Rust file, `src/App.tsx`, `src/types/*`, `src/i18n/zhCN.ts`, or peer-lane directories (`src/features/radar/*`, `src/features/diagnostics/*`, `src/features/review/*`, `src/features/graph/*`, `src/features/files-blame/*`, `src/features/inline-edit/*`).

## Planned Steps

1. Wire `diffStore.ts` persistence via `uiPrefs.ts` and build the 5-anchor single-row `WorkbenchTopbar` (with Branch/Worktree popover, Scope dropdown, View Options popover, and Smart Sync split button w/ lazy Stash query).
2. Refactor `CommitDrawer.tsx` into compact `EmbeddedCommitBox` (`BR-002` height caps, clean-tree Amend strip, Hook stderr expandable modal, `Ready to Complete` auto-expand) and integrate per-file Stage checkboxes + `untrackedDirs` directory Trash menus into `DiffFileTree.tsx`, `DiffWorkbench.tsx`, and `HunkStageControls.tsx`.
3. Remove the fixed bottom-right floating bar and global Discard/Revert panels from `GitOpsOverlays.tsx`; convert `ConflictBanner` to in-flow layout; localize & scrub all spec IDs across `ConfirmModals.tsx`, `BranchWorktreeControls.tsx`, `ExternalOpenMenu.tsx`, `StashPanel.tsx`, and `FallbackCards.tsx`.
4. Update `diff.test.tsx`, `commit.test.tsx`, and `gitOps.test.tsx`; run 2–3 round visual checks at `1024×680`, `1280×800`, and `1440×900` (light & dark) saving PNGs to `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-task003-*.png`.
5. Run typecheck, lint, spec-ID grep, and tests, then commit with `task` event.

## Tests and Evals

- Test files to add/update: `src/features/diff/diff.test.tsx`, `src/features/commit-drawer/commit.test.tsx`, `src/features/git-ops/gitOps.test.tsx`
- Test layers & real/mock boundary: `Unit` + `Functional`; real `diffStore`, `commitStore`, and React components with mocked typed Tauri IPC; never mock away confirmation gating, partial-stage discard warnings, Hook draft preservation, or `BR-002` layout state transitions.
- Commands: `bun run typecheck && bun run lint && bun test src/features/diff/diff.test.tsx src/features/commit-drawer/commit.test.tsx src/features/git-ops/gitOps.test.tsx` → exit `0`, 0 failures, 0 leaked spec IDs in `src/features/{diff,commit-drawer,git-ops}/`.
- Required cases: Single-row topbar renders `≤ 5` anchor groups; all 4 scopes + `files` mode exit pill; Smart Sync reflects `↑ Push N` / `↓ Pull N` / `Fetch` and lazy active-worktree Stash count; `Force Push (with lease)` behind divider with strong confirmation (zero bare `--force`); embedded Commit box clean-tree 1-line Amend strip, collapsed-tree edge toggle, pushed-HEAD Amend warning, Hook rejection preserving staged hunks + draft + expandable stderr modal, `Ready to Complete` auto-expand + `MERGE_MSG`; `untrackedDirs` directory Trash action rendered ONLY for purely untracked directories; file/hunk `Discard` confirmation & partial-stage messaging; in-flow `ConflictBanner` with Stash abort disabled; zero fixed floating `git-ops-toolbar` in DOM; zero 9-family spec IDs in text or `title`/`aria-label`.
- Deferred to Verifying (independent-test): Full-app Playwright E2E bounding-box collision and `≥ 5` file-rows DOM geometry verification at `1024×680`/`1280×800`/`1440×900` (`AC-004`, `AC-005`, `AC-006`).
- Pass thresholds: All tests/typecheck/lint green, 0 leaked spec IDs, 2–3 round visual screenshots clean.

## Completion Evidence

Commit SHA on `feat/ux-task-003-topbar-commit-gitops`, test/lint/typecheck outputs, spec-ID grep confirmation, local screenshot paths under `.codex/tickets/reviews/screenshots/`, and structured execution report.

## Stop Conditions

- Any required prop missing from frozen `src/types/slots.ts` or `src/types/ipc.ts` (pause and coordinate with Coordinating Agent).
- File list drops below 5 visible rows above `EmbeddedCommitBox` at `1024×680`.

## Risks and Escalation

- **Risk**: Custom event wiring (`wa-diff:git-op`) between `DiffWorkbench` / `CommitGraphView` and `GitOpsOverlays` confirmation modals breaking during refactor. **Mitigation**: Preserve the typed `wa-diff:git-op` event contract (`discard_tracked_file`, `discard_tracked_hunk`, `discard_untracked_path`, `revert_commit`) cleanly and cover all 4 actions in `gitOps.test.tsx`. **Escalation**: Coordinating Agent.

## Required Handoff

Return the standard agent execution report to Coordinating Agent for review and integration onto `main`.

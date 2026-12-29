# Task Plan: Dual-Path BlameDiffRenderer, Blame Store, Main Diff Integration & Legacy Blame Drawer Replacement

ID: TASK-003
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-003, FR-006, FR-007, FR-008, BR-003, BR-004, DR-002, IR-002, SEC-002, NFR-002, NFR-003, NFR-004, OBS-001, DEC-003, DEC-004
Depends on: TASK-001, GATE-001
Parallel group: PG-001
Parallelization class: Parallel-independent
Primary engineer: lim
Agent role/runtime: Frontend Diff & Blame Builder (local Antigravity subagent / Codex)
Agent collaboration pattern: Independent builder
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-003-blame-diff-and-workbench`
Worktree: `../wa-diff-ux-v3-wt-003`
Expected write set: `src/components/diff/blameStore.ts`, `src/components/diff/blameStore.test.ts`, `src/components/diff/BlameDiffRenderer.tsx`, `src/components/diff/BlameDiffRenderer.css`, `src/components/diff/CommitBlamePopover.tsx`, `src/components/diff/DiffRendererAdapter.tsx`, `src/components/diff/DiffRendererAdapter.test.tsx`, `src/features/diff/diffStore.ts`, `src/features/diff/ScopeBar.tsx`, `src/features/diff/FileActions.tsx`, `src/features/diff/DiffWorkbench.tsx`, `src/features/diff/workbench.css`, `src/features/diff/diff.test.tsx`, `src/features/files-blame/FileViewerWithBlame.tsx`, `src/features/files-blame/FilesBlameSlot.tsx`, `src/features/files-blame/blameHistory.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `DiffRendererAdapterProps` (Blame props `blameEnabled`, `blameRefs`, `onInspectCommit`, `prefetchedBlame`, `hunkControls`, `compactBlame`), `useBlameStore` (`BR-004` incl. exported `evictAll()`, `evictWorkingTree(worktreePath)`, `evictRepo(worktreePaths)`), `src/utils/codeTokenizer.ts`
Delegation level: D2
Monitoring level: M1
Supervision units: 1.5
Overnight-safe: No
Integration target/owner: `main` / `lim` (via Coordinator)
Human checkpoint: None (standard review; unlocks `TASK-004` upon merge)

## Objective

Implement the dual-path Diff Blame architecture (`@pierre/diffs` untouched when Blame OFF; native DOM `@tanstack/react-virtual` row-aligned `BlameDiffRenderer` + `CommitBlamePopover` + 24-entry `blameStore` when Blame ON), wire Main Diff Blame across all 5 scopes (`continuous` active-file-only, `MM` combined alignment, `collapseUnchanged = false`), and replace both legacy Diff `blame_drawer` buttons + internal `drawer-switch-blame` tab while preserving `history_drawer` and `⌘P` Blame.

## Execution Context

- Depends on `GATE-001` (`TASK-001` merged to `main` delivering `DiffBundle.oldRef/newRef/commitMeta`, `get_diff_file_blame`, `DiffBlameOutcome`, `uiPrefs.diffBlameEnabled/commitDetailBlameEnabled`, and `src/utils/codeTokenizer.ts`).
- Runs in parallel (`PG-001`) with `TASK-002` (`src/features/radar/*`) — 100% disjoint write sets.
- Unlocks `TASK-004` (`CommitGraphView` right pane & `BenchHarness` will consume `DiffRendererAdapter` / `BlameDiffRenderer` with `prefetchedBlame` and `onInspectCommit`).
- Mandatory `spec.md` v0.4 Approval Conditions #1 (`MM` `staged_patch` fallback `'add'` lines rendered as「未提交」) and #3 (hide `drawer-switch-blame` inside `history_drawer`) apply directly to this task.

## Implementation Boundary

- Must change:
  - `src/components/diff/blameStore.ts` + `blameStore.test.ts`: Bounded 24-entry LRU keyed by `(worktreePath, filePath, rev ?? '__working_tree__')` (`BR-004`); overwrites cached `needs_manual_load` with `loaded` upon manual confirmation (`allowLarge = true`); enforces max-2 concurrent active-file fetches (old + new side); monotonic cancellation tokens per fetch key/owner so rapid file/commit switches never flash stale rows (`NFR-004`); exports `evictAll()`, `evictWorkingTree(worktreePath)`, and `evictRepo(worktreePaths)` (wired into `diffStore.invalidateRepoCache` here, and wired into `RadarSidebar` `worktree-changed` / `radarStore` `refreshWorkspace`+`removeRepo` / `App.tsx` `⌘R` in `TASK-005`); supports optional `prefetchedBlame` injection for `BenchHarness` (`TASK-004`); logs redacted errors & returns Chinese `formatAppErrorSummary` (`OBS-001`).
  - `src/components/diff/CommitBlamePopover.tsx`: Anchored lightweight popover on committed blame cell click displaying full commit summary, author, formatted date, full SHA, `复制 SHA` button, and「查看此提交」triggering `onInspectCommit(sha)` (pure React text escaping, `Escape` / outside-click dismissal, disabled/informational on `isUncommitted` rows).
  - `src/components/diff/BlameDiffRenderer.tsx` + `BlameDiffRenderer.css`: Native DOM virtualized (`@tanstack/react-virtual` with dynamic `measureElement` when `wordWrap = true`) 1:1 row-aligned Diff renderer supporting `Split` (old Blame + old line + old code | new Blame + new line + new code) and `Unified` (Blame + old/new line + code) layouts using `src/utils/codeTokenizer.ts`. Supports: compact `≤ 110 px` clamping at narrow viewports (`BR-003`); full hover tooltip (including shallow `^` boundary note); line-range click/Shift-click selection emitting `onSelectLineRange`; inline non-nested hunk header slots (`HunkStageControls`) when `controls = true`; full-file context alignment when `collapseUnchanged = false` (`oldContent` + `newContent`); dedicated scroll viewport in `single` / Commit Detail / `BenchHarness` mode vs document-flow (`≤ 300` rows) or bounded `75vh` virtualized frame (`> 300` rows) in `continuous` mode; ALL `FR-008` edge degradations (committed added vs uncommitted staged-added `status === 'added' && newRef == null` showing「未提交」not「未跟踪文件」, Approval Condition #1 for `MM` `staged_patch` fallback `'add'` lines showing「未提交」, deleted, renamed `oldPath`, root commit, merge first-parent, untracked「未跟踪文件」, conflicted「冲突文件暂不显示 Blame」, binary/LFS/submodule/symlink skip, `needs_manual_load` interactive bar, `blocked_too_large` byte-size vs line-count notice with NO load button, and non-blocking inline error notice +「重试」).
  - `src/components/diff/DiffRendererAdapter.tsx` + `DiffRendererAdapter.test.tsx`: Clean dual-path switch — when `blameEnabled` is falsy, `@pierre/diffs` renders 100% unchanged and issues `0` `get_diff_file_blame` calls; when `blameEnabled` is true (or `prefetchedBlame` is supplied), renders `BlameDiffRenderer` (including `ExpandedFile` full-context loading when `collapseUnchanged = false`).
  - `src/features/diff/diffStore.ts`, `ScopeBar.tsx`, `FileActions.tsx`, `DiffWorkbench.tsx`, `workbench.css`, `diff.test.tsx`: Add `diffBlameEnabled` (default `false`, persisted in `uiPrefs`) to `diffStore` (hooking `invalidateRepoCache` → `useBlameStore.getState().evictAll()`) and `ViewOptions` (`data-testid="toggle-diff-blame"`, label「行提交者 (Blame)」); wire active-file-only Blame in default `viewMode = 'continuous'` (non-active cards stay on `@pierre/diffs` with 1-click「聚焦并加载 Blame」pill); render `MM` (`file.staged && file.unstaged`) files with `HunkStageControls` above ONE combined `HEAD→WT` diff (`file.patchText`) when Blame is ON; wire `CommitBlamePopover`「查看此提交」through `guardDiffNavigation` to `scope = { kind: 'commit', sha }`; remove BOTH legacy `blame_drawer` buttons (`DiffWorkbench.tsx:1043-1045`, `FileActions.tsx:47`) while preserving `history_drawer` (`FileActions.tsx:53-54`, `DiffWorkbench.tsx:1132-1187`); remove ALL 13 `mode === 'all_dirty'`, `mode !== 'all_dirty'`, and `allDirtyFiles` branches in `DiffWorkbench.tsx` (`L183–883`, incl. `get_all_dirty_diff` at `L328` and `diff-no-worktree`「返回收件箱」at `L853–883`, replacing with clean project-tree selection guidance so `TASK-005` can cleanly delete `'all_dirty'` from `ActiveWorkbenchMode` without TS2367).
  - `src/features/files-blame/FileViewerWithBlame.tsx`, `FilesBlameSlot.tsx`, `blameHistory.test.tsx`: Reuse `src/utils/codeTokenizer.ts` in `FileViewerWithBlame.tsx`; hide `drawer-switch-blame` inside `history_drawer` (`FilesBlameSlot.tsx:287-336`, Approval Condition #3) while keeping `⌘P` `files_tab` Blame & file/line history 100% intact.
- May change: CSS styles in `src/components/diff/BlameDiffRenderer.css` and `src/features/diff/workbench.css`.
- Must not change: `src/App.tsx`, `src/features/radar/*`, `src/features/graph/*`, `src/features/prototype/*`, `src-tauri/**`, or any protected file.

## Planned Steps

1. Open worktree `../wa-diff-ux-v3-wt-003` on `feat/ux-v3-task-003-blame-diff-and-workbench` from `main` (post-`GATE-001`) and record `tickets.py branch`.
2. Build `blameStore.ts` + `blameStore.test.ts` (24-entry LRU, overwrite on manual load, concurrency cap, cancellation, eviction).
3. Build `CommitBlamePopover.tsx`, `BlameDiffRenderer.tsx`, `BlameDiffRenderer.css`, and wire dual-path `DiffRendererAdapter.tsx` + `DiffRendererAdapter.test.tsx`.
4. Wire `diffStore.ts`, `ScopeBar.tsx`, `FileActions.tsx`, `DiffWorkbench.tsx`, `FileViewerWithBlame.tsx`, and `FilesBlameSlot.tsx` (removing both legacy `blame_drawer` buttons & `drawer-switch-blame` in `history_drawer`, keeping `history_drawer` & `⌘P` Blame).
5. Expand `diff.test.tsx` and `blameHistory.test.tsx` (net line delta `≥ 0`), run all inner-loop checks, record `tickets.py task TASK-003 --status Done`, commit cleanly with ticket events, and merge to `main`.

## Tests and Evals

- Test files to add/update: `src/components/diff/blameStore.test.ts`, `src/components/diff/DiffRendererAdapter.test.tsx`, `src/features/diff/diff.test.tsx`, `src/features/files-blame/blameHistory.test.tsx` (all in Expected write set)
- Test layers & real/mock boundary: Unit + Functional (real React + Zustand + `@tanstack/react-virtual` in happy-dom; Tauri `invoke` mocked)
- Commands:
  - `bun test src/components/diff/ src/features/diff/diff.test.tsx src/features/files-blame/blameHistory.test.tsx` → 0 failed
  - `bun run typecheck && bun run lint && bun test src/` → 0 errors, 0 failed
- Required cases: `diffBlameEnabled` defaults OFF issuing `0` `get_diff_file_blame` calls; toggling ON persists independently of `commitDetailBlameEnabled`; `continuous` mode fetches Blame ONLY for active file and renders「聚焦并加载 Blame」on non-active cards; `Split` dual-side & `Unified` single-side alignment under `wordWrap = true`/`false`; `MM` partially-staged combined `HEAD→WT` alignment + `staged_patch` fallback `'add'` lines as「未提交」; `collapseUnchanged = false` full-context alignment + graceful failure fallback; committed added vs uncommitted staged-added (`status === 'added' && newRef == null` →「未提交」); deleted, renamed (`oldPath`), root commit, untracked, conflicted, shallow (`^`), `needs_manual_load` (and LRU overwrite after confirm), `blocked_too_large` (byte-size vs line-count notice, no button), error notice + retry; click popover Copy SHA &「查看此提交」with `guardDiffNavigation`; rapid file-switch stale cancellation (`NFR-004`); absence of `file-blame-btn-*`, `FileMenu` Blame, and `drawer-switch-blame` in `history_drawer`, with `查看文件历史` and `⌘P` `files_tab` passing; absence of `diff-no-worktree`「返回收件箱」.
- Deferred to Verifying (independent-test): Playwright WebKit real-browser geometry/pixel-alignment screenshots (`AC-009`), real 30-repo Blame memory/scroll benchmark (`AC-008`), and end-to-end `wa-diff-ux-v3.spec.ts` (`TASK-007`).
- Pass thresholds: 100% tests pass, 0 type/lint errors, 0 leaked 9-family spec IDs, net test line delta `≥ 0`.

## Completion Evidence

Commit SHA on `feat/ux-v3-task-003-blame-diff-and-workbench`, exact output of all test/typecheck/lint commands, exported `DiffRendererAdapterProps` Blame interface summary for `TASK-004`, and `tickets.py task TASK-003 --status Done` event.

## Stop Conditions

Pause and escalate if: `BlameDiffRenderer` breaks `InlineEditSlot` conflict guards, `HunkStageControls`, or `wa-diff:select-line-range` annotation creation; or if `DiffWorkbench` props need breaking changes affecting `src/App.tsx` prior to `TASK-005`.

## Risks and Escalation

- Risk: Line-range selection or `HunkStageControls` regressions inside `BlameDiffRenderer` when Blame is ON. Mitigation: Cover selection, hunk staging, and `InlineEditSlot` toggle directly in `diff.test.tsx`. Escalate to Coordinator if any prop change affects `TASK-004` or `TASK-005`.

## Required Handoff

Return the standard agent execution report documenting exact `DiffRendererAdapter` / `BlameDiffRenderer` props (`prefetchedBlame`, `onInspectCommit`, `compactBlame`) for `TASK-004`, test pass counts, and merge readiness.

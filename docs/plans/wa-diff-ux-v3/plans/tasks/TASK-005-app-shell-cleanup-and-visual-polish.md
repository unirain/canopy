# Task Plan: Root App Shell Assembly, Legacy Inbox/Shim Cleanup, Zero-Leak Audit & Multi-Resolution Visual Polish

ID: TASK-005
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-001, FR-002, FR-003, FR-004, FR-005, FR-009, BR-002, BR-003, BR-004, DR-002, IR-004, SEC-002, AI-001, NFR-003, DEC-001, DEC-004
Depends on: TASK-002, TASK-003, TASK-004
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: lim
Agent role/runtime: Frontend Shell Integration & Visual Polish Builder (local Antigravity subagent / Codex)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-005-app-shell-cleanup-and-polish`
Worktree: `../wa-diff-ux-v3-wt-005`
Expected write set: `src/App.tsx`, `src/App.test.tsx`, `src/index.css`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/utils/uiPrefs.ts`, `src/utils/uiPrefs.test.ts`, `src/i18n/zhCN.ts`, `src/features/radar/AllDirtyAggregator.tsx`, `src/features/radar/inbox.css`, `src/features/radar/radarStore.ts`, `src/features/radar/RadarSidebar.tsx`, `src/features/radar/IntakeConfirmSheet.tsx`, `src/features/radar/radar.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: Finalized `IR-004` (`AppMenuAction` without `'focus_inbox'`, `ActiveWorkbenchMode` without `'all_dirty'`), finalized `DR-002` (`UiPrefs` without `sidebarFilter`), `NotesDrawer` visible reachability when `worktree === null`
Delegation level: D2
Monitoring level: M1
Supervision units: 1.0
Overnight-safe: No
Integration target/owner: `main` / `lim` (via Coordinator)
Human checkpoint: Escalate only if `GATE-002` fails (e.g., unresolved `1024×680` visual overlap or Blame-row misalignment)

## Objective

Assemble the unified `src/App.tsx` workspace shell without Review Inbox (`AllDirtyAggregator`), wire `Cmd+1` (`toggle_dirty_filter`), recovery screens (with visible `批注 (⌘⇧N)`), and `CommitGraphView` WIP expand, delete `AllDirtyAggregator.tsx`/`inbox.css` and all temporary v2 compatibility shims, run the 9-family zero-leak audit, and execute a 2–3 round Playwright WebKit visual feedback loop across `1024×680`, `1280×800`, and `1440×900` Light & Dark (`GATE-002`).

## Execution Context

- Depends on `TASK-002`, `TASK-003`, and `TASK-004` all merged cleanly on `main`.
- Sole task allowed to modify `src/App.tsx`, `src/index.css`, and delete `AllDirtyAggregator.tsx`/`inbox.css` + temporary v2 shims in `ipc.ts`/`slots.ts`/`uiPrefs.ts`/`zhCN.ts`/`radarStore.ts`/`RadarSidebar.tsx`/`IntakeConfirmSheet.tsx` and wire cross-module `useBlameStore` cache eviction (`BR-004`).

## Implementation Boundary

- Must change:
  - `src/App.tsx` & `src/index.css`: Remove `AllDirtyAggregator` import and `mode = 'all_dirty'`; default `mode` to `'diff'` and auto-resolve target worktree via `resolveTargetWorktree` (`BR-002`), persisting `lastSelectedWorktreeId` on selection; wire `roots.length > 0 && repoIds.length === 0` empty-monitored-root recovery screen（「监控目录中暂未发现 Git 仓库」+「重新扫描」「管理监控目录 (`⌘,`)」「选择文件夹或仓库… (`⌘O`)」「批注 (`⌘⇧N`)」）and all-missing-repos recovery screen（「所有已添加仓库当前均找不到，请在左侧重新定位或添加新仓库」+「选择文件夹或仓库… (`⌘O`)」「批注 (`⌘⇧N`)」); replace unavailable inline-edit draft banner「返回收件箱」(`App.tsx:191`) with「切换到其他 Worktree」(or「放弃草稿并返回引导态」when none available, respecting `guardDiffNavigation`); replace `'focus_inbox'` with `'toggle_dirty_filter'` (`Cmd+1`) in both Tauri `app-menu-action` and non-Tauri shortcut map; pass `onExpandWip` (`mode = 'diff', scope = uncommitted`) to `CommitGraphView`; keep `NotesDrawer` mounted and reachable with `worktree = null` (`全部仓库`) when no worktree is available.
  - Cross-module `useBlameStore` cache eviction wiring (`BR-004`): wire `RadarSidebar.tsx` (`worktree-changed` → `evictWorkingTree(payload.worktreePath)` or `evictAll()` on overflow rescan), `radarStore.ts` (`refreshWorkspace` → `evictAll()`, `removeRepo` → `evictRepo(removedPaths)`), and `App.tsx` (`⌘R` `refresh_workspace` → `invalidateRepoCache()` cascading to `evictAll()`).
  - Final contract cleanup: remove temporary deprecated `'focus_inbox'` from `src/types/ipc.ts`, `'all_dirty'` and `allDirtyFiles` from `src/types/slots.ts`, `sidebarFilter` shim from `src/utils/uiPrefs.ts` & `uiPrefs.test.ts`, obsolete `zhCN.inbox`/`zhCN.pending` keys from `src/i18n/zhCN.ts`, and temporary `AllDirtyAggregator` state & `loadAllDirtyDiff` shim from `src/features/radar/radarStore.ts`; delete obsolete `src/features/radar/AllDirtyAggregator.tsx` and `src/features/radar/inbox.css`; remove temporary optional `onSelectAllDirty` prop from `RadarSidebar.tsx` and `IntakeConfirmSheet.tsx`, and replace obsolete `AllDirtyAggregator` tests in `src/features/radar/radar.test.tsx` with `useBlameStore` eviction & tree/routing assertions while ensuring net line delta `≥ 0` across the ticket.
  - `src/App.test.tsx`: Update and expand unit/functional tests covering direct startup worktree landing, `Cmd+1` `toggle_dirty_filter`, empty-root & all-missing recovery screens with visible `批注` button opening `NotesDrawer`, unavailable draft「切换到其他 Worktree」/「放弃草稿并返回引导态」, and Commit Graph `onExpandWip` (net line delta `≥ 0`).
  - Multi-resolution visual feedback loop (`testing-boundaries.md` Section 5): Capture and inspect 2–3 rounds of real Playwright WebKit screenshots across `1024×680`, `1280×800`, and `1440×900` (Light & Dark) covering Project Tree, `仅看有改动`, Commit Graph master-detail split (normal + off-page + WIP), Main Diff Blame ON (`Split` + `wordWrap = true` and `Unified`) + `CommitBlamePopover`, and empty-root/all-missing recovery; save screenshots strictly locally under `.codex/tickets/reviews/screenshots/wa-diff-ux-v3-task005-*.png` (never commit); fix any CSS clipping, overflow, or Blame-row wrap misalignment discovered.
- May change: Global layout tokens and responsive clamping rules in `src/index.css`.
- Must not change: `src-tauri/**`, `tests/outer-loop/**`, `src/features/diff/*`, `src/features/graph/*`, `src/components/diff/*`, or any protected file.

## Planned Steps

1. Open worktree `../wa-diff-ux-v3-wt-005` on `feat/ux-v3-task-005-app-shell-cleanup-and-polish` from `main` (post-`TASK-002`/`TASK-003`/`TASK-004`) and record `tickets.py branch`.
2. Rewrite `src/App.tsx` and polish `src/index.css`; wire cross-module `useBlameStore` eviction in `RadarSidebar.tsx`, `radarStore.ts`, and `App.tsx`; delete `AllDirtyAggregator.tsx` and `inbox.css`; drop temporary v2 shims from `ipc.ts`, `slots.ts`, `uiPrefs.ts`, `zhCN.ts`, `radarStore.ts`, `RadarSidebar.tsx`, and `IntakeConfirmSheet.tsx`.
3. Update `src/App.test.tsx`, `src/utils/uiPrefs.test.ts`, and `src/features/radar/radar.test.tsx` maintaining net line delta `≥ 0`.
4. Run 9-family spec-ID + `scope: uncommitted` zero-leak scan across `src/**/*.tsx`, run full frontend verification (`typecheck`, `lint`, `test`, `test:functional`, `build`), and complete 2–3 rounds of Playwright WebKit multi-resolution Light/Dark visual checks (`GATE-002`).
5. Record `tickets.py task TASK-005 --status Done`, commit cleanly with ticket events (excluding `.codex/`), and merge to `main`.

## Tests and Evals

- Test files to add/update: `src/App.test.tsx`, `src/utils/uiPrefs.test.ts`, `src/features/radar/radar.test.tsx` (all in Expected write set)
- Test layers & real/mock boundary: Unit + Functional (happy-dom with mocked Tauri IPC) + Visual Feedback Loop (real Playwright WebKit against local Vite dev/preview server, saving screenshots under `.codex/tickets/reviews/screenshots/`)
- Commands:
  - `bun run typecheck && bun run lint && bun test src/ && bun run test:functional && bun run build` → 0 errors, 0 failed
  - Static leak scan: `rg -n "\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}\b|scope:\s*uncommitted" src/ --glob '!src/features/prototype/**' --glob '!src/i18n/zhCN.ts' --glob '!**/*.test.*'` → 0 matches
- Required cases: Direct startup to persisted `lastSelectedWorktreeId` or first tree worktree; `Cmd+1` toggles `dirtyOnly` in both Tauri menu & browser keyboard paths; empty monitored root & all-missing-repos render clean recovery guides with visible `批注 (⌘⇧N)` opening `NotesDrawer` (`全部仓库`); unavailable inline-edit draft preserves text and offers「切换到其他 Worktree」; `worktree-changed` / `refreshWorkspace` / `removeRepo` / `⌘R` evict `useBlameStore` cleanly (`BR-004`); zero `AllDirtyAggregator`, `focus_inbox`, `sidebarFilter`, `file-blame-btn-*`, or `drawer-switch-blame` remnants; 0 console errors & 0 layout collisions across `1024×680`, `1280×800`, `1440×900` Light & Dark.
- Deferred to Verifying (independent-test): Full outer-loop Playwright E2E suites (`wa-diff-ac.spec.ts`, `wa-diff-ux-v2.spec.ts`, `wa-diff-ux-v3.spec.ts`) and fresh outer-loop screenshots (`TASK-007`).
- Pass thresholds: All `GATE-002` checks green, 0 leaked spec IDs, 0 visual overlaps/clipping/misaligned Blame rows, net test line delta `≥ 0` on all modified test files.

## Completion Evidence

Commit SHA on `feat/ux-v3-task-005-app-shell-cleanup-and-polish`, exact command outputs, leak-scan 0-hit output, local screenshot paths under `.codex/tickets/reviews/screenshots/`, and `tickets.py task TASK-005 --status Done` event.

## Stop Conditions

Pause and escalate if: any `1024×680` layout cannot avoid clipping/overlap without changing `BR-003` clamps; any Blame row misaligns under `wordWrap = true` in real WebKit; or net test line delta would turn negative.

## Risks and Escalation

- Risk: WebKit-specific flex/grid wrapping differences compared to happy-dom tests. Mitigation: Explicitly inspect real Playwright WebKit screenshots across all 6 viewport/theme combinations and iterate 2–3 rounds before declaring `GATE-002`. Escalate to `lim` only if a spec tradeoff is required.

## Required Handoff

Return the standard agent execution report summarizing visual loop adjustments, screenshot paths, leak-scan verification, and `GATE-002` clearance for `TASK-006`.

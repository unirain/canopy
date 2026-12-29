# Task Plan: Onboarding, Denoised Radar Sidebar, Review Inbox & Decoupled 3-Tab Preferences

ID: TASK-002
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-001, FR-002, FR-007, FR-009, BR-004, DR-001, IR-001, IR-002, OBS-001, OBS-002, DEC-001, DEC-002, DEC-005
Depends on: GATE-001
Parallel group: PG-001
Parallelization class: Parallel-coordinated
Primary engineer: lim (AI delegate: Coordinating Agent)
Agent role/runtime: Frontend UX Builder (local subagent)
Agent collaboration pattern: Independent builder
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-002-onboarding-radar-inbox-prefs
Worktree: ../wa-diff-ux-wt-002
Expected write set: `src/features/radar/*`, `src/features/diagnostics/*`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, `src/utils/uiPrefs.ts`, `src/features/radar/radarStore.ts` (frozen exports for `TASK-003`: `hasActiveConflict`, `isTauriRuntime`, `useRadarStore` fields `editors`, `defaultEditorId`, `loadEditors`, `saveDefaultEditor`, `reposById`, `byWorktreeId`), `src/features/commit-drawer/commitStore.ts` (consumed by `DiagnosticsDrawer`: `extractLockPathFromText`, `normalizeAppError`, `useCommitStore.lastError`)
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (audited at GATE-002 & Verifying)

## Objective

Build the honest zero-repo onboarding experience and multi-parent intake confirmation sheet, redesign `RadarSidebar` into a denoised `待处理 / 全部` inbox list with strict `BR-004` ordering and native-Finder `Relocate`, unify `AllDirtyAggregator` (`待审改动收件箱`) with clean review-only topbar chrome, and decouple Preferences (`⌘,`) into a calm 3-tab macOS settings sheet housing workspace roots, default editor, and diagnostics/logs (`⌘⌥D`) in Simplified Chinese with zero leaked spec IDs.

## Execution Context

- Consumes frozen `IntakeOutcome` / `pick_folders_for_intake` / `confirm_workspace_intake` / `cancel_workspace_intake` / `pick_folder_for_relocate` contracts, `src/i18n/zhCN.ts`, and `src/utils/uiPrefs.ts` landed in `TASK-001` (`GATE-001`).
- Replaces manual path inputs and mixed editor settings in `src/features/radar/WorkspaceSettingsModal.tsx` and fixes the misleading `"All working trees are clean"` empty state in `src/features/radar/AllDirtyAggregator.tsx:1344-1370`.
- Eliminates leaked `scope: uncommitted` (`AllDirtyAggregator.tsx:494,1234`), `DR-002` tooltip (`AllDirtyAggregator.tsx:492`), and `OBS-002`/`OBS-003` labels (`DiagnosticsDrawer.tsx:323,523`).

## Implementation Boundary

- Must change:
  - Update `src/features/radar/radarStore.ts`: replace raw-path workspace actions with `IR-001`/`IR-002` native intake actions (`pickFoldersForIntake`, `confirmWorkspaceIntake`, `cancelWorkspaceIntake`, `pickFolderForRelocate`, `handleDropIntake`), switch sidebar filter to `'pending' | 'all'` (`待处理` default) persisted via `patchUiPrefs` in `src/utils/uiPrefs.ts` (sharing Diff view options via `readUiPrefs`/`patchUiPrefs` so Inbox and single-worktree view prefs never clobber each other), implement `BR-004` deterministic 4-tier sorting (Tier 0 Conflict → Tier 1 `Missing on Disk` → Tier 2 Dirty/Notes → Tier 3 `ahead > 0`, alphabetical tie-break), and preserve all frozen cross-lane store exports consumed by `TASK-003` (`hasActiveConflict`, `isTauriRuntime`, `editors`, `defaultEditorId`, `loadEditors`, `saveDefaultEditor`, `reposById`, `byWorktreeId`).
  - Create `src/features/radar/OnboardingEmptyState.tsx` (centered zero-repo onboarding with `选择文件夹或仓库…` and drag-drop hint; zero diff toolbars, zero clean checkmark) and `src/features/radar/IntakeConfirmSheet.tsx` (parent preview with repo/worktree count, `持续自动监控此目录` default-checked toggle, optional subset checkboxes, 100-repo truncation banner, skipped-item notices, and cancel token cleanup).
  - Refactor `src/features/radar/RadarSidebar.tsx`: single `待审改动` Inbox entry with total dirty count, search + `+` native picker button, `待处理 / 全部` 2-segment toggle, calm 2-line worktree rows with trailing dirty count and semantic dots (red conflict, blue notes), single-line `Missing on Disk` popover offering native-Finder `重新定位…` & `移除`, trailing refresh icon button with Chinese tooltip for non-local volumes, and footer `⚙ 设置` trigger.
  - Refactor `src/features/radar/AllDirtyAggregator.tsx`: render `OnboardingEmptyState` when 0 repos exist (never fake clean); when dirty repos exist, render single-row Inbox topbar (aggregate stats, repo filter pills, compact `⚙` View Options popover synced with `uiPrefs.ts`, cross-repo `批注 (N)` toggle), review-only file tree + virtualized Diff cards (`已审阅`, inline annotations via shared `scope_key = uncommitted`, 1-click `在外部编辑器打开`, 1-click `进入此 Worktree`), zero cross-repo Stage/Discard, and zero `scope: uncommitted` / `DR-002` leaks.
  - Create `src/features/radar/PreferencesModal.tsx` (decoupled 3-tab sheet implementing `PreferencesModalProps`: `仓库与监控目录`, `外部编辑器` hiding raw `/Applications/...` paths in tooltip, `运行状态与日志` embedding clean Chinese diagnostics view; accepts `initialTab: 'repos' | 'editor' | 'diagnostics'` for `⌘,` vs `⌘⌥D`), delete obsolete `src/features/radar/WorkspaceSettingsModal.tsx` (avoiding dead code and stale `FR-021` comment), and refactor `src/features/diagnostics/DiagnosticsDrawer.tsx` into a clean embeddable Chinese `DiagnosticsPanel` (retaining a backward-compatible `DiagnosticsDrawer` export shim so untouched `src/App.tsx` compiles until `TASK-005`) with zero `OBS-002`/`OBS-003` labels.
  - Update `src/features/radar/radar.test.tsx` to cover all new onboarding, intake, sorting, Inbox, and Preferences flows.
- May change: Helper components/hooks inside `src/features/radar/*` and `src/features/diagnostics/*`.
- Must not change: Any Rust file, `src/App.tsx`, `src/types/*`, `src/i18n/zhCN.ts`, or peer-lane feature directories (`src/features/diff/*`, `src/features/commit-drawer/*`, `src/features/git-ops/*`, `src/features/review/*`, `src/features/graph/*`, `src/features/files-blame/*`, `src/features/inline-edit/*`).

## Planned Steps

1. Update `src/features/radar/radarStore.ts` with `IR-001`/`IR-002` intake state, `pending`/`all` filter persistence, and `BR-004` 4-tier sort helpers.
2. Build `OnboardingEmptyState.tsx`, `IntakeConfirmSheet.tsx`, and 3-tab `PreferencesModal.tsx` + refactored Chinese `DiagnosticsDrawer.tsx` (`DiagnosticsPanel`) with zero leaked spec IDs.
3. Refactor `RadarSidebar.tsx` and `AllDirtyAggregator.tsx` to the calm macOS design using `src/i18n/zhCN.ts` and removing `WorkspaceSettingsModal` manual-path forms.
4. Update `src/features/radar/radar.test.tsx` and execute 2–3 rounds of Vite/Playwright visual screenshots (light & dark, `1280×800` & `1440×900`) for onboarding, intake preview, Inbox, and 3-tab Preferences, saving PNGs to `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-task002-*.png`.
5. Run typecheck, lint, and unit/functional tests and commit with `task` event.

## Tests and Evals

- Test files to add/update: `src/features/radar/radar.test.tsx`
- Test layers & real/mock boundary: `Unit` + `Functional`; real Zustand `radarStore` + real React components with mocked typed Tauri IPC (`pick_folders_for_intake`, `confirm_workspace_intake`, `cancel_workspace_intake`, `pick_folder_for_relocate`, `get_all_dirty_diff`, `get_diagnostics_snapshot`); never mock away sorting/classification/UI state rules.
- Commands: `bun run typecheck && bun run lint && bun test src/features/radar/radar.test.tsx` → exit `0`, 0 failures, 0 leaked spec IDs in `src/features/radar/` & `src/features/diagnostics/`.
- Required cases: Zero-repo honest onboarding renders without diff toolbar or clean checkmark; single-repo intake commits directly without modal; parent-folder intake renders confirmation sheet with truncation banner & skipped notices; cancel invokes `cancel_workspace_intake`; `待处理` vs `全部` filtering & exact `BR-004` 4-tier ordering (Conflict → Missing → Dirty/Notes → Ahead → alpha); `Missing on Disk` triggers `pick_folder_for_relocate`; non-local volume shows trailing refresh icon; Inbox exposes View Options + Notes + Viewed + Jump-to-Worktree without Stage/Discard; 3-tab Preferences opens to `repos` (`⌘,`) or `diagnostics` (`⌘⌥D`) with 0 `FR-`/`DR-`/`OBS-`/`scope: uncommitted` strings in DOM text and tooltips.
- Deferred to Verifying (independent-test): Full-app cross-module E2E (`AC-001`, `AC-003`, `AC-007`) and multi-resolution bounding-box collision checks (`TASK-007`).
- Pass thresholds: All unit/functional tests pass, 0 TS/ESLint errors, 0 leaked spec IDs, 2–3 round visual screenshots verified clean.

## Completion Evidence

Commit SHA on `feat/ux-task-002-onboarding-radar-inbox-prefs`, test/lint/typecheck outputs, local screenshot paths under `.codex/tickets/reviews/screenshots/`, and structured execution report.

## Stop Conditions

- Any missing field in frozen `src/types/ipc.ts` or `src/i18n/zhCN.ts` requiring contract amendment (stop and report to Coordinating Agent rather than editing shared contract files out-of-lane).
- Any visual overflow or unreadable truncation at `1024×680` or `1280×800`.

## Risks and Escalation

- **Risk**: `AllDirtyAggregator` rendering subtle style mismatches vs single-worktree `DiffWorkbench` built in `TASK-003`. **Mitigation**: Use shared `src/index.css` semantic variables and consistent card-header layout aligned in `TASK-005` shell polish. **Escalation**: Coordinating Agent.

## Required Handoff

Return the standard agent execution report to Coordinating Agent for review and integration onto `main`.

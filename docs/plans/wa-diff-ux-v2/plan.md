# Improvement Execution Plan: wa-diff UX 体验与交互架构重构 (v2)

ID: IMPR-001
Type: Improvement
Status: Approved
Version: 0.2
Owner: lim (local macOS developer & sole decision owner)
Intent: [docs/plans/wa-diff-ux-v2/intent.md](intent.md) (Approved, sha256: `c5ef0da93ce53cff88d15e02e7a945a294d8c0c9acaba448a20e51eb1a4caf58`)
Specification: [docs/plans/wa-diff-ux-v2/spec.md](spec.md) (Approved, sha256: `e89645f6e72a65b1d7535aa3ffc8c085e536387499d9a552621f1914ca1f5c6b`)
Specification version: 0.2
Repository: `/Users/lim/workspace/code/unirain/wa-diff` (local Git repository, branch `main`)
Base revision: `ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd`
Verification tier: standard
Verification tier rationale: Multi-TASK cross-layer UX redesign touching Rust native dialog/drop/menu IPC, SEC-001/SEC-002 security boundaries (FU-001/FU-002), and every user-facing React workbench surface requires full dual-loop independent testing, multi-resolution visual verification, and pure read-only audit.
Last updated: 2026-12-29

## Planning Objective

Deliver `wa-diff-ux-v2` (`IMPR-001`), transforming `wa-diff-v1` from an ~38-control engineering console into a calm, focus-driven macOS multi-project code review inbox (`待审改动收件箱`) while honoring 100% of approved `spec.md` v0.2 requirements (`FR-001`–`FR-010`, `BR-001`–`BR-005`, `DR-001`–`DR-002`, `IR-001`–`IR-004`, `SEC-001`–`SEC-003`, `AI-001`, `NFR-001`–`NFR-005`, `OBS-001`–`OBS-002`, `AC-001`–`AC-012`), all 5 ratified decisions (`DEC-001`–`DEC-005`), and all 4 mandatory approval conditions recorded on `spec.md` v0.2:

- **Target UX & security delta**: One-step macOS native Finder & window drag-drop onboarding backed by Rust-owned OS-authorized `intake_token` (`DEC-003`, `SEC-001`); default `待审改动收件箱` launch and denoised `待处理 / 全部` sidebar (`DEC-002`); single-row `≤ 5`-anchor single-worktree topbar with L1/L2/L3 popovers (`DEC-001`); GitHub-Desktop-style bottom-left embedded Commit box + exclusive right Review Notes drawer (`DEC-004`); in-place file/untracked-directory/hunk `Discard` and Commit Graph `Revert`; decoupled 3-tab Preferences (`⌘,`), native macOS menu bar & single-owner shortcuts (`⌘O`, `⌘,`, `⌘R`, `⌘1`, `⌘P`, `⌘⇧N`, `⌘⌥D`, `⌘⇧A`), hidden production `Bench`/`Diagnostics`, zero leaked 9-family spec IDs; unified Simplified Chinese UI with standardized English Git glossary (`DEC-005`); and closure of `wa-diff-v1` security follow-ups `FU-001` & `FU-002` (`SEC-002`).
- **Invariants & regression boundary**: All 8 `wa-diff-v1` capabilities stay reachable; existing SQLite `wa-diff.db` (`workspaces`, `repos`, `viewed_states`, `annotations`, `preferences`) upgrades with zero migration or data loss; target repos stay 100% clean (`git fsck` clean, zero metadata/temp files); `capabilities/default.json` stays `"core:default"` only and CSP keeps `connect-src 'none'`; 30-repo 5-run benchmark stays within `coldStart p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `phys_footprint max ≤ 300.0 MB`, `scroll2000 maxFrame ≤ 100.0 ms`, and 30-repo bounded parent pre-scan `p95 ≤ 1500 ms`; zero clipped or overlapping controls across `1024×680`, `1280×800`, and `1440×900` in light and dark modes.

## Approved Inputs and Baseline

- **Approved specification & intent**:
  - `docs/plans/wa-diff-ux-v2/intent.md` (Approved 2026-12-28, `sha256: c5ef0da93ce53cff88d15e02e7a945a294d8c0c9acaba448a20e51eb1a4caf58`).
  - `docs/plans/wa-diff-ux-v2/spec.md` v0.2 (Approved 2026-12-28, `sha256: e89645f6e72a65b1d7535aa3ffc8c085e536387499d9a552621f1914ca1f5c6b`, committed at `ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd`), ratifying `DEC-001`–`DEC-005` and 4 mandatory planning conditions:
    1. Include `⌘⇧A` (`create_annotation`) in `FR-008` `MenuBuilder` single-owner list, gate `app-menu-action: create_annotation` on `!isEditableTarget(document.activeElement)`, and restrict `ReviewOverlaySlot.tsx` WebView `keydown` handler for `⌘⇧A` to non-Tauri runtimes.
    2. Add backward-compatible optional `untrackedDirs?: string[]` to `DiffBundle` (computed in Rust against tracked repo files) so `FR-005` directory-node `将未跟踪目录移到废纸篓…` only renders on purely untracked directories.
    3. Enforce full 9-family (`FR-|BR-|DR-|IR-|SEC-|NFR-|OBS-|AC-|DEC-`) + `scope: uncommitted` + `title`/`aria-label` tooltip auditing across all 9 baseline leaking UI files and replacement components in `OBS-001`/`AC-004`.
    4. Use deterministic sorted BFS traversal in `discover_repos_under_root` (`BR-001`) so the 100-repo cap selects identical repositories during pre-scan preview and continuous workspace scan.
  - Parent baseline: `docs/plans/wa-diff-v1/spec.md` v0.2 (Approved) and `docs/plans/wa-diff-v1/plan.md` v0.2 (Approved; `wa-diff-v1` installed at `/Applications/wa-diff.app` at commit `3fa8ac7`).
- **Verified current measurements & host baseline (`Observed` at `ecd820d`)**:
  - Host: macOS `26.5.1` Apple Silicon (`arm64`), `rustc 1.101.0`, `Apple Git 2.50.1`, `Bun 1.3.5`, `@tauri-apps/cli 2.13.1`, `@playwright/test 1.52.0`.
  - Performance baseline (`.codex/tickets/reviews/wa-diff-v1-bench-outer-loop-r2.json`, 5 runs on 30-repo / 34-worktree / 10-dirty local APFS fixture): cold start `p50 = 722 ms / p95 = 1285 ms`, incremental refresh `p50 = 334 ms / p95 = 340 ms`, idle `phys_footprint` max `152.35 MB` (Rust `responsible_pid`) / `212.50 MB` (`footprint` CLI), 2,000-line Diff scroll max frame `2.0 ms`.
  - Automated test baseline (`.codex/tickets/reviews/wa-diff-v1-check-faa78aed.md`): 130 Rust tests, 53 frontend tests total (49 feature functional + 4 component unit), and 5 Playwright WebKit E2E tests passing.
- **Verified build & check commands (`Observed` in `package.json` & `scripts/`)**:
  - `cargo test --manifest-path src-tauri/Cargo.toml`
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
  - `bun run typecheck` (`tsc --noEmit`), `bun run lint`, `bun test src/`, `bun run test:functional`, `bun run test:e2e`, `bun run build`
  - `bun run tauri build --target aarch64-apple-darwin`
  - `scripts/audit/check_licenses.sh`
  - `scripts/bench/run_30repo_bench.sh --runs 5`
- **Hook-compatible protection rule (`Observed` in `.agents/skills/implementation-check/scripts/pretool_guard.py`)**:
  - `pretool_guard.py` and full-ticket `check_implementation.py` evaluate the **ticket-wide union** of `Protected files/surfaces` across all `TASK-*.md` files. Therefore, every task's machine-parsed `Protected files/surfaces` lists strictly ticket-wide immutable paths (`docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`), while per-task peer-lane boundaries live in `## Implementation Boundary -> Must not change`.
- **Baseline confidence**: High — 100% of existing repository paths, Rust modules, IPC commands, stores, tests, and scripts are directly observed at `ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd`.

## Current-System Findings

- **Backend (`src-tauri/`)**:
  - `src-tauri/Cargo.toml` lacks `tauri-plugin-dialog` (and carries an unused `tracing = "0.1"` warning noted in `wa-diff-v1-check-faa78aed.md:83`); 4 Tauri capability schema JSONs are tracked in Git under `src-tauri/gen/schemas/` and regenerate when plugins are added; `src-tauri/capabilities/default.json` has strictly `"core:default"`; `src-tauri/src/lib.rs:127-185` registers raw-path `add_workspace_root`, `add_repo_path`, `relocate_repo` without `DragDropEvent` or `MenuBuilder`.
  - `src-tauri/src/git/worktree.rs:147-246` implements `is_git_worktree_root` (prefix-only check without verifying resolved `gitdir:` target existence) and unbounded DFS `discover_repos_under_root` (unsorted `fs::read_dir`, called directly by `src-tauri/tests/git_executor_integration.rs:485` expecting an `AppResult` list of `PathBuf`s).
  - `src-tauri/src/diff/service.rs:1100` runs `git status --untracked-files=all`, emitting individual untracked file paths; `DiffBundle` (`src-tauri/src/ipc/types.rs:381-389`, `src/types/ipc.ts:212-219`) does not yet expose `untrackedDirs?: string[]`.
  - `src-tauri/src/commands/mod.rs:195-210` (`validate_new_worktree_target`) uses prefix `starts_with` on `canonical_repo_path.parent()` (`FU-001`); `src-tauri/src/commands/bench.rs:594-635` (`run_bench_scan`) lacks `WA_DIFF_BENCH_ROOT`/registered-root validation and creates a fresh `GitExecutor::new()` (`FU-002`).
  - `src-tauri/tests/workspace_registry_integration.rs` tests `WorkspaceRegistry` Rust methods directly (not the retired Tauri IPC commands), so unregistering raw-path WebView IPC handlers preserves Rust test compatibility cleanly.
- **Frontend (`src/`)**:
  - `src/App.tsx` renders a cluttered topbar (`All Dirty Overview`, `Notes`, `Commit Drawer`, `Diagnostics`, `Bench`) and `.app-bottom-dock` stacking `CommitDrawer` and `DiagnosticsDrawer`.
  - `src/features/radar/` (`RadarSidebar.tsx`, `AllDirtyAggregator.tsx`, `WorkspaceSettingsModal.tsx`, `radarStore.ts`) duplicates `All Dirty Overview`, renders false `"All working trees are clean"` empty state, uses 5 filter chips + dense card badges, and mixes manual path entry with external editor settings.
  - `src/features/diff/ScopeBar.tsx` renders 20+ controls across 2 rows; `src/features/git-ops/GitOpsOverlays.tsx` mounts a fixed bottom-right 9-button floating bar overlapping Diff cards & `NotesDrawer` plus manual Discard/Revert popovers.
  - 11 production UI files leak spec IDs or internal `scope: uncommitted` tokens into visible text or `title` tooltips: `GitOpsOverlays.tsx`, `ExternalOpenMenu.tsx`, `ConfirmModals.tsx`, `CommitDrawer.tsx`, `DiagnosticsDrawer.tsx`, `AllDirtyAggregator.tsx`, `FallbackCards.tsx`, `HunkStageControls.tsx`, `BranchWorktreeControls.tsx`, `DiffWorkbench.tsx` (`L955`: `scope: {rawBundle.scopeKey}`), and `AnnotationThread.tsx` (`L683`: `scope: {scopeKey}`).
  - Parallel `PG-001` feature directories have live cross-store imports that must stay backward-compatible across lanes: `ExternalOpenMenu.tsx:11` and `GitOpsOverlays.tsx:30` import `{ hasActiveConflict, useRadarStore }` from `radarStore.ts`, while `DiagnosticsDrawer.tsx:25` imports `{ extractLockPathFromText, normalizeAppError, useCommitStore }` from `commitStore.ts`.
- **Tests (`tests/outer-loop/e2e/wa-diff-ac.spec.ts`, `src-tauri/tests/outer_loop_ac_regression.rs`)**:
  - Existing outer-loop E2E tests exercise the v1 DOM (`data-testid`, English button labels, `WorkspaceSettingsModal` text inputs, floating `git-ops-toolbar`, `CommitDrawer`); they will be updated cleanly by `independent-test` during `TASK-007` (`Verifying`) while inner-loop unit/functional tests in `src/features/**/*.test.tsx` and `src-tauri/tests/*.rs` are updated alongside code in `TASK-001`–`TASK-005`.

## Measurement and Benchmark Foundation

- **Reproducible performance & memory workload**:
  - Existing 30-repository / 34-worktree / 10-dirty local APFS fixture (`scripts/bench/generate_30repo_fixture.sh` + `scripts/bench/run_30repo_bench.sh --runs 5`) runs unchanged via `WA_DIFF_BENCH_ROOT` → `index.html?mode=prototype`, providing an apples-to-apples before/after comparison against `wa-diff-v1` (`722/1285 ms` cold start, `334/340 ms` refresh, `152.35/212.50 MB` `phys_footprint`, `2.0 ms` scroll).
  - New 5-run Rust integration benchmark inside `src-tauri/tests/workspace_intake_and_hardening_integration.rs` (`TASK-001`) builds a 30-repository APFS parent directory fixture (matching 30 repos with `node_modules`/ignored dirs and depth-5 boundary cases) and asserts deterministic sorted BFS `discover_repos_under_root` completes in `p95 ≤ 1500 ms` (`NFR-003`).
- **UX chrome, leak-audit & visual geometry measurement (`OBS-001`, `NFR-004`)**:
  - Automated static + DOM regex check scans all `src/**/*.tsx` and rendered Playwright DOM text + `title`/`aria-label` attributes for all 9 spec-ID families (`\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}\b`) plus `scope: uncommitted` — pass threshold `= 0` hits.
  - Automated Playwright WebKit geometry assertions verify across `1024×680`, `1280×800`, and `1440×900` (light & dark): single-row topbar `≤ 5` anchor groups, zero horizontal overflow/clipping, zero bounding-box collisions between topbar/file pane/embedded Commit box/Diff canvas/Notes drawer, zero floating bottom GitOps bars, zero bottom-stacked drawers, and `≥ 5` visible file rows above the embedded Commit box (`BR-002`).
  - Inner-loop Builder visual feedback (2–3 rounds per UI task) and outer-loop `independent-test` fresh screenshots save locally under `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-*.png` (never committed).

## Implementation Strategy and Experiments

- **Contract-first backend + shared frontend primitives (`TASK-001` → `GATE-001`)**:
  - Land `tauri-plugin-dialog = "2"` (+ regenerated `src-tauri/gen/schemas/*`), Rust `IntakeRegistry`, `MenuBuilder`, `DragDropEvent`, deterministic sorted BFS discovery (preserving backward-compatible `discover_repos_under_root` wrapper alongside `discover_repos_under_root_bounded`), `DiffBundle.untrackedDirs`, `FU-001`/`FU-002` hardening, AND freeze strictly additive TypeScript contracts (`src/types/ipc.ts`, `src/types/slots.ts` including `WorkbenchTopbarProps`/`PreferencesModalProps`/`IntakeConfirmSheetProps`/`EmbeddedCommitBoxProps`/`hideInternalTopbar`/`hideConflictBanner`/`WA_DIFF_CREATE_ANNOTATION_EVENT`, `src/i18n/zhCN.ts`, and read-merge-write `src/utils/uiPrefs.ts`) first.
  - Early stop-loss check (`GATE-001`) validates `A-UX-01` (`tauri-plugin-dialog` compiles on macOS 26.5.1 under `"core:default"`-only capability with permissive OSS license via `scripts/audit/check_licenses.sh` and `p95 ≤ 1500 ms` 30-repo pre-scan) before frontend lanes start; if `tauri-plugin-dialog` fails compatibility, `DEC-003` fallback switches `pick_folders_for_intake` to direct Rust Objective-C `NSOpenPanel` FFI behind the identical `IR-001` contract.
- **Coordinated, non-overlapping frontend UX lanes (`TASK-002`, `TASK-003`, `TASK-004`)**:
  - Partition write sets cleanly by `src/features/*` directory boundaries while honoring frozen cross-lane store exports (`radarStore.ts` & `commitStore.ts`) and read-merge-write `uiPrefs.ts` patches, plus keeping backward-compatible `CommitDrawer`/`DiagnosticsDrawer` shims and optional `hideInternalTopbar`/`hideConflictBanner` props until `TASK-005` rewrites `src/App.tsx`:
    - `TASK-002` owns `src/features/radar/*` and `src/features/diagnostics/*` (Onboarding, Intake sheet, Denoised Radar, Review Inbox, 3-Tab Preferences, removing obsolete `WorkspaceSettingsModal.tsx`).
    - `TASK-003` owns `src/features/diff/*`, `src/features/commit-drawer/*`, and `src/features/git-ops/*` (5-Anchor Topbar, Embedded Commit Box + legacy `CommitDrawer` export shim, In-Place File/Dir/Hunk Discard, In-Flow Conflict Banner, Floating Bar removal).
    - `TASK-004` owns `src/features/review/*`, `src/features/graph/*`, `src/features/files-blame/*`, `src/features/inline-edit/*`, and `src/components/**` (Commit Graph `Revert`, Exclusive Right Notes Drawer, `⌘⇧A` single-owner guard, Blame/Files/Edit/ErrorBoundary localization & spec-ID/`scope:` scrub).
- **Single shell assembly & geometry polish (`TASK-005` → `GATE-002`)**:
  - Only `TASK-005` modifies `src/App.tsx`, `src/index.css`, and `src/main.tsx` after all 3 feature lanes integrate cleanly on `main`, eliminating merge conflicts on the root shell and validating all 6 scenarios visually across `1024×680`, `1280×800`, and `1440×900` (light & dark).
- **Release packaging before clean-context dual-loop `Verifying` (`TASK-006` → `TASK-007` → `GATE-003`)**:
  - `TASK-006` builds signed `arm64` `.app`, runs license + 5-run 30-repo benchmark, and commits `docs/plans/wa-diff-ux-v2/rollout-checklist.md` BEFORE entering `Verifying`.
  - `TASK-007` executes clean-context Stage 1 `independent-test` (test-only write boundary updating outer-loop Playwright E2E + Rust regression tests & capturing fresh multi-resolution screenshots) followed by Stage 2 pure read-only `implementation-check --expect-fingerprint`.
- **Decision rule**: Accept candidate changes only when all 6 verification layers pass with zero `AC-*` regressions, zero leaked spec IDs, zero geometry collisions at `1024×680`/`1280×800`/`1440×900`, and all 30-repo benchmark metrics remain strictly within `NFR-001`–`NFR-003`; reject/rework on any breach (max 2 automatic rework rounds under test-lock before escalating to `lim`).

## Dependency Graph and Task Plan

| Task | Outcome | Depends on | Parallel group | Write boundary | Owner | D/M |
|---|---|---|---|---|---|---|
| [TASK-001](plans/tasks/TASK-001-rust-intake-menu-hardening-and-contracts.md) | Rust native Finder/DragDrop `IntakeRegistry`, `MenuBuilder`, sorted BFS discovery, `DiffBundle.untrackedDirs`, `FU-001`/`FU-002`, & frozen additive TS IPC/slots/i18n/uiPrefs contracts | None | None | `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/gen/schemas/*`, `src-tauri/src/lib.rs`, `src-tauri/src/ipc/types.rs`, `src-tauri/src/git/worktree.rs`, `src-tauri/src/workspace/*`, `src-tauri/src/commands/workspace.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/commands/bench.rs`, `src-tauri/src/diff/service.rs`, `src-tauri/tests/workspace_intake_and_hardening_integration.rs`, `src-tauri/tests/workspace_registry_integration.rs`, `src-tauri/tests/diff_service_integration.rs`, `scripts/audit/check_licenses.sh`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, `src/utils/uiPrefs.ts`, `src/utils/uiPrefs.test.ts` | `lim` (AI delegate: Coord) | `D2`/`M1` |
| [TASK-002](plans/tasks/TASK-002-onboarding-radar-inbox-and-preferences.md) | Honest zero-repo onboarding, multi-parent intake sheet, denoised `待处理/全部` sidebar, unified Review Inbox, & decoupled 3-tab Preferences (`⌘,`/`⌘⌥D`) | `GATE-001` | `PG-001` | `src/features/radar/*`, `src/features/diagnostics/*` | `lim` (AI delegate: Coord) | `D3`/`M1` |
| [TASK-003](plans/tasks/TASK-003-topbar-embedded-commit-and-inplace-gitops.md) | Single-row 5-anchor topbar, bottom-left embedded Commit box (`BR-002`), in-place file/untracked-dir/hunk `Discard`, in-flow Conflict Banner, & removal of floating GitOps bar | `GATE-001` | `PG-001` | `src/features/diff/*`, `src/features/commit-drawer/*`, `src/features/git-ops/*` | `lim` (AI delegate: Coord) | `D3`/`M1` |
| [TASK-004](plans/tasks/TASK-004-graph-revert-notes-drawer-and-localization.md) | Commit Graph contextual `Revert`, exclusive right Notes drawer, `⌘⇧A` single-owner guard, & Blame/Files/InlineEdit/ErrorBoundary Chinese localization + spec-ID/`scope:` scrub | `GATE-001` | `PG-002` | `src/features/review/*`, `src/features/graph/*`, `src/features/files-blame/*`, `src/features/inline-edit/*`, `src/components/**` | `lim` (AI delegate: Coord) | `D3`/`M1` |
| [TASK-005](plans/tasks/TASK-005-app-shell-menu-wiring-and-visual-polish.md) | Unified 3-column `App.tsx` shell, native macOS menu/drag-drop/shortcut wiring, `.app-bottom-dock` & production `Bench`/`Diagnostics` removal, CSS tokens & multi-res visual loop | `TASK-002`, `TASK-003`, `TASK-004` | None | `src/App.tsx`, `src/App.test.tsx`, `src/index.css`, `src/main.tsx` | `lim` (AI delegate: Coord) | `D2`/`M1` |
| [TASK-006](plans/tasks/TASK-006-release-build-benchmark-and-rollout-prep.md) | Signed `arm64` `.app` build, 5-run 30-repo release benchmark, OSS license check, & `docs/plans/wa-diff-ux-v2/rollout-checklist.md` | `GATE-002` | None | `docs/plans/wa-diff-ux-v2/rollout-checklist.md` | `lim` (AI delegate: Coord) | `D2`/`M1` |
| [TASK-007](plans/tasks/TASK-007-outer-loop-independent-verification.md) | Clean-context `Verifying`: Stage 1 `independent-test` (E2E/regression/visual screenshots, net line delta ≥ 0) → Stage 2 pure read-only `implementation-check --expect-fingerprint` | `TASK-006` | None | `tests/outer-loop/e2e/wa-diff-ac.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts`, `src-tauri/tests/outer_loop_ac_regression.rs` | `lim` (`GATE-003` acceptance) | `D2`/`M1` |

```mermaid
flowchart LR
  T1("TASK-001: Rust Intake/Menu/Hardening & Contracts") --> G1{"GATE-001: Dialog/Bench/Contracts"}
  G1 --> T2("TASK-002: Onboarding/Radar/Inbox/Prefs")
  G1 --> T3("TASK-003: 5-Anchor Topbar/Commit/GitOps")
  G1 --> T4("TASK-004: Graph Revert/Notes/Localization")
  T2 --> T5("TASK-005: App Shell/Shortcuts/Visual Polish")
  T3 --> T5
  T4 --> T5
  T5 --> G2{"GATE-002: UX Shell & Zero-Leak"}
  G2 --> T6("TASK-006: Release .app/30-Repo Bench/Rollout")
  T6 --> T7("TASK-007: Verifying (Test + Audit)")
  T7 --> G3{"GATE-003: Human Release Acceptance"}
```

- **Critical path**: `TASK-001` → `GATE-001` → `TASK-003` → `TASK-005` → `GATE-002` → `TASK-006` → `TASK-007` → `GATE-003`.
- **Why sequential segments cannot move earlier**: `TASK-002`–`TASK-004` depend on frozen `IntakeOutcome` / `DiffBundle.untrackedDirs` / `zhCN.ts` / `uiPrefs.ts` contracts from `TASK-001` and `GATE-001` proving `tauri-plugin-dialog` compiles cleanly on host macOS; `TASK-005` assembles `App.tsx` and global CSS only after all feature components land cleanly; `TASK-006` must commit release artifacts/checklist before `Verifying` (`TASK-007`) so `implementation-check --expect-fingerprint` audits the immutable release candidate `HEAD`.

### GATE-001 — Rust OS Intake, License, Pre-Scan Benchmark & Contract Freeze Gate

- **Depends on**: `TASK-001`
- **Pass criteria**:
  1. `cargo test --manifest-path src-tauri/Cargo.toml` and `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` pass with 0 failures/warnings, including new tests for `IntakeRegistry` (TTL/single-use/unknown rejection), `SEC-001` (retired raw-path WebView IPC), `FU-001`/`FU-002`, sorted BFS `discover_repos_under_root`, and `DiffBundle.untrackedDirs`.
  2. `scripts/audit/check_licenses.sh` passes with 100% permissive OSS licenses including `tauri-plugin-dialog`.
  3. 5-run 30-repo parent pre-scan integration benchmark proves `p95 ≤ 1500 ms` (`NFR-003`) and `src-tauri/capabilities/default.json` remains unchanged (`"core:default"` only).
  4. `bun run typecheck && bun test src/utils/uiPrefs.test.ts` passes cleanly on `main`.
  5. Stop-loss escalation: if `tauri-plugin-dialog` fails to compile or breaks macOS 26.5.1 `"core:default"` least-privilege execution, pause and apply `DEC-003` Objective-C `NSOpenPanel` FFI fallback (escalating to `lim` if spec impact arises).

### GATE-002 — Full UX Shell Integration, Zero Spec-ID Leak & Geometry Gate

- **Depends on**: `TASK-005`
- **Pass criteria**:
  1. `TASK-002`, `TASK-003`, `TASK-004`, and `TASK-005` integrated on `main` with `bun run typecheck && bun run lint && bun test src/ && bun run test:functional && bun run build` green.
  2. Static grep across `src/**/*.tsx` for `\b(?:FR|BR|DR|IR|SEC|NFR|OBS|AC|DEC)-\d{3}\b` and `scope: uncommitted` in rendered JSX/strings/tooltips returns `0` user-facing hits (comments excluded, confirmed in DOM rendering too).
  3. Inner-loop visual screenshots across `1024×680`, `1280×800`, and `1440×900` (light & dark) saved under `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-*.png` show `≤ 5` topbar anchor groups, zero floating bottom bars, zero overlapping drawers, and `≥ 5` visible file rows above the embedded Commit box.

### GATE-003 — Final Human Release Acceptance & 7-Day Dogfooding Start

- **Depends on**: `TASK-007`
- **Pass criteria**:
  1. Stage 1 `independent-test` passes (`verify --stage test --tier standard`) covering `AC-001`–`AC-011` + fresh multi-resolution screenshots + 5-run 30-repo benchmark (`coldStart p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `phys_footprint max ≤ 300.0 MB` Rust & CLI, `scroll2000 maxFrame ≤ 100.0 ms`, pre-scan `p95 ≤ 1500 ms`).
  2. Stage 2 pure read-only `implementation-check --expect-fingerprint` passes (`pass` or `pass-with-followups`, 0 blockers, 0 drift).
  3. `lim` explicitly accepts release, approves backing up v1 `/Applications/wa-diff.app` + SQLite snapshot and installing rebuilt `/Applications/wa-diff.app`, completes Finder/Dock smoke test (`AC-001`, `AC-007`), and starts 7-day dogfooding (`AC-012`).

## Parallel Execution and Capacity

- **Staffing & supervision model** (inherited from `lim`'s ratified `wa-diff-v1` capacity baseline):
  - Sole human owner: `lim` (approves Plan, handles `GATE-001` fallback / `fail-drift` / rework-fuse escalations, and owns `GATE-003` final release acceptance).
  - Delegated local execution: Coordinating Agent (budget: `6` supervision units max, `1` reserved for integration/verification → max `5` active Builder units).
- **Effective concurrency calculation**:
  - Dependency-ready work after `GATE-001`: 3 partitioned tasks (`TASK-002`, `TASK-003`, `TASK-004`).
  - Non-conflicting ownership: 3 disjoint `src/features/*` write sets.
  - Supervision & local macOS review/test capacity ceiling: **2 concurrent local worktree Builder lanes** (`min(2 supervision/integration slots, 3 ready tasks, 3 disjoint write sets, 2 local Vite/Bun test runners) = 2`).
  - **Limiting factor**: Local integration & visual-review bandwidth (`2` max active Builder lanes). Therefore `PG-001` runs `TASK-002` (2 units) + `TASK-003` (3 units) = 5 units concurrently; as soon as the first lane merges to `main`, `TASK-004` (`PG-002`, 2 units) launches in its own fresh worktree (`../wa-diff-ux-wt-004`).
- **Worktree & branch isolation**: Every writing Builder works in its own dedicated worktree and short-lived branch (`../wa-diff-ux-wt-001`..`../wa-diff-ux-wt-007`, `feat/ux-task-001-*`..`feat/ux-task-007-*`), never sharing a worktree across concurrent writers.
- **Ready Queue Summary**:
  - **Ready for Supervised Execution**: `TASK-001` (`READY FOR AGENT`, `D2`/`M1`, `Overnight-safe: No`, 3 units).
  - **Blocked — Future Overnight-Safe Queue (`D3`/`M1`, `Overnight-safe: Yes`)**: `TASK-002` (2 units), `TASK-003` (3 units), `TASK-004` (2 units) — unlock at `GATE-001`.
  - **Blocked — Future Supervised Queue (`D2`/`M1`, `Overnight-safe: No`)**: `TASK-005` (3 units, unlocks after `TASK-002`–`TASK-004`), `TASK-006` (2 units, unlocks at `GATE-002`), `TASK-007` (3 units, `Verifying`, unlocks after `TASK-006`).

## Invariants and Regression Protection

- **Functional invariants**: Every one of `wa-diff-v1`'s 8 core capabilities remains accessible and verified (`AC-001`–`AC-011`): multi-repo/worktree live watching (`FSEvents`), all 4 Diff scopes + `⌘P` unchanged-file Blame/history + non-text fallback cards, `Viewed` persistence + external auto-stale + stage invariance, cross-repo Markdown annotation export + `Outdated` retention, hunk/line/file Stage + Commit/clean-tree Amend/Hook draft preservation + confirmed file/untracked-dir/hunk Discard + Commit Graph `Revert` + lazy `Stash` + smart Sync + strong-confirmed `Force Push (with lease)` + Branch/Worktree CRUD + in-flow Conflict handling (`Stash` abort disabled), Commit Graph filtering, Blame/file/line history, and `CodeMirror 6` `O_NOFOLLOW` inline editing + unsaved draft guard.
- **Data & repo invariants**: Zero SQLite schema changes (`src-tauri/src/store/migrations.rs` protected); existing `wa-diff.db` (`workspaces`, `repos`, `viewed_states`, `annotations`, `preferences`) upgrades seamlessly; zero metadata/temp files created in target repos (`git fsck --no-progress` & `git status` clean).
- **Security invariants**: `capabilities/default.json` strictly `"core:default"` only; CSP `connect-src 'none'` & `is_navigation_allowed` unchanged; raw-path WebView workspace IPC (`add_workspace_root`, `add_repo_path`, `relocate_repo`) unregistered from `tauri::generate_handler!`; OS-authorized `intake_token` single-use + 300 s TTL; `FU-001` exact sibling parent check & `FU-002` `run_bench_scan` root scoping enforced.
- **UX & performance invariants**: Zero leaked 9-family spec IDs or `scope: uncommitted` in text/tooltips; zero floating bottom GitOps bars or bottom-stacked drawers; zero production `Bench`/`Diagnostics` topbar entries; `coldStart p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `phys_footprint max ≤ 300.0 MB` (Rust & CLI), `scroll2000 maxFrame ≤ 100.0 ms`, 30-repo parent pre-scan `p95 ≤ 1500 ms`.

## Tests, Evals, and Acceptance Evidence

### Test Strategy and Boundary Matrix

| Layer | Scope & target cases | Real vs. mock boundary | Owner (Builder TASK / Independent Test) | Command & pass signal |
|---|---|---|---|---|
| Unit | `IntakeRegistry` token TTL/cap/single-use/eviction, `BR-001` sorted BFS depth-4/100-cap & broken `.git` pointer classification, `BR-004` 4-tier sidebar sorting, `DR-001` `localStorage` `uiPrefs` serialization/fallback, `FR-009` Chinese glossary & 9-family spec-ID regex helper, `FR-008` `isEditableTarget` guard, retained v1 parser/patch/fingerprint/lane unit suites | Pure logic & deterministic in-memory fixtures; external OS/IO isolated via traits/stubs | Builder (`TASK-001`–`TASK-005`) | `cargo test --manifest-path src-tauri/Cargo.toml --lib && bun test src/` → exit `0`, 0 failures |
| Functional | `FR-001`–`FR-010`, `BR-001`–`BR-005`: honest onboarding & mixed-drop confirmation sheet, Inbox review-only & `待处理/全部` sidebar, 5-anchor topbar & all L2/L3 popovers, bottom-left embedded Commit box (`BR-002`, clean-tree Amend, collapsed-tree toggle, Hook preservation), file/untracked-dir/hunk in-place `Discard`, Commit Graph `Revert`, in-flow Conflict Banner, 3-tab Preferences (`⌘,`/`⌘⌥D`), single-owner shortcuts (`⌘⇧A` non-double-fire) | Real React feature components + real Zustand stores + typed mocked Tauri IPC (`IR-001`–`IR-004`); never mock away core business rules under test | Builder (`TASK-002`–`TASK-005`) + `independent-test` (`TASK-007` / `Verifying`) | `bun run test:functional && bun run typecheck && bun run lint` → exit `0`, 0 failures |
| Integration | Real temp Git repos & linked worktrees on APFS: `IntakeRegistry` + `WorkspaceRegistry` end-to-end classification/commit/relocate, `DiffBundle.untrackedDirs` mixed tracked+untracked vs pure untracked dirs, `SEC-001` retired WebView IPC assertion, `SEC-002` `FU-001` exact parent equality & `FU-002` `run_bench_scan` scoping, 5-run 30-repo APFS pre-scan benchmark (`NFR-003`), v1 SQLite upgrade preservation (`DR-001`), plus full retained v1 Rust integration test suite | Real temp Git repos, real Apple Git CLI, real SQLite WAL DB, real APFS filesystem; OS Finder dialog UI isolated at the dialog-adapter seam while testing the full Rust intake pipeline | Builder (`TASK-001`) + `independent-test` (`TASK-007` / `Verifying`) | `cargo test --manifest-path src-tauri/Cargo.toml --tests` → exit `0`, 0 failures, 30-repo pre-scan `p95 ≤ 1500 ms` |
| Smoke | Compiled macOS `arm64` `.app` release build (`tauri-plugin-dialog` + `MenuBuilder` + `DragDropEvent`), `WA_DIFF_BENCH_ROOT` 30-repo fixture cold boot (`--smoke`), OSS license & zero-paid-endpoint check (`NFR-005`), Finder/Dock standalone launch smoke | Real compiled macOS `arm64` Tauri binary + real `WKWebView` + real local 30-repo APFS fixture; zero core mocking | `TASK-001` (`GATE-001`), `TASK-006`, `TASK-007` (`Verifying`) | `bun run tauri build --target aarch64-apple-darwin && scripts/audit/check_licenses.sh && scripts/bench/run_30repo_bench.sh --smoke` → exit `0`, 0 non-OSS deps |
| E2E | Black-box cross-layer Playwright WebKit E2E (`AC-001`–`AC-010`) + multi-resolution light/dark geometry & visual screenshots (`1024×680`, `1280×800`, `1440×900`): `≤ 5` topbar anchors, zero overlaps, `≥ 5` visible file rows above Commit box, 0 leaked 9-family spec IDs in text & `title`/`aria-label`, Chinese localization check | Real Vite/WebKit runtime with deterministic mocked Tauri IPC + real temp repo fixtures; screenshots saved locally to `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-*.png` | Builder 2–3 round visual loop (`TASK-002`–`TASK-005`) + `independent-test` (`TASK-007` / `Verifying`) | `bun run test:e2e` → exit `0`, 0 console errors, 0 bounding-box overlaps, 0 leaked spec IDs |
| Regression / Benchmark / AI Eval | `AI Eval`: Not applicable — `wa-diff-ux-v2` contains no embedded LLM, model router, or AI runtime (`AI-001`). `Regression & Benchmark`: 5-run 30-repo release benchmark (`coldStart p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `phys_footprint max ≤ 300.0 MB` Rust & CLI, `scroll2000 maxFrame ≤ 100.0 ms`) compared side-by-side against `wa-diff-v1` baseline; all 130+ Rust safety/concurrency/SQLite/`git fsck` regressions; plus `Manual` 7-day dogfooding (`AC-012`) | Equivalent 30-repo APFS fixture (`run_30repo_bench.sh --runs 5`) and live macOS `.app` install for `AC-012` | `TASK-001` (pre-scan), `TASK-006` (release bench), `TASK-007` (`Verifying`); `AC-012` manual by `lim` | `scripts/bench/run_30repo_bench.sh --runs 5 && cargo test --manifest-path src-tauri/Cargo.toml` → exit `0`, all thresholds met |

### UI Visual Feedback Loop Contract

- **Reference baseline**: Approved `docs/plans/wa-diff-ux-v2/spec.md` v0.2 layout criteria (`FR-001`–`FR-007`, `BR-002`, `NFR-004`, `OBS-001`) and `wa-diff-v1` before-screenshots in `.codex/tickets/reviews/screenshots/wa-diff-v1-*.png`.
- **Viewports & states**: `1024×680` (minimum), `1280×800`, and `1440×900`, macOS light and dark themes, covering all 6 UX states (empty onboarding, multi-parent intake preview, Inbox, single-worktree Review + Commit + Notes, Commit Graph + Revert, 3-tab Preferences / Diagnostics, plus Hook error & Conflict Banner overflow states).
- **Inner-loop iteration**: Builders (`TASK-002`–`TASK-005`) iterate `implement → screenshot → compare → adjust` for 2–3 rounds saving PNGs under `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-{task}-{state}.png`.
- **Outer-loop check**: `independent-test` (`TASK-007`) launches the live built UI, verifies zero console errors, executes DOM geometry + 9-family spec-ID audits, and captures fresh screenshots under `### Visual / UI Verification`.

## Integration, Rollout, and Rollback

- **Merge order & cadence**:
  1. `TASK-001` merges to `main` → verify `GATE-001`.
  2. `TASK-002` and `TASK-003` (`PG-001`) execute in isolated worktrees (`../wa-diff-ux-wt-002`, `../wa-diff-ux-wt-003`); first completed branch merges to `main` and unlocks `TASK-004` (`PG-002`, `../wa-diff-ux-wt-004`), followed by merging the remaining `PG-001` branch and `TASK-004`.
  3. `TASK-005` merges to `main` → verify `GATE-002` (full suite + zero spec-ID grep + multi-res screenshots).
  4. `TASK-006` merges to `main` (`.app` build + benchmark report + `rollout-checklist.md`) → advance `wa-diff-ux-v2` to `Verifying`.
  5. `TASK-007` (`Verifying`): Stage 1 `independent-test` branch merges outer-loop tests to `main` (`verify --stage test --tier standard`) → Stage 2 pure read-only `implementation-check --expect-fingerprint` (`verify --stage check --tier standard --sync-phase`) → `GATE-003`.
- **Worktree hygiene (`manage-tickets`)**: Every Builder registers its worktree (`tickets.py branch wa-diff-ux-v2`), commits `task` events with code via `commit-code-changes`, integrates via `tickets.py integrate wa-diff-ux-v2 --branch ... --into main`, and removes worktrees only after `tickets.py doctor --before-cleanup` on that worktree path passes.
- **Rollout**: After `lim` approves `GATE-003`, back up current `/Applications/wa-diff.app` (outside `/Applications`) and snapshot `~/Library/Application Support/wa-diff/wa-diff.db` into `backups/`, copy rebuilt signed `wa-diff.app` into `/Applications/wa-diff.app`, verify `codesign` & Finder/Dock launch (`AC-001`, `AC-007`), and begin 7-day daily dogfooding (`AC-012`).
- **Rollback trigger & recovery**: Any blocking UX/data/safety/performance regression during install or 7-day dogfooding triggers instant rollback: restore the backed-up `wa-diff-v1` `.app` bundle (or rebuild from `3fa8ac7`) and restore the pre-upgrade SQLite snapshot from `~/Library/Application Support/wa-diff/backups/` — zero target Git repositories are affected.

## Risks, Assumptions, and Blockers

- **Risk**: `tauri-plugin-dialog = "2"` compilation/runtime issue or unexpected permission prompt under `"core:default"`-only capabilities on macOS `26.5.1` (`A-UX-01`). **Mitigation**: Validated first in `TASK-001` / `GATE-001`; fallback invokes `NSOpenPanel` directly via Rust Objective-C FFI behind the identical `IR-001` contract (`DEC-003`). **Owner**: Coordinating Agent / `lim` escalation.
- **Risk**: `WindowEvent::DragDrop` event interference with text selection or CodeMirror editing in WKWebView (`A-UX-02`). **Mitigation**: Only activate full-window drop overlay on `DragDropEvent::Enter` with non-empty OS file paths and clear immediately on `Leave`/`Drop`; verify live in macOS `.app` at `TASK-006`/`GATE-003`. **Owner**: Coordinating Agent / `lim`.
- **Risk**: Embedded Commit box squeezing the file list below 5 rows at `1024×680` when Hook stderr or Amend warning is active (`BR-002`). **Mitigation**: Enforce CSS `max-height` caps (`≤ 42%` default / `≤ 55%` expanded), place full Hook stderr logs in an expandable modal/popover, and assert `≥ 5` visible rows in `TASK-003`, `TASK-005`, and `TASK-007`. **Owner**: Coordinating Agent.
- **Risk**: `⌘⇧A` double-firing or hijacking text inputs between macOS `MenuBuilder` and WebView `keydown` (spec approval condition #1). **Mitigation**: Single-owner dispatch (`MenuBuilder` in Tauri runtime with `!isEditableTarget(document.activeElement)` guard; WebView `keydown` only outside Tauri) tested explicitly in `TASK-004`, `TASK-005`, and `TASK-007`. **Owner**: Coordinating Agent.
- **Risk**: Broad UI refactor breaking existing outer-loop Playwright tests or subtle v1 edge flows (`A-UX-03`). **Mitigation**: Keep Zustand stores and retained Rust IPC contracts (`IR-004`) intact; execute `standard`-tier dual-loop verification (`independent-test` + pure read-only `implementation-check`) with max-2 rework fuse. **Owner**: Coordinating Agent / `lim` escalation on `fail-drift` or fuse trip.
- **Assumption**: `A-PLAN-01` — Host Mac has crates.io network access during `TASK-001` to fetch `tauri-plugin-dialog = "2"`. Validation: `TASK-001` step 1 `cargo check`; owner: `lim` / Coordinating Agent.
- **Assumption**: `A-PLAN-02` — Same AI-delegated solo-owner supervision governance ratified by `lim` for `wa-diff-v1` (max 2 parallel local worktree lanes, Coordinating Agent runs routine integration & `GATE-001`/`GATE-002` checks unless a stop-loss breach occurs) applies to `wa-diff-ux-v2`, subject to explicit ratification at `Human Approval` below. Validation: `lim` Plan Approval decision.
- **Blocker**: None.

## Requirement Traceability

| Spec requirement / decision | Work items | Verification layer & `AC-*` | Completion evidence | Release evidence |
|---|---|---|---|---|
| `FR-001`, `BR-001`, `DR-002`, `IR-001`, `IR-002`, `DEC-003` | `TASK-001`, `TASK-002`, `TASK-005` | `Unit`, `Functional`, `Integration`, `Manual` (`AC-001`, `AC-002`, `AC-012`) | `IntakeRegistry` + sorted BFS tests, onboarding & intake sheet tests + screenshots | `GATE-001`, `GATE-002`, `GATE-003` |
| `FR-002`, `BR-004`, `DEC-001`, `DEC-002`, `DEC-004` | `TASK-002`, `TASK-005` | `Unit`, `Functional`, `E2E`, `Manual` (`AC-003`, `AC-012`) | `待处理/全部` 4-tier sort, `Missing on Disk` Relocate, Inbox review-only tests + screenshots | `GATE-002`, `GATE-003` |
| `FR-003`, `DEC-001` | `TASK-003`, `TASK-005` | `Functional`, `E2E`, `Manual` (`AC-004`, `AC-012`) | 5-anchor single-row topbar, lazy active-worktree Stash count, `files` exit pill tests + screenshots | `GATE-002`, `GATE-003` |
| `FR-004`, `BR-002`, `DEC-004` | `TASK-003`, `TASK-004`, `TASK-005` | `Functional`, `E2E`, `Manual` (`AC-005`, `AC-012`) | Embedded Commit box `BR-002` height/5-row tests, clean-tree Amend, Hook preservation, exclusive right Notes drawer | `GATE-002`, `GATE-003` |
| `FR-005`, `FR-006`, `BR-003` | `TASK-001`, `TASK-003`, `TASK-004` | `Integration`, `Functional` (`AC-006`) | `DiffBundle.untrackedDirs` Rust tests, in-place file/dir/hunk `Discard`, Commit Graph `Revert`, in-flow Conflict Banner | `GATE-001`, `GATE-002`, `GATE-003` |
| `FR-007`, `OBS-001`, `OBS-002` | `TASK-002`, `TASK-003`, `TASK-004`, `TASK-005`, `TASK-007` | `Functional`, `E2E`, `Manual` (`AC-004`, `AC-007`, `AC-011`) | Decoupled 3-tab Preferences, `⌘⌥D` Diagnostics, 0 hits on 9-family spec-ID + tooltip audit across all 9 files, hidden `Bench` | `GATE-002`, `GATE-003` |
| `FR-008`, `IR-003` | `TASK-001`, `TASK-004`, `TASK-005` | `Functional`, `Manual` (`AC-007`) | Native macOS `MenuBuilder` + single-owner shortcut dispatch (incl. `⌘⇧A` `!isEditableTarget` guard) | `GATE-001`, `GATE-002`, `GATE-003` |
| `FR-009`, `DEC-005` | `TASK-001`, `TASK-002`, `TASK-003`, `TASK-004`, `TASK-005` | `Functional`, `Manual` (`AC-008`, `AC-012`) | Centralized `src/i18n/zhCN.ts` copy & 29-term English Git glossary audit | `GATE-002`, `GATE-003` |
| `FR-010`, `DR-001`, `BR-005` | `TASK-001`, `TASK-002`, `TASK-003`, `TASK-004` | `Integration`, `Regression` (`AC-009`) | v1 SQLite upgrade preservation, `localStorage` `uiPrefs`, Viewed/Notes/Blame/`O_NOFOLLOW` inline-edit preservation, `git fsck` clean | `GATE-002`, `GATE-003` |
| `IR-004`, `SEC-001`, `SEC-002`, `SEC-003` | `TASK-001`, `TASK-007` | `Integration`, `Regression` (`AC-002`, `AC-010`) | Retired raw-path WebView IPC, `intake_token` security tests, `FU-001`/`FU-002` tests, `"core:default"`-only capability & CSP audit | `GATE-001`, `GATE-003` |
| `NFR-001`, `NFR-002`, `NFR-003`, `NFR-004`, `NFR-005`, `AI-001` | `TASK-001`, `TASK-005`, `TASK-006`, `TASK-007` | `Smoke`, `Integration`, `E2E`, `Regression` (`AC-005`, `AC-011`) | 5-run 30-repo release benchmark, 5-run pre-scan benchmark (`p95 ≤ 1500 ms`), license audit, 3-viewport light/dark geometry audit | `GATE-001`, `GATE-002`, `GATE-003` |

## Human Checkpoints

- **Checkpoint 1 — Plan & Governance Approval (this gate, mandatory)**: `lim` approves `plan.md` v0.2, the 7-task DAG (`TASK-001`–`TASK-007`), `standard` verification tier, 2-lane local worktree parallelism, and Proposed Governance Exception (`A-PLAN-02`: delegating routine Builder supervision, local `main` merges, and clean `GATE-001`/`GATE-002` transitions to the Coordinating Agent).
- **Checkpoint 2 — Conditional Stop-Loss Escalation (`GATE-001` / `Verifying` fuse)**: Mandatory pause and escalation to `lim` if `tauri-plugin-dialog` requires spec changes, if any benchmark breaches `NFR-001`–`NFR-003`, or if `implementation-check` returns `fail-drift` or exceeds 2 `fail-rework` rounds.
- **Checkpoint 3 — Final Release Acceptance (`GATE-003`, mandatory)**: `lim` reviews the verified release `.app`, `independent-test` screenshots, benchmark comparison, and `implementation-check` verdict, authorizes `/Applications/wa-diff.app` replacement (with v1 + SQLite backup), runs Finder/Dock smoke test (`AC-001`/`AC-007`), and begins 7-day dogfooding (`AC-012`).

## Human Approval

- Decision: Approved
- Approver: lim
- Approved plan version: 0.2
- Specification version: 0.2 (sha256: `e89645f6e72a65b1d7535aa3ffc8c085e536387499d9a552621f1914ca1f5c6b`)
- Repository base revision: `ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd`
- Approval evidence: On 2026-12-29 lim linked this plan and explicitly approved implementation and delegated subsequent approval work to Codex (“批准，并实现。 有你来完成审批工作，最后交付我结果”). Evaluated bundle SHA-256 `5b78e8eef3e1bdba859fac45b36b3b84d4147e4b2b778c66e6fe3333691a4ed3` at `cc94164`, independent review 94/100.
- Conditions and accepted risks: A-PLAN-02 ratified for the seven tasks, local main integration, two parallel Builder lanes and standard verification. The delegate will evaluate the gates including release against actual evidence. Preserve the v1 app and SQLite backups before installation. Track the seven days of real use separately. Apply the review findings on backend error text and review interface compatibility.

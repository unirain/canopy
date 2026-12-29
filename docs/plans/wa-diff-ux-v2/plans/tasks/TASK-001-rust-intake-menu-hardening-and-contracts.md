# Task Plan: Rust Native Intake, Menu Bar, DiffBundle.untrackedDirs, FU-001/FU-002 Hardening & Frozen TS Contracts

ID: TASK-001
Status: READY FOR AGENT
Parent: IMPR-001
Requirements: FR-001, FR-005, FR-008, FR-009, BR-001, DR-001, DR-002, IR-001, IR-002, IR-003, IR-004, SEC-001, SEC-002, SEC-003, NFR-003, NFR-005, DEC-003, DEC-005
Depends on: None
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (AI delegate: Coordinating Agent)
Agent role/runtime: Rust + TypeScript Backend/Contracts Builder (local subagent)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-001-rust-intake-contracts
Worktree: ../wa-diff-ux-wt-001
Expected write set: `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/gen/schemas/*`, `src-tauri/src/lib.rs`, `src-tauri/src/ipc/types.rs`, `src-tauri/src/git/worktree.rs`, `src-tauri/src/workspace/intake.rs`, `src-tauri/src/workspace/mod.rs`, `src-tauri/src/workspace/registry.rs`, `src-tauri/src/commands/workspace.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/commands/bench.rs`, `src-tauri/src/diff/service.rs`, `src-tauri/tests/workspace_intake_and_hardening_integration.rs`, `src-tauri/tests/workspace_registry_integration.rs`, `src-tauri/tests/diff_service_integration.rs`, `scripts/audit/check_licenses.sh`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, `src/utils/uiPrefs.ts`, `src/utils/uiPrefs.test.ts`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, `src/utils/uiPrefs.ts`
Delegation level: D2
Monitoring level: M1
Supervision units: 3
Overnight-safe: No
Integration target/owner: main / Coordinating Agent (GATE-001)
Human checkpoint: Escalate immediately if tauri-plugin-dialog fails macOS 26.5.1 compilation or requires widening capabilities/default.json beyond core:default

## Objective

Implement the complete Rust native OS intake (`tauri-plugin-dialog` + `WindowEvent::DragDrop` + `IntakeRegistry`), native macOS `MenuBuilder`, deterministic sorted BFS repository discovery, `DiffBundle.untrackedDirs`, and `FU-001`/`FU-002` security hardening, and freeze the shared TypeScript IPC, slot, `zhCN` i18n, and `localStorage` preference contracts so `TASK-002`–`TASK-004` can run cleanly in parallel with zero file collisions.

## Execution Context

- Approved `docs/plans/wa-diff-ux-v2/spec.md` v0.2 (`DEC-003`, `DEC-005`, approval conditions #1, #2, #4).
- Existing `src-tauri/src/lib.rs` exposes raw-path WebView commands `add_workspace_root`, `add_repo_path`, `relocate_repo` (`L135,137,139`) and lacks `tauri-plugin-dialog`, `DragDropEvent`, and `MenuBuilder`.
- Existing `src-tauri/src/git/worktree.rs` performs unsorted unbounded DFS in `discover_repos_under_root` and prefix-only `is_git_worktree_root`.
- Existing `src-tauri/src/commands/mod.rs` (`FU-001`) uses prefix `starts_with` on standalone repo parent; `src-tauri/src/commands/bench.rs` (`FU-002`) lacks root scoping and instantiates a separate `GitExecutor::new()`.

## Implementation Boundary

- Must change:
  - Add `tauri-plugin-dialog = "2"` in `src-tauri/Cargo.toml` (optionally removing the unused `tracing = "0.1"` warning if unreferenced), commit regenerated `src-tauri/gen/schemas/*`, and initialize `.plugin(tauri_plugin_dialog::init())` in `src-tauri/src/lib.rs` without touching `src-tauri/capabilities/default.json`.
  - Implement deterministic sorted BFS discovery (`depth ≤ 4`, `max 100` repos/root, `truncated` flag, canonical cycle + symlink skipping) in a new `discover_repos_under_root_bounded(root_path: &Path)` returning a `DiscoveryResult` (`{ repos, truncated }`) inside `src-tauri/src/git/worktree.rs`, keeping existing `discover_repos_under_root(root_path: &Path)` backward-compatible as a thin wrapper returning the `Vec` of `PathBuf`s so `src-tauri/tests/git_executor_integration.rs:485` continues compiling unchanged, and validate `gitdir:` target existence in `is_git_worktree_root` (spec approval condition #4, `BR-001`).
  - Create `src-tauri/src/workspace/intake.rs` implementing bounded in-memory `IntakeRegistry` (max 32 tokens, 300 s TTL, FIFO eviction, single-use) and batch classification returning `IntakeOutcome` (`committed` | `needs_confirmation` | `empty`), handling single/multi-repo auto-commit, mixed batches, 100-repo truncation, and skipped items (`FR-001`, `DR-002`, `IR-001`, `IR-002`).
  - Expose `pick_folders_for_intake`, `confirm_workspace_intake`, `cancel_workspace_intake`, and `pick_folder_for_relocate` in `src-tauri/src/commands/workspace.rs`, and remove the three retired raw-path Tauri command wrappers (`add_workspace_root`, `add_repo_path`, `relocate_repo`) from `src-tauri/src/commands/workspace.rs` and `tauri::generate_handler!` in `src-tauri/src/lib.rs` while retaining `WorkspaceRegistry` Rust methods (`SEC-001`, `IR-004`).
  - Wire `WindowEvent::DragDrop` (`workspace-drag-state`, `workspace-drop-intake`) and macOS `MenuBuilder` (`wa-diff`, `文件`, `编辑`, `视图`, `窗口`, `诊断` emitting `app-menu-action` including `create_annotation` `⌘⇧A` per approval condition #1) in `src-tauri/src/lib.rs` (`IR-002`, `IR-003`, `FR-008`).
  - Add optional backward-compatible `untrackedDirs?: string[]` to `DiffBundle` in `src-tauri/src/ipc/types.rs`, `src-tauri/src/diff/service.rs`, and `src/types/ipc.ts`, computing directories whose entire contents are untracked (zero tracked paths under `git ls-files`) so `FR-005` never misidentifies mixed directories (approval condition #2).
  - Fix `FU-001` in `src-tauri/src/commands/mod.rs` (exact canonical directory equality `canonical_parent == canonical_repo_parent` for standalone repo parents while preserving registered workspace root prefix allowances) and `FU-002` in `src-tauri/src/commands/bench.rs` (gate `run_bench_scan` to `WA_DIFF_BENCH_ROOT` or registered workspace roots and reuse `state.git_executor()`).
  - Freeze strictly additive, backward-compatible TypeScript contracts in `src/types/ipc.ts` & `src/types/slots.ts` (keeping existing props compiling while adding `WorkbenchTopbarProps`, `PreferencesModalProps`, `IntakeConfirmSheetProps`, `EmbeddedCommitBoxProps`, optional `hideInternalTopbar?: boolean` on `DiffWorkbenchProps`, optional `hideConflictBanner?: boolean` on `GitOpsOverlaysProps`, and `WA_DIFF_CREATE_ANNOTATION_EVENT`), centralized Chinese copy & 29-term English Git glossary in `src/i18n/zhCN.ts`, and read-merge-write `localStorage` `wa-diff:ui-prefs:v2` helper (`readUiPrefs`, `patchUiPrefs`) in `src/utils/uiPrefs.ts` (`DR-001`, `FR-009`).
- May change: Helper structs/functions inside the listed Rust/TS files, plus `scripts/audit/check_licenses.sh` only if a permissive OSS SPDX expression from `tauri-plugin-dialog` requires standard normalization (never weakening license compliance).
- Must not change: `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `src/App.tsx`, or any `src/features/**` component files (except keeping existing TS types compiling).

## Planned Steps

1. Add `tauri-plugin-dialog = "2"` to `src-tauri/Cargo.toml`, verify `cargo check --manifest-path src-tauri/Cargo.toml` and `scripts/audit/check_licenses.sh` pass cleanly (`A-UX-01`, `NFR-005`).
2. Update `src-tauri/src/git/worktree.rs` for validated `gitdir:` pointers and deterministic sorted BFS discovery (`depth ≤ 4`, `max 100`, `truncated`).
3. Implement `src-tauri/src/workspace/intake.rs`, wire `IntakeRegistry` in `AppState`, add `IR-001` commands in `src-tauri/src/commands/workspace.rs`, unregister raw-path WebView workspace commands in `src-tauri/src/lib.rs`, and wire `WindowEvent::DragDrop` + macOS `MenuBuilder`.
4. Add `untrackedDirs` to `DiffBundle` in `src-tauri/src/ipc/types.rs` and `src-tauri/src/diff/service.rs`; apply `FU-001` in `src-tauri/src/commands/mod.rs` and `FU-002` in `src-tauri/src/commands/bench.rs`.
5. Update `src/types/ipc.ts` & `src/types/slots.ts`, author `src/i18n/zhCN.ts` and `src/utils/uiPrefs.ts` + `src/utils/uiPrefs.test.ts`, and author comprehensive Rust integration & 30-repo pre-scan benchmark tests in `src-tauri/tests/workspace_intake_and_hardening_integration.rs`.
6. Run full Rust test/clippy suite, license audit, TS typecheck, and `uiPrefs.test.ts` before committing with `task` event.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/workspace_intake_and_hardening_integration.rs`, `src-tauri/tests/workspace_registry_integration.rs`, `src-tauri/tests/diff_service_integration.rs`, `src/utils/uiPrefs.test.ts`
- Test layers & real/mock boundary: `Unit` + `Integration` + `Smoke`; real temp Git repos, real Apple Git CLI, real SQLite WAL DB, real 30-repo APFS fixture for bounded pre-scan benchmark; native macOS Finder dialog UI mocked only at the OS picker boundary while testing the full Rust intake pipeline.
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && scripts/audit/check_licenses.sh && bun run typecheck && bun test src/utils/uiPrefs.test.ts` → exit `0`, 0 test/clippy/type failures, 100% OSS licenses, 30-repo pre-scan `p95 ≤ 1500 ms`.
- Required cases: Single Git repo (incl. with submodule) auto-commit; non-Git parent preview + 100-repo deterministic sorted BFS truncation; mixed batch (repo + parent + non-Git file + broken `.git` pointer); `IntakeRegistry` unknown/expired/reused token rejection (`InvalidPath`) and 32-entry FIFO cap; static/runtime assertion that raw-path `add_workspace_root`/`add_repo_path`/`relocate_repo` are absent from `tauri::generate_handler!`; `FU-001` nested vs exact sibling worktree parent validation; `FU-002` `run_bench_scan` scoping; `DiffBundle.untrackedDirs` distinguishing purely untracked dirs from mixed tracked+untracked dirs; 5-run 30-repo APFS pre-scan benchmark (`p95 ≤ 1500 ms`); `uiPrefs` round-trip and malformed-JSON fallback.
- Deferred to Verifying (independent-test): Live macOS Finder `NSOpenPanel` and real Finder-to-window drag-and-drop manual/smoke verification (`AC-001`), plus full outer-loop `AC-002`/`AC-010`/`AC-011` regression suite.
- Pass thresholds: All Rust tests & clippy green, `check_licenses.sh` green, 30-repo pre-scan `p95 ≤ 1500 ms`, `tsc --noEmit` & `uiPrefs.test.ts` green.

## Completion Evidence

Commit SHA on `feat/ux-task-001-rust-intake-contracts`, exact `cargo test`, `cargo clippy`, `check_licenses.sh`, 5-run 30-repo pre-scan timing printout, `bun run typecheck`, `bun test src/utils/uiPrefs.test.ts` results, and structured execution report.

## Stop Conditions

- `tauri-plugin-dialog = "2"` fails compilation on macOS `26.5.1` `arm64`, pulls a non-permissive license, or requires widening `src-tauri/capabilities/default.json` beyond `"core:default"`.
- Crates.io unreachable (`A-PLAN-01`).
- 30-repo pre-scan exceeds `p95 > 1500 ms`.
- Any existing `wa-diff-v1` Rust test breaks due to unintended contract drift.

## Risks and Escalation

- **Risk**: `tauri-plugin-dialog` thread-affinity panic if invoked synchronously on the wrong macOS thread. **Mitigation**: Use Tauri v2's non-blocking callback/channel or `spawn_blocking` per Tauri v2 macOS guidance and verify clean compilation & runtime behavior. **Escalation**: Coordinating Agent → `lim` if Objective-C `NSOpenPanel` fallback (`DEC-003`) is triggered.

## Required Handoff

Return the standard agent execution report (task ID, branch/worktree, final commit SHA, changed files, test/benchmark outputs, deviations, risks) to Coordinating Agent for `GATE-001` verification and merge to `main`.

# Task Plan: Rust Blame Guardrails, DiffBundle Metadata, Menu/IPC Delta & Additive Frontend Contracts

ID: TASK-001
Status: READY FOR AGENT
Parent: IMPR-001
Requirements: IR-001, IR-002, IR-003, IR-004, SEC-001, SEC-002, DR-001, DR-002, FR-005, FR-008, FR-009, NFR-002, OBS-001, DEC-003, DEC-004
Depends on: None
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim
Agent role/runtime: Rust + TypeScript foundation Builder (local Antigravity subagent / Codex)
Agent collaboration pattern: Contract-first
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-001-rust-blame-contracts`
Worktree: `../wa-diff-ux-v3-wt-001`
Expected write set: `src-tauri/src/ipc/types.rs`, `src-tauri/src/diff/service.rs`, `src-tauri/src/git/blame.rs`, `src-tauri/src/commands/blame_history.rs`, `src-tauri/src/commands/diff.rs`, `src-tauri/src/commands/bench.rs`, `src-tauri/src/lib.rs`, `src-tauri/tests/diff_service_integration.rs`, `src-tauri/tests/blame_history_integration.rs`, `src-tauri/tests/store_env_os_integration.rs`, `scripts/bench/generate_30repo_fixture.sh`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/utils/uiPrefs.ts`, `src/utils/uiPrefs.test.ts`, `src/utils/codeTokenizer.ts`, `src/utils/codeTokenizer.test.ts`, `src/i18n/zhCN.ts`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `IR-001` (`DiffBundle`, `CommitDetailMeta`), `IR-002` (`DiffBlameOutcome`, `get_diff_file_blame`), `IR-003` (`get_all_dirty_diff` WebView retirement), `IR-004` (`AppMenuAction`, `ActiveWorkbenchMode`), `DR-002` (`UiPrefs`), `src/utils/codeTokenizer.ts`, `"bench:blame-payload"` event + `"blame_bench"`/`"blame_ready"` handshake signals
Delegation level: D2
Monitoring level: M1
Supervision units: 1.0
Overnight-safe: No
Integration target/owner: `main` / `lim` (via Coordinator)
Human checkpoint: Escalate only if `GATE-001` fails (e.g., 500-line blame latency > `800 ms` or license/clippy conflict)

## Objective

Establish all Rust backend contracts, zero-exception `SEC-001` blame pre-checks, post-cold-start benchmark blame instrumentation, 10-commit fixture seeding, and strictly additive TypeScript contracts/utilities so `TASK-002`–`TASK-004` can build cleanly on `main` without compile breakage.

## Execution Context

- Approved `spec.md` v0.4 (`sha256: c1f8ae6c65e5ac45dd3b9a92719fcf0053d951f969f1b2501e17c540f19b1da3`) and `plan.md` v0.1 anchored at `c0b23526e11407a1ba1de74bd376e2c34fe7415a`.
- Observed baseline: `DiffBundle` (`src-tauri/src/ipc/types.rs:382-391`) lacks `oldRef`/`newRef`/`commitMeta`; `get_file_blame` (`src-tauri/src/git/blame.rs:181-290`) lacks `.git` component rejection and pre-execution size/line guards; `src-tauri/src/lib.rs:158,221,331` exposes `focus_inbox` (`Cmd+1`) and `get_all_dirty_diff`; `commands/bench.rs:513,623` dispatches signals via `handle_bench_signal`; `generate_30repo_fixture.sh:200-270` seeds only 1 commit on `bench_diff_500.ts` and `bench_diff_2000.ts`.
- Mandatory `spec.md` v0.4 Approval Conditions #2 and #4 apply directly to this task.

## Implementation Boundary

- Must change:
  - `src-tauri/src/ipc/types.rs`: Add `CommitDetailMeta` and `DiffBlameOutcome` tagged enum (`loaded`, `needs_manual_load`, `blocked_too_large` with optional `line_count`, `empty` with `reason`); add optional `old_ref`, `new_ref`, and `commit_meta` (`skip_serializing_if = "Option::is_none"`) to `DiffBundle`.
  - `src-tauri/src/diff/service.rs`: Resolve exact immutable 40/64-char SHAs for `old_ref` and `new_ref` across all 5 `DiffScope` variants (resolving `HEAD` SHA when non-unborn for `Uncommitted` and `BranchBase`, peeling `Range` and `Refs` with `^{commit}`, omitting `old_ref` for unborn HEAD or root-commit `EMPTY_TREE_SHA`, omitting `new_ref` for `Uncommitted` working tree); populate `commit_meta` for `DiffScope::Commit` via a single `git show -s --format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b {resolved_sha}` under `GIT_OPTIONAL_LOCKS=0`. Keep `get_all_dirty_diff` Rust function intact for existing Rust tests (`IR-003`).
  - `src-tauri/src/git/blame.rs` & `src-tauri/src/commands/blame_history.rs`: Share `.git` path-component rejection (`AppErrorCode::InvalidPath`, matching `src-tauri/src/git/files.rs:80-89`) across BOTH `get_file_blame` (keeping its signature unchanged) and new `get_diff_file_blame(worktree_path, file_path, rev, allow_large)` returning `AppResult` of `DiffBlameOutcome`. Enforce Approval Condition #2 inside `get_diff_file_blame`: strictly `validate_registered_worktree_path`, for `rev = Some(r)` resolve `git rev-parse --verify --end-of-options "{r}^{commit}"` (returning `GitError` on bad rev) and check `blob` type + byte size via `git cat-file` before bounded `≤ 2 MiB` read; for `rev = None` canonicalize inside root and require regular-file metadata (`meta.is_file()`) before bounded read; short-circuit `byteSize > 2_097_152` with `blocked_too_large { line_count: None, byte_size }`, `line_count > 20_000` with `blocked_too_large`, `!allow_large && line_count > 5_000` with `needs_manual_load`, empty/untracked/missing/unborn with `empty`, else invoke `get_file_blame_report` and return `loaded`.
  - `src-tauri/src/lib.rs` & `src-tauri/src/commands/diff.rs`: Register `commands::blame_history::get_diff_file_blame`, unregister `commands::diff::get_all_dirty_diff` from `tauri::generate_handler!` and remove the dead Tauri command wrapper in `commands/diff.rs` (keeping `crate::diff::service::get_all_dirty_diff` intact for Rust tests so `clippy -D warnings` stays clean), and replace menu item `"focus_inbox"` (`待审改动`, `Cmd+1`) with `"toggle_dirty_filter"` (`仅看有改动`, `Cmd+1`).
  - `src-tauri/src/commands/bench.rs` & `scripts/bench/generate_30repo_fixture.sh`: Inside `handle_bench_signal` ONLY (reusing `state.git_executor()`, NEVER constructing `GitExecutor::new()` anywhere after `prepare_payload`, honoring `outer_loop_ac_regression.rs:2715-2723`), add two post-`NFR-001` signals: (a) `"blame_bench"` — strictly `validate_bench_root`-gated on `WA_DIFF_BENCH_ROOT`, resolves `repo-01` `HEAD` SHA, runs 5 uncached `git_blame::get_diff_file_blame` timings on `src/bench_diff_500.ts` (recording `blameFetch500RunsMs` and `blameFetch500P95Ms`), fetches dual-side (`Some(&head_sha)` old + `None` working-tree new) Blame arrays for both `src/bench_diff_500.ts` and `src/bench_diff_2000.ts`, and emits Tauri event `"bench:blame-payload"` carrying `{ blameFetch500RunsMs, blameFetch500P95Ms, oldRef, diff500OldBlame, diff500NewBlame, diff2000OldBlame, diff2000NewBlame }` without changing `prepare_payload` cold-start timing; (b) `"blame_ready"` — writes `WA_DIFF_BENCH_BLAME_READY` (when set) and waits up to 15 s for `WA_DIFF_BENCH_BLAME_ACK` so `run_30repo_bench.sh` can run `/usr/bin/footprint` CLI independently on the live Blame-ON 500-line idle process. Extend `generate_30repo_fixture.sh` to seed `≥ 10` real multi-author commits on `bench_diff_500.ts` and `bench_diff_2000.ts` in `repo-01`.
  - Additive TypeScript contracts & utilities: update `src/types/ipc.ts` (`DiffBundle`, `CommitDetailMeta`, `DiffBlameOutcome`, `AppMenuAction` adding `'toggle_dirty_filter'` while keeping temporary `'focus_inbox'` until `TASK-005`), `src/types/slots.ts` (keep temporary `'all_dirty'` until `TASK-005`), `src/utils/uiPrefs.ts` (add `dirtyOnly`, `lastSelectedWorktreeId`, `collapsedRepoIds` capped at 200, `graphSplitRatio` clamped `0.28..0.68`, `commitDetailBlameEnabled=true`, `diffBlameEnabled=false` while keeping backward-compatible optional `sidebarFilter` shim until `TASK-005`), extract pure XSS-safe `src/utils/codeTokenizer.ts` (reusable by `BlameDiffRenderer` and `FileViewerWithBlame`), and update `src/i18n/zhCN.ts` with v3 Chinese labels.
- May change: Helper functions inside the listed Rust/TS files and their inner-loop test files.
- Must not change: `src-tauri/tests/outer_loop_ac_regression.rs` (owned by `TASK-007`), `src/App.tsx`, `src/features/**`, `src/components/diff/*`, or any protected file (`migrations.rs`, `capabilities/default.json`, `tauri.conf.json`).

## Planned Steps

1. Open worktree `../wa-diff-ux-v3-wt-001` on `feat/ux-v3-task-001-rust-blame-contracts` from `c0b23526e11407a1ba1de74bd376e2c34fe7415a` and record `tickets.py branch`.
2. Implement `IR-001` (`DiffBundle` resolved SHAs + `CommitDetailMeta`), `IR-002` + `SEC-001` (`get_diff_file_blame` + shared `.git` check on `get_file_blame`), `IR-003`/`IR-004` (`lib.rs` handler/menu update), and `NFR-002` `"blame_bench"` signal + 10-commit fixture seeding.
3. Implement additive TypeScript contracts (`ipc.ts`, `slots.ts`, `uiPrefs.ts`, `zhCN.ts`) and pure `src/utils/codeTokenizer.ts`.
4. Add comprehensive Rust & TS inner-loop tests (`diff_service_integration.rs`, `blame_history_integration.rs`, `store_env_os_integration.rs`, `uiPrefs.test.ts`, `codeTokenizer.test.ts`).
5. Run all `GATE-001` verification commands, record `tickets.py task wa-diff-ux-v3 TASK-001 --status Done`, commit cleanly with ticket events, and merge to `main`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/diff_service_integration.rs`, `src-tauri/tests/blame_history_integration.rs`, `src-tauri/tests/store_env_os_integration.rs`, `src/utils/uiPrefs.test.ts`, `src/utils/codeTokenizer.test.ts` (all listed in Expected write set)
- Test layers & real/mock boundary: Rust Integration (real temp APFS Git repos, real `GitExecutor`, real SQLite WAL DB); TS Unit (pure functions & mock storage)
- Commands:
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib --test diff_service_integration --test blame_history_integration --test commit_graph_integration --test store_env_os_integration --test workspace_intake_and_hardening_integration --test workspace_registry_integration --test staging_commit_integration --test git_ops_safety_integration --test review_workflow_integration --test inline_edit_safety_integration --test fswatcher_integration --test git_executor_integration --test diagnostics_unit` → 0 failed
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` → 0 warnings
  - `scripts/audit/check_licenses.sh` → exit 0, 0 violations
  - `bun run typecheck && bun run lint && bun test src/utils/` → 0 errors, 0 failed
- Required cases: All 5 `DiffScope` `oldRef`/`newRef` resolved SHAs (incl. annotated tag peeling, root commit, unborn HEAD, merge first-parent) + `commitMeta` multi-line body; `get_diff_file_blame` `loaded` / `needs_manual_load` (5,001 lines) / `allow_large=true` load / `blocked_too_large` (> 2 MiB with `lineCount: null` AND > 20,000 lines) / `empty` (untracked, missing, empty file, unborn HEAD) / bad-rev `GitError` / non-blob `tree` rejection / symlink & non-regular-file rejection / `.git` component rejection on BOTH `get_file_blame` & `get_diff_file_blame` / unregistered worktree rejection; 5 uncached 500-line blame fetches `p95 ≤ 800 ms`; `DR-001` pre-populated v2 SQLite 5-table open/read/write parity; `uiPrefs` v2-to-v3 normalization & clamping; `codeTokenizer` keyword/string/comment/XSS-safety cases.
- Deferred to Verifying (independent-test): `src-tauri/tests/outer_loop_ac_regression.rs` IPC handler allowlist update (`IR-003`) & outer-loop `AC-004`/`AC-006`/`AC-007` suites (`TASK-007`).
- Pass thresholds: 100% pass across all commands above, 0 clippy/lint/type errors, 500-line uncached blame `p95 ≤ 800 ms`, `capabilities/default.json` unchanged, net test line delta `≥ 0`.

## Completion Evidence

Commit SHA on `feat/ux-v3-task-001-rust-blame-contracts`, exact command outputs for Rust tests/clippy/licenses/typecheck/lint/unit tests, 5-run 500-line blame timing summary, and `tickets.py task TASK-001 --status Done` event.

## Stop Conditions

Pause and escalate if: `git cat-file` / `rev-parse` behaves unexpectedly on macOS Apple Git 2.50.1; 500-line uncached blame latency exceeds `800 ms`; any change requires altering `migrations.rs`, `capabilities/default.json`, or `tauri.conf.json`; or `bun run typecheck` fails on untouched frontend modules.

## Risks and Escalation

- Risk: Breaking untouched `src/` compilation if v2 `uiPrefs`/`AppMenuAction`/`ActiveWorkbenchMode` shims are dropped prematurely. Mitigation: Keep strictly additive shims until `TASK-005`. Escalate to Coordinator/`lim` if any spec contract conflict arises.

## Required Handoff

Return the standard agent execution report (`plan-readiness/assets/templates/agent-execution-report.md`) with exact commands, test counts, blame latency p95, and diff summary for Coordinator review & `GATE-001` clearance prior to launching `PG-001`.

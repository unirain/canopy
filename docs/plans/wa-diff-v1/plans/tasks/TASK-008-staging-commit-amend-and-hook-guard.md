# Task Plan: Collapsible Staging/Commit Drawer, Amend Warning, Hook Guard and Diagnostics Drawer

ID: TASK-008
Status: BLOCKED
Parent: FEAT-005
Requirements: FR-015, FR-020, OBS-002, OBS-003, IR-001, SEC-005, BR-001
Depends on: TASK-005, TASK-006
Parallel group: PG-003
Parallelization class: Parallel-partitioned
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-008-staging-commit
Worktree: ../wa-diff-wt-008
Expected write set: `src-tauri/src/git/patch.rs`, `src-tauri/src/git/staging.rs`, `src-tauri/src/git/commit.rs`, `src-tauri/src/commands/commit.rs`, `src-tauri/src/commands/diagnostics.rs`, `src-tauri/tests/staging_commit_integration.rs`, `src/features/commit-drawer/CommitDrawer.tsx`, `src/features/commit-drawer/HunkStageControls.tsx`, `src/features/commit-drawer/commitStore.ts`, `src/features/diagnostics/DiagnosticsDrawer.tsx`, `src/features/commit-drawer/commit.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src-tauri/src/git/executor.rs`, `src-tauri/src/env/mod.rs`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (Coordinating Agent reviews write-path safety before merging second in PG-003)

## Objective

Implement the collapsible Staging & Commit Drawer (hidden during pure review; supporting file/hunk/line Stage & Unstage with unborn-`HEAD` fallback, Commit, and Amend with explicit pushed-`HEAD` rewrite warning), full Git hook rejection preservation (keeping staged hunks and commit message draft intact while showing complete stderr/stdout), and the collapsible In-App Diagnostics & Git Command Log Drawer (displaying recent Git commands, latencies, stderr logs, watched repo count, live summed `phys_footprint`, and actionable `OBS-003` diagnostic hints for persistent `index.lock` paths and `EnvResolver` `PATH`/`SSH_AUTH_SOCK` status).

## Execution Context

- Runs in `PG-003` Lane B in parallel with `TASK-007` (`EP-002`) after `PG-002` integrates on `main` (reusing pre-wired `src-tauri/src/git/mod.rs`, `CommitDrawer.tsx`, `HunkStageControls.tsx`, and `DiagnosticsDrawer.tsx` stubs from `TASK-001`).
- Establishes the staging/commit/diagnostics foundation required sequentially by `TASK-009` (`FEAT-006`).

## Implementation Boundary

- Must change: Build `git/patch.rs` (minimal unified patch builder for line/hunk staging & unstaging), `git/staging.rs` (`git apply --cached --unidiff-zero`, `git apply --cached --reverse --unidiff-zero`, `git add --`, `git restore --staged --` with unborn-`HEAD` `git rm --cached --` fallback per `spec.md` approval condition #4), `git/commit.rs` (`git commit`, `git commit --amend`, upstream pushed-`HEAD` detection via `git merge-base --is-ancestor HEAD @{u}`, hook stderr preservation returning `HOOK_REJECTED`), `commands/commit.rs`; build `CommitDrawer.tsx` (collapsed by default, persisted per-worktree draft message, Amend warning confirmation modal), `HunkStageControls.tsx`, and `DiagnosticsDrawer.tsx` (Git command history, Hook error panel, watched repo count, live `phys_footprint` readout from `diagnostics/footprint.rs`, plus actionable `OBS-003` diagnostic panel displaying resolved `index.lock` path and `EnvResolver` `PATH`/`SSH_AUTH_SOCK` probe status).
- May change: Staging/commit/diagnostics UI modules in `src/features/commit-drawer/*` and `src/features/diagnostics/*`.
- Must not change: `src-tauri/src/review/**`, `src/features/review/**` (peer lane `TASK-007`), `src-tauri/src/git/mod.rs`, `src-tauri/src/store/**`, or frozen manifests/contracts.

## Planned Steps

1. Implement `git/patch.rs`, `git/staging.rs`, `git/commit.rs`, and `commands/commit.rs` using `GitExecutor` per-common-git-dir write mutex and argv-only execution (never `--no-verify`).
2. Implement `CommitDrawer.tsx`, `HunkStageControls.tsx`, `commitStore.ts`, and `DiagnosticsDrawer.tsx` (including `OBS-003` lock-path & `EnvResolver` `PATH`/`SSH_AUTH_SOCK` diagnostic hints).
3. Write integration tests (`staging_commit_integration.rs`) with real temp Git repos, unborn `HEAD`, local bare upstream (for pushed-`HEAD` Amend detection), and rejecting `pre-commit`/`commit-msg` hooks, plus React tests (`commit.test.tsx`).
4. Run 2–3 rounds of UI visual screenshot checks (`1440×900` & `1280×800`, light/dark, collapsed vs expanded drawer, Amend warning, Hook error output, Diagnostics drawer with `OBS-003` hints) saved under `.codex/tickets/reviews/screenshots/wa-diff-v1-task008-*.png`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/staging_commit_integration.rs`, `src/features/commit-drawer/commit.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration`, `Regression` (real temp Git repos, real Apple Git hooks, real bare remote for upstream-pushed check; React tests use typed IPC stubs)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test staging_commit_integration && bun test src/features/commit-drawer/commit.test.tsx && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && bun run typecheck` → exit `0`, 0 failures, 0 warnings
- Required cases: Line-level and hunk-level Stage & Unstage produce exact index state; whole-file unstage on unborn-`HEAD` repo succeeds via `git rm --cached --`; Commit succeeds and clears draft; Amend on already-pushed `HEAD` requires confirmation warning; rejecting `pre-commit` and `commit-msg` hooks return `HOOK_REJECTED` with full stderr while keeping staged hunks and commit draft intact (`FR-020`); Diagnostics Drawer displays command logs, `phys_footprint` (`OBS-002`), resolved `index.lock` path, and `EnvResolver` `PATH`/`SSH_AUTH_SOCK` status (`OBS-003`); `git fsck --no-progress` passes
- Deferred to Verifying (independent-test): Cross-feature E2E (`AC-006`, `AC-007`, `AC-009`, `AC-015`, `AC-019`)
- Pass thresholds: All Rust/TS tests pass, 0 warnings, clean visual screenshots

## Completion Evidence

- Passing test logs for `staging_commit_integration` and `commit.test.tsx`, plus UI screenshots under `.codex/tickets/reviews/screenshots/wa-diff-v1-task008-*.png`.

## Stop Conditions

- Pause if `git apply --cached --unidiff-zero` fails on line-level edge cases (e.g. EOF no-newline markers) until unit-tested cleanly; never bypass hooks with `--no-verify`.

## Risks and Escalation

- Risk: Sub-hunk patch line-count calculation bugs corrupting staging patches. Mitigation: Unit-test EOF-without-newline, single-line addition/deletion, and adjacent-hunk patches against real `git apply --cached --check`; escalate unexpected Git edge cases to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (second in `PG-003` merge order) before unlocking `TASK-009`.

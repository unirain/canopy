# Task Plan: GitExecutor Concurrency Engine and Local APFS FSEvents Watcher

ID: TASK-003
Status: BLOCKED
Parent: EN-002
Requirements: DEC-002, DEC-006, IR-001, IR-003, FR-009, SEC-005, NFR-002, NFR-005
Depends on: TASK-001
Parallel group: PG-001
Parallelization class: Parallel-partitioned
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-003-git-fswatcher
Worktree: ../wa-diff-wt-003
Expected write set: `src-tauri/src/git/executor.rs`, `src-tauri/src/git/parser.rs`, `src-tauri/src/git/worktree.rs`, `src-tauri/src/watcher/mod.rs`, `src-tauri/src/watcher/debounce.rs`, `src-tauri/tests/git_executor_integration.rs`, `src-tauri/tests/fswatcher_integration.rs`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src-tauri/src/git/mod.rs`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (Coordinating Agent reviews & merges second in PG-001)

## Objective

Implement and test the core `GitExecutor` (`GIT_OPTIONAL_LOCKS=0` semaphore-bounded read pool ≤ 8, per-`CanonicalCommonGitDir` write `AsyncMutex`, `git rev-parse --git-path` state/lock resolution, `-z` NUL-delimited status/diff/worktree parsers, `--end-of-options` and `--` argument safety, unborn-`HEAD` empty-tree helper, `.git/index.lock` retry without auto-deletion, hook/conflict/auth stderr classifiers) and local-APFS `FsWatcher` (`notify` over macOS `FSEvents`, ignore-path filtering, 250 ms per-worktree debounce, overflow coalesced rescan, and non-local volume manual-refresh downgrade).

## Execution Context

- Runs in `PG-001` Lane B in parallel with `TASK-002` after `TASK-001` merges to `main` (reusing `src-tauri/src/git/mod.rs` module declarations frozen in `TASK-001`).
- Enforces `DEC-002`, `IR-001`, `IR-003`, `FR-009`, `SEC-005`, and `spec.md` approval condition #4 (unborn-`HEAD` empty-tree comparison fallback).

## Implementation Boundary

- Must change: Build `GitExecutor` in `git/executor.rs` with argv-only `tokio::process::Command`, `GIT_OPTIONAL_LOCKS=0` on all reads, `GIT_TERMINAL_PROMPT=0` on all commands, 10 s local / 120 s remote cancellable timeouts, max 8 concurrent read semaphore, per-`CanonicalCommonGitDir` async mutex write serialization map shared across linked worktrees, `git rev-parse --git-path` for `MERGE_HEAD`/`REVERT_HEAD`/`index.lock`, 2-retry backoff (300 ms, 700 ms) on `index.lock` returning structured `INDEX_LOCKED` without deleting locks, `status --porcelain=v2 -z` and `worktree list --porcelain -z` parsers in `git/parser.rs` and `git/worktree.rs`, unborn-`HEAD` detection (`4b825dc642cb6eb9a060e54bf8d69288fbee4904` empty tree), and `FsWatcher` filtering `.git/objects`, `.git/logs`, `node_modules`, `target`, `dist`, `build`, `.venv` with 250 ms debounce, overflow coalescing, and non-local volume downgrade flag.
- May change: Internal structs and error classifiers inside `src-tauri/src/git/{executor,parser,worktree}.rs` and `src-tauri/src/watcher/*`.
- Must not change: Frozen `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/src/git/mod.rs`, `src-tauri/src/ipc/types.rs`, `src-tauri/src/store/**`, `src-tauri/src/env/**`, `src-tauri/src/os/**`, or `src/**` (peer-lane / shared-contract boundary).

## Planned Steps

1. Implement `git/executor.rs` (`GitService` trait + CLI impl with read semaphore ≤ 8, per-common-git-dir write mutex, `--git-path`, timeouts/cancellation, lock retry, stderr classifier).
2. Implement `git/parser.rs` (`status --porcelain=v2 -z` incl. unmerged `u` records, branch ahead/behind, detached `HEAD`, unborn `HEAD`, diff numstat, special filenames `-evil.txt` & spaces/Unicode) and `git/worktree.rs` (`worktree list --porcelain -z` + repo root discovery skipping ignored/build dirs).
3. Implement `watcher/mod.rs` and `watcher/debounce.rs` (local-APFS `FSEvents`, ignore filter, 250 ms per-worktree debounce, overflow coalesced rescan hook, non-local volume manual-refresh mode).
4. Author thorough real-Git and real-FSEvents integration tests in `git_executor_integration.rs` and `fswatcher_integration.rs`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/git_executor_integration.rs`, `src-tauri/tests/fswatcher_integration.rs`
- Test layers & real/mock boundary: `Unit` and `Integration` (real temp APFS Git repos + linked worktrees + real Apple Git CLI + real `FSEvents`; simulated non-local volume predicate and synthetic watcher overflow event for deterministic fault coverage)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test git_executor_integration --test fswatcher_integration && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` → exit `0`, 0 failures, 0 warnings
- Required cases: Linked worktree discovery + shared `CanonicalCommonGitDir` write mutex serialization; `GIT_OPTIONAL_LOCKS=0` read succeeding alongside live external `.git/index.lock`; write operation retrying and surfacing exact `--git-path index.lock` without deleting lock; filenames `-evil.txt` and `spaces & quotes 中文.ts` parsed safely without flag injection; unborn-`HEAD` repo status & diff succeeding; `FSEvents` ignoring `node_modules` bursts, coalescing tracked bursts over 250 ms, handling overflow rescan, and downgrading non-local volumes to manual-refresh mode (`AC-017`)
- Deferred to Verifying (independent-test): Full 30-repo stress refresh (`AC-004`) and concurrent external-writer `git fsck` stress (`TASK-014`)
- Pass thresholds: All unit and integration tests pass with 0 clippy warnings and zero flaky retries

## Completion Evidence

- Passing test logs for `git_executor_integration` and `fswatcher_integration` on clean diff strictly within `Expected write set`.

## Stop Conditions

- Pause if `git` CLI flags fail on Apple Git `2.50.1`, if `Cargo.toml` needs an unplanned crate (escalate to Coordinating Agent), or if `FSEvents` exhibits persistent event drops requiring debounce tuning.

## Risks and Escalation

- Risk: macOS `FSEvents` latency variance in automated tests. Mitigation: Use generous bounded wait assertions (e.g. 1.5 s max) while asserting 250 ms burst coalescing; escalate persistent OS watcher issues to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (second in `PG-001` merge order, rebased if needed, followed by combined Cargo test run).

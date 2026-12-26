# Task Plan: SQLite WAL ReviewStore, Login-Shell EnvResolver and macOS OsBridge

ID: TASK-002
Status: BLOCKED
Parent: EN-002
Requirements: DEC-003, DEC-004, DEC-006, DR-001, DR-002, DR-003, DR-004, DR-005, IR-002, IR-004, IR-005, SEC-001, SEC-002, SEC-003, SEC-005, BR-003, BR-005
Depends on: TASK-001
Parallel group: PG-001
Parallelization class: Parallel-partitioned
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Contract-first
Agent execution size: Medium
Expected agent cycles: 2
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-002-store-env-os
Worktree: ../wa-diff-wt-002
Expected write set: `src-tauri/src/store/mod.rs`, `src-tauri/src/store/migrations.rs`, `src-tauri/src/store/review_repo.rs`, `src-tauri/src/env/mod.rs`, `src-tauri/src/os/mod.rs`, `src-tauri/src/os/editors.rs`, `src-tauri/src/os/trash.rs`, `src-tauri/src/os/volume.rs`, `src-tauri/src/commands/os.rs`, `src-tauri/tests/store_env_os_integration.rs`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (Coordinating Agent reviews & merges before TASK-004)

## Objective

Implement and test the non-Git core Rust backend services inside the stubs scaffolded by `TASK-001`: SQLite WAL `ReviewStore` (`0600` permissions, pre-migration backups, transactional `Relocate` cascade, canonical `scope_key`, housekeeping preserving `open`/`outdated` annotations), allowlisted login-shell `EnvResolver`, and macOS `OsBridge` (Launch Services + `/Applications` + `~/Applications` + `/System/Applications` external editor discovery per `spec.md` approval condition #1 including `Antigravity IDE` and `iTerm 2`, macOS Trash with `lstat` + parent `realpath` symlink safety per condition #4, clipboard copy, and APFS volume locality detection).

## Execution Context

- Runs in `PG-001` Lane A in parallel with `TASK-003` (`GitExecutor` + `FsWatcher`) after `TASK-001` merges to `main`.
- Must strictly satisfy `spec.md` approval conditions #1 (detecting host `/Users/lim/Applications/iTerm.app`, `/System/Applications/Utilities/Terminal.app`, `/System/Library/CoreServices/Finder.app`, and `/Applications/*` IDEs including `Antigravity`) and #4 (`lstat` + parent `realpath` check for untracked broken/out-of-root symlinks moved to Trash).

## Implementation Boundary

- Must change: Fill out `src-tauri/src/store/*` (SQLite WAL store under `~/Library/Application Support/wa-diff/wa-diff.db` with `0700` dir & `0600` DB, `PRAGMA user_version` migrations with pre-migration timestamped backups retaining latest 5, CRUD for `workspaces`, `repos`, `viewed_states`, `annotations`, `preferences`, transactional `Relocate` cascade, and housekeeping pruning only stale `viewed_states` and >90-day `resolved` annotations while preserving `open`/`outdated`); fill out `src-tauri/src/env/mod.rs` (3 s bounded `$SHELL -l -c 'env -0'` allowlisted `EnvResolver` exposing diagnostic status for `OBS-003`); fill out `src-tauri/src/os/*` and `src-tauri/src/commands/os.rs` (path canonicalization guard `SEC-002`, Launch Services + multi-directory editor/terminal/Finder discovery + argv-only launcher `SEC-005`, macOS Trash move aborting on error `BR-003`, UTF-8 clipboard write, and `statfs` local-APFS detector).
- May change: Helper structs and SQLite indexes inside `src-tauri/src/store/*`.
- Must not change: Frozen `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/ipc/types.rs`, `src-tauri/src/git/**`, `src-tauri/src/watcher/**`, or `src/**` (peer-lane / shared-contract boundary).

## Planned Steps

1. Implement `store/migrations.rs` and `store/review_repo.rs` with `0700`/`0600` POSIX permissions, pre-migration backup rotation (max 5), transactional `Relocate` cascade, and housekeeping rules (`DR-001`–`DR-005`).
2. Implement `env/mod.rs` with 3 s timeout, `/bin/zsh` fallback, allowlist filtering (`PATH`, `SSH_AUTH_SOCK`, `GNUPGHOME`, `GIT_SSH_COMMAND`, `LANG`, `LC_*`, `HOME`, `TMPDIR`), diagnostic summary (`PATH`/`SSH_AUTH_SOCK` present flags, never raw secrets), and zero logging of values (`IR-002`, `SEC-003`, `OBS-003`).
3. Implement `os/editors.rs` (scanning `/Applications`, `~/Applications`, `/System/Applications`, `/System/Library/CoreServices` and Launch Services bundle IDs + `.app` CLI paths), `os/trash.rs` (`lstat` + parent `realpath` inside registered root + macOS Trash API aborting on error), `os/volume.rs` (`statfs` `MNT_LOCAL` check), and `commands/os.rs`.
4. Author comprehensive integration tests in `src-tauri/tests/store_env_os_integration.rs` covering every requirement and edge case.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/store_env_os_integration.rs`
- Test layers & real/mock boundary: `Unit` and `Integration` (real temp SQLite WAL DB on disk, real POSIX permission inspection, real macOS `statfs`, real temp file & broken-symlink Trash verification inside isolated temp dir; editor launch subprocess stubbed in unit tests, real detection verified read-only on host)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test store_env_os_integration && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` → exit `0`, 0 failures, 0 warnings
- Required cases: `0600`/`0700` perms; pre-migration backup creation & 5-file rotation; transactional `Relocate` updating `repos`/`viewed_states`/`annotations`; housekeeping preserving `open`/`outdated` while pruning >90d `resolved`; `EnvResolver` discarding non-allowlisted `OPENAI_API_KEY`/`GITHUB_TOKEN` env vars; path traversal `..` and out-of-root symlink escape rejected; broken/out-of-root symlink itself safely validated via `lstat`+parent `realpath` for Trash; host editor detector finds `IntelliJ IDEA`, `OpenIDEA`, `Visual Studio Code`, `Antigravity IDE`, `iTerm 2`, `Terminal`, and `Finder`
- Deferred to Verifying (independent-test): Finder/Dock standalone `.app` launch env test (`AC-013`) and full cross-module `AC-014`/`AC-018` black-box checks
- Pass thresholds: All unit and integration tests pass with 0 clippy warnings

## Completion Evidence

- Passing test output for `store_env_os_integration`, verified host editor detection list including `iTerm 2` and `Antigravity IDE`, and clean diff strictly within `Expected write set`.

## Stop Conditions

- Pause if any new Crate dependency not already in `Cargo.toml` is required (escalate to Coordinating Agent for contract update) or if `trash` crate behaves unexpectedly on macOS broken symlinks.

## Risks and Escalation

- Risk: Real Trash tests leaving stray temp files in user Trash. Mitigation: Use clearly named tiny temp files or sandboxed Trash API trait verified with 1 minimal real Trash smoke test; escalate contract changes to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (first in `PG-001` merge order).

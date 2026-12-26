# Task Plan: Outer-Loop Independent Testing and Pure Read-Only Implementation Check

ID: TASK-014
Status: BLOCKED
Parent: EN-004
Requirements: AC-001, AC-002, AC-003, AC-004, AC-005, AC-006, AC-007, AC-008, AC-009, AC-010, AC-011, AC-012, AC-013, AC-014, AC-015, AC-016, AC-017, AC-018, AC-019, AC-020, SEC-001, SEC-002, SEC-003, SEC-004, SEC-005, SEC-006, OBS-001, OBS-002, OBS-003
Depends on: TASK-013
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (mandatory GATE-004 release acceptance & AC-016 dogfooding)
Agent role/runtime: Independent Tester (independent-test) followed by Pure Read-Only Implementation Checker (implementation-check)
Agent collaboration pattern: Builder-verifier
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-014-outer-loop-verify
Worktree: ../wa-diff-wt-014
Expected write set: `tests/outer-loop/**`, `src-tauri/tests/outer_loop_ac_regression.rs`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`
Delegation level: D2
Monitoring level: M1
Supervision units: 3
Overnight-safe: No
Integration target/owner: main / Coordinating Agent (final acceptance by lim)
Human checkpoint: Mandatory GATE-004 Human Release Acceptance by lim (reviewing verbatim verification reports, Finder/Dock .app launch AC-013, authorizing /Applications/wa-diff.app install, and initiating 14-day dogfooding AC-016)

## Objective

Execute the `standard`-tier dual-loop `Verifying` stage in strictly isolated clean contexts: (1) `independent-test` (strictly test-only write boundary enforced by `pretool_guard.py` `--enforce-role independent-tester`) writes and runs black-box Functional, Integration, Smoke, E2E, Regression, Security, License, 30-repo Benchmark, and live UI Visual verification covering `AC-001`–`AC-015` and `AC-017`–`AC-020`, commits ONLY test files, and records `verify --stage test`; (2) pure read-only `implementation-check --expect-fingerprint` audits the exact final immutable `HEAD` against `intent.md`, `spec.md`, `plan.md`, and `DEC-001`–`DEC-007` and records `verify --stage check --tier standard --sync-phase`; (3) Coordinating Agent presents `GATE-004` verbatim to `lim` with ZERO post-check repository mutations.

## Execution Context

- Enters strictly after `TASK-013` merges on `main` (including `docs/plans/wa-diff-v1/rollout-checklist.md` and the release `.app` bundle) and Ticket `wa-diff-v1` is in `Verifying` phase.
- `pretool_guard.py` enforces role `independent-tester` (allowing writes ONLY to test paths in `Expected write set` and `.codex/tickets/reviews/`) and role `implementation-checker` (pure read-only on all tracked files).

## Implementation Boundary

- Must change: In Stage 1 (`independent-test`), author and commit ONLY black-box outer-loop tests under `tests/outer-loop/**` and `src-tauri/tests/outer_loop_ac_regression.rs` verifying `AC-001`–`AC-015` and `AC-017`–`AC-020`, live UI visual screenshots saved locally under `.codex/tickets/reviews/screenshots/`, and local test report under `.codex/tickets/reviews/`; in Stage 2 (`implementation-check`), make ZERO repository file edits—audit empirically against the exact post-Stage-1 `HEAD` fingerprint and save local audit report under `.codex/tickets/reviews/`.
- May change: Outer-loop test files and fixtures strictly inside `tests/outer-loop/**` and `src-tauri/tests/outer_loop_ac_regression.rs` during Stage 1 only.
- Must not change: ANY production source code (`src/**`, `src-tauri/src/**`), manifests (`Cargo.toml`, `package.json`, `tauri.conf.json`), or non-test docs (`rollout-checklist.md`, `intent.md`, `spec.md`, `plan.md`); ZERO commits after `implementation-check --expect-fingerprint` passes (other than committing the immutable `verification` event file).

## Planned Steps

1. Launch clean-context `independent-test` subagent (`--enforce-role independent-tester`) to audit Builder unit/integration tests, author & execute `tests/outer-loop/**` and `src-tauri/tests/outer_loop_ac_regression.rs` covering `AC-001`–`AC-015` and `AC-017`–`AC-020`, capture live app visual screenshots under `.codex/tickets/reviews/screenshots/`, commit ONLY the outer-loop test files, and record `tickets.py verify wa-diff-v1 --stage test --tier standard`.
2. Merge the verified outer-loop test branch cleanly onto `main` and compute the exact immutable `HEAD` fingerprint before invoking Stage 2.
3. Launch pure read-only `implementation-check` subagent (`--expect-fingerprint`) to independently run full verification commands, verify zero protected-surface hits and zero unplanned files, audit faithfulness to `intent.md`, `spec.md`, `plan.md`, and `DEC-001`–`DEC-007`, save local audit report under `.codex/tickets/reviews/`, and record `tickets.py verify wa-diff-v1 --stage check --tier standard --sync-phase`.
4. Commit the immutable `verification` event file and present the verbatim `independent-test` and `implementation-check` reports, `.app` bundle path, and `docs/plans/wa-diff-v1/rollout-checklist.md` to `lim` at `GATE-004`.

## Tests and Evals

- Test files to add/update: `tests/outer-loop/**`, `src-tauri/tests/outer_loop_ac_regression.rs`
- Test layers & real/mock boundary: `Functional`, `Integration`, `Smoke`, `E2E`, `Regression / NFR` (clean-context black-box tests against real compiled `arm64` Tauri binary, real temp APFS repos & linked worktrees, real local bare remotes, real `FSEvents`, real SQLite WAL, real macOS `phys_footprint` attribution, and live UI visual inspection; zero production code mocking)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml && bun test src/ && bun run test:functional && bun run test:e2e && scripts/audit/check_licenses.sh && scripts/bench/run_30repo_bench.sh --runs 5` → exit `0`, 0 failures, p95 ≤ 2.0 s, summed `phys_footprint` ≤ 300 MB, 0 non-OSS deps
- Required cases: Complete black-box coverage of `AC-001`–`AC-015` and `AC-017`–`AC-020`; concurrent external-writer `git fsck --no-progress` clean & zero stray files (`BR-005`); zero bare `--force` (`BR-002`); Error Boundary reload & lock/env hints (`AC-019`); CSP, `on_navigation` block & credential redaction (`AC-014`); live UI visual verification with 0 console/IPC errors
- Deferred to Verifying (independent-test): None (this task executes `Verifying`; only `AC-016` 14-day personal replacement and standalone Finder/Dock acceptance in `AC-013` require `lim` manual sign-off at `GATE-004`)
- Pass thresholds: Passing `verify --stage test --tier standard` + passing `verify --stage check --tier standard` (`pass` or `pass-with-followups`) on the exact final `HEAD` fingerprint with zero unresolved blockers or spec drift

## Completion Evidence

- Committed outer-loop test suite (`tests/outer-loop/**`, `src-tauri/tests/outer_loop_ac_regression.rs`), local verification reports & screenshots under `.codex/tickets/reviews/`, and immutable `tickets.py verify` events committed on `main`.

## Stop Conditions

- On `fail-drift`: Halt immediately (`Blocked`) and escalate to `lim` (never silently reinterpret `spec.md`).
- On `fail-rework`: Auto-return to `Executing` with `test-lock` active for up to 2 rework rounds; if round 2 still fails, trip fuse (`Blocked`) and escalate to `lim`.
- Never copy/install `/Applications/wa-diff.app` or push to remote without `lim`'s explicit `GATE-004` approval.

## Risks and Escalation

- Risk: Flaky live UI E2E timing or macOS TCC permission dialogs during standalone `.app` checks (`AC-013`). Mitigation: Isolate E2E temp workspace inside `${TMPDIR:-/tmp}` and document exact Finder/Dock macOS permission steps in `rollout-checklist.md`; escalate persistent signing/TCC issues to `lim`.

## Required Handoff

Present the verbatim `independent-test` and `implementation-check` reports, benchmark results, release `.app` bundle path, and `docs/plans/wa-diff-v1/rollout-checklist.md` to `lim` for `GATE-004` final release acceptance.

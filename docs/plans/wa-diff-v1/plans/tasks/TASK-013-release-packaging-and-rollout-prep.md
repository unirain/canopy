# Task Plan: Apple Silicon Release Packaging, License Audit and Rollout Checklist Prep

ID: TASK-013
Status: BLOCKED
Parent: EN-004
Requirements: AC-013, AC-015, AC-016, AC-020, NFR-001, NFR-002, NFR-003, NFR-006, NFR-007, SEC-004, SEC-006
Depends on: GATE-003
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Builder-verifier
Agent execution size: Small
Expected agent cycles: 1-2
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-013-package-rollout
Worktree: ../wa-diff-wt-013
Expected write set: `docs/plans/wa-diff-v1/rollout-checklist.md`, `scripts/audit/check_licenses.sh`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/tauri.conf.json`, `scripts/bench/run_30repo_bench.sh`
Delegation level: D2
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (commits rollout-checklist.md before entering Verifying; installation into /Applications/wa-diff.app waits for GATE-004)

## Objective

Build and smoke-verify the release Apple Silicon (`aarch64-apple-darwin`) `.app` bundle, run the final dependency license/zero-paid-endpoint audit (`AC-020`) and 30-repo release benchmark pre-check (`AC-015`), and author + commit `docs/plans/wa-diff-v1/rollout-checklist.md` (covering Finder/Dock launch check `AC-013`, `/Applications/wa-diff.app` install instructions, rollback steps, and 14-day dogfooding tracking `AC-016`) BEFORE advancing Ticket `wa-diff-v1` to `Verifying` (`TASK-014`).

## Execution Context

- Runs as the final Builder step in `Executing` after `GATE-003` clears so that `TASK-014` (`Verifying`) runs `independent-test` (test-only write boundary) and `implementation-check --expect-fingerprint` against a completely finalized non-test `HEAD`.
- Never installs directly into `/Applications/wa-diff.app` before `lim` approves `GATE-004`.

## Implementation Boundary

- Must change: Verify release build `bun run tauri build --target aarch64-apple-darwin` produces a clean ad-hoc signed `wa-diff.app` bundle; refine `scripts/audit/check_licenses.sh` if needed to cover all final dependencies and confirm 0 non-OSS deps & 0 remote paid endpoints; author `docs/plans/wa-diff-v1/rollout-checklist.md` detailing exact Finder/Dock verification (`AC-013`), macOS folder-access prompts, `/Applications/wa-diff.app` install command, instant rollback procedure, SQLite backup restore steps, and the 14-day GitHub Desktop replacement checklist (`AC-016`).
- May change: `scripts/audit/check_licenses.sh` and `docs/plans/wa-diff-v1/rollout-checklist.md`.
- Must not change: Production code (`src/**`, `src-tauri/src/**`) or approved `intent.md`/`spec.md`/`plan.md`.

## Planned Steps

1. Run `bun run tauri build --target aarch64-apple-darwin` and verify the built `.app` bundle starts cleanly in `--smoke` mode.
2. Run `scripts/audit/check_licenses.sh` (`AC-020`) and `scripts/bench/run_30repo_bench.sh --runs 5` (`AC-015`) against the release binary.
3. Author `docs/plans/wa-diff-v1/rollout-checklist.md` covering `AC-013`, `/Applications/wa-diff.app` install, rollback, and `AC-016` 14-day tracking.
4. Commit `TASK-013` cleanly onto `main` and advance Ticket `wa-diff-v1` to `Verifying` (`tickets.py phase wa-diff-v1 Verifying`) to unlock `TASK-014`.

## Tests and Evals

- Test files to add/update: `scripts/audit/check_licenses.sh`
- Test layers & real/mock boundary: `Smoke`, `Regression / NFR` (real compiled release `arm64` `.app` bundle, real lockfiles, real 30-repo APFS fixture)
- Commands: `scripts/audit/check_licenses.sh && scripts/bench/run_30repo_bench.sh --smoke && scripts/bench/run_30repo_bench.sh --runs 5 && bun run tauri build --target aarch64-apple-darwin` → exit `0`, 0 non-OSS deps, p95 ≤ 2.0 s, summed `phys_footprint` ≤ 300 MB, `.app` bundle built cleanly
- Required cases: Release bundle compiles cleanly for `aarch64-apple-darwin`; license audit passes 100% (`AC-020`); release binary passes 30-repo `--smoke` and `--runs 5` benchmarks (`NFR-001`–`NFR-003`)
- Deferred to Verifying (independent-test): Independent clean-context black-box `AC-001`–`AC-015`, `AC-017`–`AC-020` suite and pure read-only `implementation-check` (`TASK-014`)
- Pass thresholds: All build, license, and release benchmark commands exit `0`

## Completion Evidence

- Built `.app` bundle path, passing license audit and release benchmark logs, and committed `docs/plans/wa-diff-v1/rollout-checklist.md` on `main`.

## Stop Conditions

- Pause if release bundle signing/build fails or release binary regresses past 2.0 s / 300 MB `phys_footprint`; never copy into `/Applications/wa-diff.app` prior to `GATE-004`.

## Risks and Escalation

- Risk: Release bundle optimizer/minifier introducing WebKit runtime differences vs dev build. Mitigation: Always run `run_30repo_bench.sh --smoke` against the release `.app` binary before entering `Verifying`; escalate failures to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent to merge onto `main` and transition Ticket `wa-diff-v1` into `Verifying` (`TASK-014`).

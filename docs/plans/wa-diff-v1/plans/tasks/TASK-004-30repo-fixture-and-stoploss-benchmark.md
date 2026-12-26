# Task Plan: 30-Repo Benchmark Fixture and Architectural Stop-Loss Prototype

ID: TASK-004
Status: BLOCKED
Parent: EN-003
Requirements: DEC-001, DEC-003, DEC-005, NFR-001, NFR-002, NFR-003, NFR-004, NFR-007, AC-001, AC-015, AC-020
Depends on: TASK-002, TASK-003
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (mandatory stop-loss escalation on failure; delegated execution: Coordinating Agent)
Agent role/runtime: Researcher-Builder-Verifier (Local subagent)
Agent collaboration pattern: Researcher-builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-004-bench-prototype
Worktree: ../wa-diff-wt-004
Expected write set: `scripts/bench/generate_30repo_fixture.sh`, `scripts/bench/run_30repo_bench.sh`, `scripts/audit/check_licenses.sh`, `src/components/diff/DiffRendererAdapter.tsx`, `src/components/diff/DiffRendererAdapter.test.tsx`, `src/features/prototype/BenchHarness.tsx`, `src-tauri/src/commands/bench.rs`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src/components/diff/DiffRendererAdapter.tsx`, `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`
Delegation level: D2
Monitoring level: M1
Supervision units: 3
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: Mandatory stop-loss escalation to lim if ANY GATE-001 threshold (cold start <= 2.0 s, refresh <= 2.0 s, summed phys_footprint <= 300 MB, @pierre/diffs WKWebView or license check) fails

## Objective

Create the repeatable 30-repository APFS benchmark fixture (with isolated `${TMPDIR:-/tmp}/wa-diff-bench-30-$$` cleanup), implement both `--smoke` and `--runs 5` modes in `run_30repo_bench.sh`, wire the minimal end-to-end Tauri v2 + `@pierre/diffs` (Shiki Web Worker) + Radar prototype inside the pre-registered `BenchHarness.tsx` and `commands/bench.rs` stubs, audit all Cargo and npm/Bun dependency licenses (`NFR-007`/`AC-020`), and prove `NFR-001`–`NFR-003` + `A-SPEC-01` to clear `GATE-001`.

## Execution Context

- Executes sequentially after `PG-001` (`TASK-002` + `TASK-003`) integrates on `main`.
- Validates `A-SPEC-01` (`@pierre/diffs` React 19 + Shiki Web Worker + `WKWebView` behavior & open-source license) and establishes `DiffRendererAdapter.tsx` so `CodeMirror 6` fallback remains cleanly isolated if ever needed.

## Implementation Boundary

- Must change: Build `scripts/bench/generate_30repo_fixture.sh` (creates 30 temp local APFS Git repos, 100–5,000 tracked files each, ≥ 3 linked worktrees, 10 dirty repos totaling ~100 modified files, plus a 500-line and 2,000-line diff fixture inside a unique `${TMPDIR:-/tmp}/wa-diff-bench-30-$$` directory with `trap` cleanup and optional `--keep` teardown before reruns); build `scripts/bench/run_30repo_bench.sh` supporting `--smoke` (1-run fast boot + load check) and `--runs 5` (5 cold boots measuring p95 startup-to-interactive latency, external-edit-to-UI refresh latency, and summed `phys_footprint` via `diagnostics/footprint.rs` cross-checked with `/usr/bin/footprint`); build `scripts/audit/check_licenses.sh` checking Cargo & Bun lockfiles for OSS licenses and zero paid external endpoints; implement `DiffRendererAdapter.tsx` wrapping `@pierre/diffs` (Shiki Web Worker), `BenchHarness.tsx`, and `commands/bench.rs`; save benchmark report to `.codex/tickets/reviews/wa-diff-v1-bench-gate001.md` and capture WKWebView screenshots under `.codex/tickets/reviews/screenshots/`.
- May change: Benchmark helper utilities and prototype views within `Expected write set`.
- Must not change: Core `store/`, `git/`, `watcher/` business logic or frozen `lib.rs`/`App.tsx` registration (report regressions if discovered rather than hacking around them).

## Planned Steps

1. Write `scripts/bench/generate_30repo_fixture.sh` (with `${TMPDIR:-/tmp}` unique dir + cleanup) and `scripts/audit/check_licenses.sh`; run license audit immediately to verify `@pierre/diffs` and all crates/npm packages pass `NFR-007`.
2. Implement `src/components/diff/DiffRendererAdapter.tsx` wrapping `@pierre/diffs` with Shiki Web Worker tokenization and fill out `BenchHarness.tsx` + `commands/bench.rs`.
3. Write `scripts/bench/run_30repo_bench.sh` (`--smoke` and `--runs 5` modes) and execute both modes against the compiled Tauri v2 `arm64` binary, cross-checking `responsibility_get_pid_responsible_for_pid` against `/usr/bin/footprint`.
4. Capture 2-round visual screenshot verification of the prototype inside `WKWebView` (`.codex/tickets/reviews/screenshots/wa-diff-v1-task004-*.png`) and write `.codex/tickets/reviews/wa-diff-v1-bench-gate001.md`.
5. Evaluate `GATE-001`: if all metrics pass, merge to `main` and revalidate `PHASE-002` task paths; if ANY metric fails, HALT and escalate to `lim`.

## Tests and Evals

- Test files to add/update: `src/components/diff/DiffRendererAdapter.test.tsx`, `scripts/bench/run_30repo_bench.sh`, `scripts/audit/check_licenses.sh`
- Test layers & real/mock boundary: `Unit`, `Smoke`, `E2E`, `Regression / NFR` (real compiled Tauri v2 macOS `arm64` binary, real `WKWebView`, real 30-repo APFS fixture, real `FSEvents`, real `phys_footprint` accounting—zero core mocking)
- Commands: `bun test src/components/diff/DiffRendererAdapter.test.tsx && scripts/audit/check_licenses.sh && scripts/bench/run_30repo_bench.sh --smoke && scripts/bench/run_30repo_bench.sh --runs 5` → exit `0`, p95 cold start ≤ 2.0 s, p95 refresh ≤ 2.0 s, summed `phys_footprint` ≤ 300 MB, 0 non-OSS deps
- Required cases: 30-repo `--smoke` boot check passes cleanly; 30-repo cold start p95 ≤ 2.0 s (`NFR-001`); external edit incremental refresh p95 ≤ 2.0 s (`NFR-002`); summed `phys_footprint` (`wa-diff` + responsible `com.apple.WebKit.*` helpers with 500-line diff open) ≤ 300 MB (`NFR-003`); 2,000-line diff scrolling without > 100 ms main-thread stall (`NFR-004`); `@pierre/diffs` Shiki Worker & license pass (`A-SPEC-01`, `NFR-007`)
- Deferred to Verifying (independent-test): Final full-app packaged release re-benchmark (`AC-001`, `AC-015`, `AC-020`) after all 8 capabilities land
- Pass thresholds: 100% pass on all 4 `GATE-001` numeric/compatibility criteria

## Completion Evidence

- Local benchmark report `.codex/tickets/reviews/wa-diff-v1-bench-gate001.md` with raw 5-run timings and per-PID `phys_footprint` breakdown, passing `check_licenses.sh` output, and WKWebView prototype screenshots under `.codex/tickets/reviews/screenshots/`.

## Stop Conditions

- **Mandatory Stop-Loss**: Immediately halt and escalate to `lim` if p95 cold start > 2.0 s, p95 refresh > 2.0 s, summed `phys_footprint` > 300 MB, `@pierre/diffs` fails inside macOS `WKWebView`, or any core dependency violates `NFR-007`.

## Risks and Escalation

- Risk: WebKit memory spike from eager Shiki grammar loading or non-virtualized DOM. Mitigation: Configure lazy per-language Shiki grammar loading, Web Worker offloading, and strict virtualization before re-measuring; escalate to `lim` if still above 300 MB.

## Required Handoff

Return the agent execution report + `.codex/tickets/reviews/wa-diff-v1-bench-gate001.md` to the Coordinating Agent to evaluate `GATE-001` (or escalate to `lim` on stop-loss breach).

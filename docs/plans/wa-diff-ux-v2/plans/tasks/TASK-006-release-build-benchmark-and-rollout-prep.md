# Task Plan: Release arm64 .app Build, 5-Run 30-Repo Benchmark, License Audit & Rollout Checklist

ID: TASK-006
Status: BLOCKED
Parent: IMPR-001
Requirements: NFR-001, NFR-002, NFR-003, NFR-005, OBS-002, BR-005, SEC-003
Depends on: GATE-002
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (AI delegate: Coordinating Agent)
Agent role/runtime: Release & Benchmark Builder (local subagent)
Agent collaboration pattern: Builder-verifier
Agent execution size: Small
Expected agent cycles: 1-2
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-006-release-build-and-rollout
Worktree: ../wa-diff-ux-wt-006
Expected write set: `docs/plans/wa-diff-ux-v2/rollout-checklist.md`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `scripts/bench/run_30repo_bench.sh`, `scripts/audit/check_licenses.sh`
Delegation level: D2
Monitoring level: M1
Supervision units: 2
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: Must commit cleanly to main BEFORE advancing wa-diff-ux-v2 to Verifying; do NOT overwrite /Applications/wa-diff.app until GATE-003 human acceptance

## Objective

Build the release Apple Silicon (`aarch64-apple-darwin`) `wa-diff.app` bundle, verify ad-hoc `codesign`, run the full OSS license audit (`NFR-005`) and 5-run 30-repo release benchmark (`NFR-001`–`NFR-003`) compared side-by-side against the `wa-diff-v1` baseline, and commit `docs/plans/wa-diff-ux-v2/rollout-checklist.md` (with v1 `.app` backup, SQLite snapshot backup, install, Finder/Dock check, 7-day dogfooding, and rollback steps) so `TASK-007` (`Verifying`) audits the final immutable release candidate `HEAD`.

## Execution Context

- Runs after `GATE-002` confirms all Rust and frontend UX changes are integrated cleanly on `main`.
- Must NEVER overwrite `/Applications/wa-diff.app` prior to `lim`'s explicit `GATE-003` release acceptance.
- Stores benchmark JSON/reports locally under `.codex/tickets/reviews/` (never committed) while committing only `docs/plans/wa-diff-ux-v2/rollout-checklist.md` (executing `scripts/audit/check_licenses.sh` read-only; any SPDX normalization for `tauri-plugin-dialog` was already settled at `TASK-001` / `GATE-001`).

## Implementation Boundary

- Must change:
  - Author `docs/plans/wa-diff-ux-v2/rollout-checklist.md` detailing exact pre-install backup commands (backing up current `/Applications/wa-diff.app` and `~/Library/Application Support/wa-diff/wa-diff.db`), release `.app` install & `codesign --verify`, Finder/Dock launch smoke (`AC-001`, `AC-007`), side-by-side v1 vs v2 benchmark comparison table, 7-day dogfooding checklist (`AC-012`), and instant rollback procedure to `3fa8ac7` + SQLite backup.
  - Execute `bun run tauri build --target aarch64-apple-darwin`, `codesign --verify --deep --strict`, `scripts/audit/check_licenses.sh`, and `scripts/bench/run_30repo_bench.sh --runs 5` (saving raw JSON to `.codex/tickets/reviews/wa-diff-ux-v2-bench-release.json`).
- May change: Local non-committed benchmark artifacts under `.codex/tickets/reviews/`.
- Must not change: Production Rust/React source code, `/Applications/wa-diff.app`, or user's live `~/Library/Application Support/wa-diff/wa-diff.db`.

## Planned Steps

1. Run `scripts/audit/check_licenses.sh` and verify 100% open-source compatible Cargo & npm/Bun dependencies including `tauri-plugin-dialog`.
2. Build release `.app` via `bun run tauri build --target aarch64-apple-darwin` and verify `codesign --verify --deep --strict` + `.app` SHA-256.
3. Run 5-run 30-repo release benchmark (`scripts/bench/run_30repo_bench.sh --runs 5`) saving output to `.codex/tickets/reviews/wa-diff-ux-v2-bench-release.json`, and verify all thresholds (`coldStart p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `phys_footprint max ≤ 300.0 MB` Rust & CLI, `scroll2000 maxFrame ≤ 100.0 ms`).
4. Write `docs/plans/wa-diff-ux-v2/rollout-checklist.md` with exact recorded metrics, backup/install/smoke/dogfooding/rollback instructions, and commit with `task` event.

## Tests and Evals

- Test files to add/update: Not applicable — release packaging, benchmark capture, license verification, and rollout documentation task (outer-loop E2E/regression tests are authored in `TASK-007`).
- Test layers & real/mock boundary: `Smoke` + `Regression / Benchmark`; real compiled release macOS `arm64` `.app` bundle + real 30-repo APFS fixture + real `footprint` CLI; zero mocking.
- Commands: `bun run tauri build --target aarch64-apple-darwin && scripts/audit/check_licenses.sh && scripts/bench/run_30repo_bench.sh --runs 5` → exit `0`, signed `.app` produced, 0 non-OSS dependencies, all benchmark metrics strictly within `NFR-001`–`NFR-003`.
- Required cases: Release `.app` bundle builds and passes `codesign --verify`; 5-run cold start, refresh, `responsible_pid` + `footprint` CLI memory, and 2k scroll all pass with headroom; license audit confirms zero paid endpoints and permissive OSS licenses.
- Deferred to Verifying (independent-test): Independent re-verification of release `.app`, 30-repo benchmark, and full outer-loop `AC-001`–`AC-011` (`TASK-007`).
- Pass thresholds: `coldStart p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `phys_footprint max ≤ 300.0 MB` (Rust & CLI), `scroll2000 maxFrame ≤ 100.0 ms`, `check_licenses.sh` exit `0`.

## Completion Evidence

Commit SHA on `feat/ux-task-006-release-build-and-rollout`, `docs/plans/wa-diff-ux-v2/rollout-checklist.md`, `.codex/tickets/reviews/wa-diff-ux-v2-bench-release.json`, signed `.app` path & SHA-256, and structured execution report.

## Stop Conditions

- Any 30-repo benchmark threshold breaches `NFR-001`–`NFR-003`.
- Any dependency license fails `NFR-005` or `tauri build` fails code signing.

## Risks and Escalation

- **Risk**: Release `.app` bundle memory footprint increases unexpectedly after adding `tauri-plugin-dialog` or native menu. **Mitigation**: Measured quantitatively via both Rust `responsible_pid` and independent `footprint` CLI before entering `Verifying`. **Escalation**: Coordinating Agent → `lim` if `> 300 MB`.

## Required Handoff

Return the standard agent execution report to Coordinating Agent for merge to `main` and transition of `wa-diff-ux-v2` to `Verifying` (`TASK-007`).

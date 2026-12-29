# Task Plan: Signed arm64 Packaging, Dual 30-Repo Benchmark (Blame OFF + Blame ON) & Rollout Checklist

ID: TASK-006
Status: BLOCKED
Parent: IMPR-001
Requirements: NFR-001, NFR-002, SEC-001, SEC-002, DR-001, OBS-002, AC-008, AC-010
Depends on: TASK-005, GATE-002
Parallel group: None
Parallelization class: Environment-blocked
Primary engineer: lim
Agent role/runtime: Release & Benchmark Builder (local macOS Apple Silicon host)
Agent collaboration pattern: Sequential high-risk
Agent execution size: Small
Expected agent cycles: 1-2
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-006-release-build-bench-rollout`
Worktree: `../wa-diff-ux-v3-wt-006`
Expected write set: `scripts/bench/run_30repo_bench.sh`, `docs/plans/wa-diff-ux-v3/rollout-checklist.md`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `OBS-002` dual benchmark JSON report (`.codex/tickets/reviews/wa-diff-ux-v3-bench-release.json`), `BenchHarness` Blame JSON keys from `TASK-004`
Delegation level: D2
Monitoring level: M1
Supervision units: 1.0
Overnight-safe: No
Integration target/owner: `main` / `lim` (via Coordinator)
Human checkpoint: Do NOT overwrite `/Applications/wa-diff.app` — installation strictly awaits `GATE-003` after `TASK-007`

## Objective

Extend `scripts/bench/run_30repo_bench.sh` to validate and report both `NFR-001` (`Blame OFF`) and `NFR-002` (`Blame ON`) 5-run metrics, build and ad-hoc sign the `arm64` `wa-diff.app` release candidate, verify OSS licenses and live `wa-diff.db` non-mutation, and author `docs/plans/wa-diff-ux-v3/rollout-checklist.md` (with verified v2 backup/rollback scripts and 7-day trial log).

## Execution Context

- Depends on `GATE-002` (`TASK-005` merged to `main`).
- Must execute serially on the local macOS Apple Silicon host with no concurrent Cargo/Playwright jobs so memory and frame timings are unconfounded.
- Must commit `run_30repo_bench.sh` and `rollout-checklist.md` to `main` BEFORE entering `Verifying` (`TASK-007`) so Stage 2 `implementation-check --expect-fingerprint` audits the exact release candidate `HEAD`.

## Implementation Boundary

- Must change:
  - `scripts/bench/run_30repo_bench.sh`: Add explicit `--app {path}` / `--bin {path}` flag (defaulting to `$TARGET_DIR/aarch64-apple-darwin/release/bundle/macos/wa-diff.app/Contents/MacOS/wa-diff` when `--no-build` is passed or `--app` is given, printing its executable SHA-256 so stale `target/release/wa-diff` is never executed); preserve all `NFR-001` (`Blame OFF`) sampling, `/usr/bin/footprint` check at `WA_DIFF_BENCH_READY`, external-edit refresh trigger, and JSON fields unchanged; export per-run `WA_DIFF_BENCH_BLAME_READY` and `WA_DIFF_BENCH_BLAME_ACK` paths, wait for `WA_DIFF_BENCH_BLAME_READY` after the external edit phase, independently run `/usr/bin/footprint` CLI to record `blameIdle500FootprintCliMb`, touch `WA_DIFF_BENCH_BLAME_ACK`, then wait for `WA_DIFF_BENCH_OUT` and enforce ALL `NFR-001` + `NFR-002` checks (`blameIdle500MemMb ≤ 300.0`, `blameIdle500FootprintCliMb ≤ 300.0`, `blameScroll2000MaxFrameMs ≤ 100.0`, `blameFetch500P95Ms ≤ 800.0`); verify live `~/Library/Application Support/wa-diff/wa-diff.db` SHA-256 unchanged before and after runs.
  - `docs/plans/wa-diff-ux-v3/rollout-checklist.md`: Document exact build/codesign/lipo/SHA-256 commands and candidate executable SHA-256, side-by-side `v2` vs `v3` (`Blame OFF` + `Blame ON`) 5-run benchmark table with documented measurement conditions (`1280×800` Retina, `timer_display_asleep`), backup/install script preserving `v2` (`71919359…`) + WAL-consistent SQLite `.backup` under `~/Library/Application Support/wa-diff/backups/ux-v3-{timestamp}/`, rollback script restoring `v2`, post-install native smoke checklist (`⌘1`/`⌘O`/`⌘,`/`⌘P`/`⌘⇧N`/`⌘R`, physical Finder drag-drop), and a blank 7-day real-world trial table (`AC-010`).
- May change: Local benchmark JSON report saved strictly under `.codex/tickets/reviews/wa-diff-ux-v3-bench-release.json` (never committed).
- Must not change: `/Applications/wa-diff.app`, `~/Library/Application Support/wa-diff/wa-diff.db`, `src/**`, `src-tauri/**`, `tests/**`, or any protected file.

## Planned Steps

1. Open worktree `../wa-diff-ux-v3-wt-006` on `feat/ux-v3-task-006-release-build-bench-rollout` from `main` (post-`GATE-002`) and record `tickets.py branch`.
2. Update `scripts/bench/run_30repo_bench.sh` with `--app` binary targeting, the `WA_DIFF_BENCH_BLAME_READY` / `WA_DIFF_BENCH_BLAME_ACK` `/usr/bin/footprint` CLI handshake, and `NFR-002` threshold checks alongside unchanged `NFR-001`.
3. Build and ad-hoc sign `aarch64-apple-darwin` `wa-diff.app` using shared `CARGO_TARGET_DIR` pointing at main's `src-tauri/target`, verify `codesign --verify --deep --strict --verbose=2 "$APP"`, `lipo -archs`, `shasum -a 256`, and `scripts/audit/check_licenses.sh`.
4. Run 5-run benchmark (`scripts/bench/run_30repo_bench.sh --runs 5 --no-build --app "$APP" --report .codex/tickets/reviews/wa-diff-ux-v3-bench-release.json`) AND 5-run 30-repo discovery pre-scan (`cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture`), verifying live `wa-diff.db` SHA-256 unchanged and all `NFR-001`/`NFR-002` thresholds passing.
5. Write `docs/plans/wa-diff-ux-v3/rollout-checklist.md`, record `tickets.py task TASK-006 --status Done`, commit cleanly with ticket events (excluding `.codex/`), and merge to `main`.

## Tests and Evals

- Test files to add/update: Not applicable — `TASK-006` is release packaging, benchmark script verification, and rollout documentation; outer-loop automated tests are owned by `TASK-007` (`independent-test`).
- Test layers & real/mock boundary: Smoke + Regression / Benchmark (real signed `arm64` `.app`, real 30-repo APFS fixture with `≥ 10` commits, real `WKWebView`, real macOS `responsible_pid` + `footprint` CLI — zero mocking)
- Commands:
  - `bun run tauri build --target aarch64-apple-darwin && codesign --force --deep --sign - "$APP" && codesign --verify --deep --strict --verbose=2 "$APP" && lipo -archs "$APP/Contents/MacOS/wa-diff" && shasum -a 256 "$APP/Contents/MacOS/wa-diff"` → exit 0, `arm64`, valid strict signature
  - `scripts/audit/check_licenses.sh` → exit 0, 0 violations
  - `scripts/bench/run_30repo_bench.sh --runs 5 --no-build --app "$APP" --report .codex/tickets/reviews/wa-diff-ux-v3-bench-release.json` → exit 0, all `NFR-001` & `NFR-002` thresholds green (including both Rust & `/usr/bin/footprint` CLI Blame-ON idle checks)
  - `cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture` → exit 0, 5-run `p95 ≤ 1500 ms`
- Required cases: 5-run `Blame OFF` (`cold p95 ≤ 2000 ms`, `refresh p95 ≤ 2000 ms`, `idle max ≤ 300.0 MB` Rust & CLI, `scroll2000 max ≤ 100.0 ms`, `30-repo discovery p95 ≤ 1500 ms`) AND 5-run `Blame ON` (`Split` + `wordWrap = true`: `idle max ≤ 300.0 MB` Rust & CLI, `scroll2000 max ≤ 100.0 ms`, 5 uncached 500-line blame fetches `p95 ≤ 800 ms`); live `wa-diff.db` SHA-256 identical before and after.
- Deferred to Verifying (independent-test): Independent re-run of `--smoke` and 5-run benchmark on the signed `.app` by Stage 1 & Stage 2 clean-context verifiers (`TASK-007`).
- Pass thresholds: 100% of `NFR-001`, `NFR-002`, license, codesign, and DB-immutability checks green.

## Completion Evidence

Commit SHA on `feat/ux-v3-task-006-release-build-bench-rollout`, signed `.app` executable SHA-256, `codesign` & `check_licenses.sh` outputs, `.codex/tickets/reviews/wa-diff-ux-v3-bench-release.json`, committed `docs/plans/wa-diff-ux-v3/rollout-checklist.md`, and `tickets.py task TASK-006 --status Done` event.

## Stop Conditions

Pause and escalate immediately if: any `NFR-001` or `NFR-002` metric breaches threshold; `codesign` or `check_licenses.sh` fails; or live `wa-diff.db` SHA-256 changes during benchmark runs. Never overwrite `/Applications/wa-diff.app` during `TASK-006`.

## Risks and Escalation

- Risk: `Blame ON` (`Split` + `wordWrap = true`) memory or scroll jank exceeding `300.0 MB` / `100.0 ms` in live `WKWebView`. Mitigation: Stop before `Verifying`, profile root cause (e.g., `BlameDiffRenderer` overscan/DOM size), fix under a targeted rework commit, rebuild, and re-measure. Escalate to `lim` if threshold requires a tradeoff.

## Required Handoff

Return the standard agent execution report with exact signed binary SHA-256, before/after benchmark table, and confirmation that `main` is ready to advance to `Verifying` (`TASK-007`).

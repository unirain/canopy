# Enabler Plan: 30-Repo Benchmark Fixture and Architectural Stop-Loss Prototype

ID: EN-003
Status: Draft
Parent phase: PHASE-001
Requirements: DEC-001, DEC-003, DEC-005, NFR-001, NFR-002, NFR-003, NFR-004, NFR-007, AC-001, AC-015, AC-020
Depends on: EN-001, EN-002
Unlocks: EP-001, EP-002, EP-003
Owner: lim (mandatory stop-loss escalation)
Parallel group: None

## Outcome

Construct the repeatable 30-repository local APFS benchmark fixture (with safe `TMPDIR`-scoped unique isolation and cleanup) and minimal end-to-end Tauri v2 + `@pierre/diffs` (Shiki Web Worker) + Radar prototype to empirically validate the mandatory architectural stop-loss thresholds (`NFR-001` cold start ≤ 2.0 s p95, `NFR-002` incremental refresh ≤ 2.0 s p95, `NFR-003` summed macOS `phys_footprint` ≤ 300 MB via responsible-PID WebKit attribution, and `A-SPEC-01`/`NFR-007` `@pierre/diffs` license + WKWebView compatibility) before full feature buildout.

## Current-System Evidence

- Depends on `TASK-001` (`phys_footprint` probe + Tauri v2 shell), `TASK-002` (`ReviewStore`), and `TASK-003` (`GitExecutor` + `FsWatcher`).
- `spec.md` `NFR-003` mandates halting full feature implementation if the 30-repo prototype fails any threshold.

## Produced Contracts and Boundaries

- Deterministic 30-repo benchmark generator and runner (`scripts/bench/generate_30repo_fixture.sh`, `scripts/bench/run_30repo_bench.sh` supporting both `--smoke` 1-run fast check and `--runs 5` p95 benchmark, using isolated `${TMPDIR:-/tmp}/wa-diff-bench-30-$$` with automatic cleanup).
- Dependency license & zero-paid-endpoint audit script (`scripts/audit/check_licenses.sh`) verifying `NFR-007` and `AC-020`.
- Verified `@pierre/diffs` React 19 + Shiki Web Worker adapter contract (`src/components/diff/DiffRendererAdapter.tsx`) proving zero Safari/WKWebView blockers (or triggering clean fallback decision to `CodeMirror 6` `@codemirror/merge`).

## Work Packages

- `TASK-004`: Build 30-repo APFS benchmark fixture (`--smoke` and `--runs 5` modes), wire minimal Radar + `@pierre/diffs` prototype via pre-stubbed `BenchHarness.tsx` and `commands/bench.rs`, run 5-run p95 latency + responsible-PID `phys_footprint` benchmark and license audit, and produce the `GATE-001` evidence report.

## Sequence and Parallelization

Sequential gatekeeper (`TASK-004`) running immediately after `PG-001` integrates onto `main`.

## Tests, Evals, and Completion Evidence

- `scripts/bench/run_30repo_bench.sh --smoke` and `scripts/bench/run_30repo_bench.sh --runs 5` → p95 cold start ≤ 2.0 s, p95 external-change refresh ≤ 2.0 s, summed `phys_footprint` (`wa-diff` + responsible `com.apple.WebKit.*`) ≤ 300 MB.
- `scripts/audit/check_licenses.sh` → 100% open-source compatible licenses, 0 paid external endpoints.
- Live WKWebView screenshot confirming `@pierre/diffs` syntax + word-level diff rendering inside Tauri v2 saved to `.codex/tickets/reviews/screenshots/`.

## Downstream Unlocks

Passing `GATE-001` unlocks `PHASE-002` (`EP-001`, `EP-002`, `EP-003`, starting with `PG-002`: `TASK-005` and `TASK-006`).

## Risks and Human Checkpoints

- **Mandatory Stop-Loss Escalation**: If cold start > 2.0 s, refresh > 2.0 s, summed `phys_footprint` > 300 MB, or `@pierre/diffs` fails in `WKWebView` / license audit, execution MUST halt and escalate immediately to `lim` with measured numbers and concrete fallback options (`CodeMirror 6` adapter swap or architecture re-selection).

## Exit Gate

- Gate: `GATE-001`
- Required evidence: Saved benchmark report `.codex/tickets/reviews/wa-diff-v1-bench-gate001.md` + license audit output + passing `TASK-004` checks + path revalidation for `PHASE-002`.
- Human approval: Conditional (required immediately if any stop-loss threshold fails; autonomous progression if all thresholds pass cleanly under the ratified governance exception)

# Task Plan: Outer-Loop Independent Verification (independent-test → implementation-check)

ID: TASK-007
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, BR-001, BR-002, BR-003, BR-004, BR-005, DR-001, DR-002, IR-001, IR-002, IR-003, IR-004, SEC-001, SEC-002, SEC-003, NFR-001, NFR-002, NFR-003, NFR-004, NFR-005, OBS-001, OBS-002, DEC-001, DEC-002, DEC-003, DEC-004, DEC-005
Depends on: TASK-006
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (GATE-003 final release acceptance)
Agent role/runtime: Stage 1 independent-tester (clean subagent, test-only) → Stage 2 implementation-checker (clean subagent, pure read-only)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-007-outer-loop-verify
Worktree: ../wa-diff-ux-wt-007
Expected write set: `tests/outer-loop/e2e/wa-diff-ac.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts`, `src-tauri/tests/outer_loop_ac_regression.rs`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`
Delegation level: D2
Monitoring level: M1
Supervision units: 3
Overnight-safe: No
Integration target/owner: main / Coordinating Agent → lim (GATE-003)
Human checkpoint: Mandatory GATE-003 final human release acceptance (plus immediate escalation on fail-drift or > 2 fail-rework rounds)

## Objective

Execute clean-context `standard`-tier dual-loop verification on the release candidate: Stage 1 (`independent-test`, strictly test-only write boundary) audits Builder tests, writes/updates black-box outer-loop Playwright WebKit E2E and Rust regression tests proving `AC-001`–`AC-011`, runs the 5-run 30-repo & pre-scan benchmarks, and captures fresh multi-resolution light/dark screenshots; Stage 2 (`implementation-check`, pure read-only) independently verifies code, tests, `--expect-fingerprint`, and faithfulness to approved `intent.md`, `spec.md` v0.2, and `plan.md` before `GATE-003`.

## Execution Context

- `wa-diff-ux-v2` enters `Verifying` phase only after `TASK-006` merges to `main`.
- Stage 1 runs with `--enforce-role independent-tester` (strictly forbidden from editing production code or weakening failing assertions) and records `tickets.py verify wa-diff-ux-v2 --stage test --tier standard ...`.
- After Stage 1 outer-loop tests integrate cleanly into `main`, Stage 2 runs in a fresh pure read-only clean context with `--expect-fingerprint` matching `main` `HEAD` and records `tickets.py verify wa-diff-ux-v2 --stage check --tier standard --sync-phase ...`.
- **Important `check_implementation.py` guardrail**: `--enforce-role independent-tester` enforces `weakened-test-net-loss` (`deleted > added` on any modified test file fails). Stage 1 MUST therefore keep net line delta `≥ 0` on modified `tests/outer-loop/e2e/wa-diff-ac.spec.ts` and `src-tauri/tests/outer_loop_ac_regression.rs` (preserving full v1 behavioral regression assertions adapted to the redesigned v2 UI alongside expanded v2 checks, and placing dedicated new v2 UX/geometry/onboarding E2E suites in `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts`).

## Implementation Boundary

- Must change (Stage 1 `independent-test` ONLY; Stage 2 `implementation-check` is pure read-only):
  - Update `tests/outer-loop/e2e/wa-diff-ac.spec.ts` (maintaining net line delta `≥ 0` and preserving all v1 behavioral invariants under v2 UI) and author `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts` to black-box verify `AC-001`, `AC-003`, `AC-004`, `AC-005`, `AC-006`, `AC-007`, `AC-008`, `OBS-001`, and `NFR-004` across `1024×680`, `1280×800`, and `1440×900` (light & dark): honest zero-repo onboarding, multi-parent intake preview + mixed drop, default Inbox launch, `待处理` 4-tier sidebar order, `≤ 5` topbar anchor groups, bottom-left embedded Commit box `≥ 5` visible file rows + clean-tree Amend + Hook preservation, exclusive right Notes drawer, in-place file/untracked-dir/hunk `Discard` + Commit Graph `Revert` + in-flow Conflict Banner, decoupled 3-tab Preferences (`⌘,`/`⌘⌥D`), single-owner shortcuts (`⌘⇧A` no double-fire), full 9-family spec-ID & `scope: uncommitted` DOM + `title`/`aria-label` zero-leak check across all 11 baseline surfaces, Chinese copy + glossary check, and fresh visual screenshots saved to `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-outer-loop-*.png`.
  - Update `src-tauri/tests/outer_loop_ac_regression.rs` (maintaining net line delta `≥ 0`) to black-box verify `AC-002`, `AC-009`, `AC-010`, and `AC-011` (intake token security, retired raw-path WebView IPC check, `FU-001` exact parent equality, `FU-002` `run_bench_scan` scoping, `DiffBundle.untrackedDirs` mixed vs pure untracked dirs, deterministic sorted BFS 100-repo cap, v1 SQLite upgrade preservation, `git fsck` clean, and 5-run 30-repo APFS pre-scan `p95 ≤ 1500 ms`).
  - On `fail-rework` (`≤ 2` rounds), return to `Executing` with `test-lock` active; on `fail-drift` or `> 2` rework rounds, halt in `Blocked` and escalate to `lim`.
- May change: Local non-committed reports and screenshots under `.codex/tickets/reviews/`.
- Must not change: ANY production code (`src/**`, `src-tauri/src/**`, `src-tauri/Cargo.toml`), any protected file, or any existing passing Builder assertions.

## Planned Steps

1. Advance `wa-diff-ux-v2` to `Verifying` and launch isolated Stage 1 `independent-test` subagent on `../wa-diff-ux-wt-007`.
2. Stage 1 authors/runs black-box `tests/outer-loop/e2e/wa-diff-ac.spec.ts` and `src-tauri/tests/outer_loop_ac_regression.rs`, re-runs full Rust/TS/Playwright/license/5-run 30-repo benchmark suites, captures fresh multi-resolution screenshots, writes local report `.codex/tickets/reviews/wa-diff-ux-v2-test-{sha8}.md`, and records `verify --stage test --tier standard`.
3. Integrate Stage 1 test commits into `main` (if passing) and launch isolated pure read-only Stage 2 `implementation-check` subagent against final `main` `HEAD` (`--expect-fingerprint`).
4. Stage 2 audits empirical command evidence, test integrity, write-set adherence, and spec/intent faithfulness, writes `.codex/tickets/reviews/wa-diff-ux-v2-check-{sha8}.md`, and records `verify --stage check --tier standard --sync-phase`.
5. Present verbatim verification reports and `rollout-checklist.md` to `lim` at `GATE-003`.

## Tests and Evals

- Test files to add/update: `tests/outer-loop/e2e/wa-diff-ac.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts`, `src-tauri/tests/outer_loop_ac_regression.rs`
- Test layers & real/mock boundary: `Functional` + `Integration` + `Smoke` + `E2E` + `Regression`; real compiled macOS `arm64` `.app`, real temp Git repos/APFS/SQLite, real Playwright WebKit rendering at `1024×680`, `1280×800`, `1440×900` (light & dark); zero mocking of core business/security logic.
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && bun run typecheck && bun run lint && bun test src/ && bun run test:functional && bun run test:e2e && scripts/audit/check_licenses.sh && scripts/bench/run_30repo_bench.sh --runs 5` → exit `0`, 0 failures, 0 console errors, 0 bounding-box overlaps, 0 leaked 9-family spec IDs, all NFR thresholds passing.
- Required cases: Complete black-box verification of `AC-001` through `AC-011` and all 4 `spec.md` v0.2 approval conditions (`⌘⇧A` single-owner + `!isEditableTarget`, `DiffBundle.untrackedDirs`, 9-family + tooltip zero-leak across all 9 baseline files, deterministic sorted BFS 100-repo cap).
- Deferred to Verifying (independent-test): None — this task IS the outer-loop `Verifying` stage (`AC-012` 7-day dogfooding is manual by `lim` post-`GATE-003`).
- Pass thresholds: Stage 1 `verify --stage test` = `pass`, Stage 2 `verify --stage check` = `pass` or `pass-with-followups` (0 blockers, 0 drift, `--expect-fingerprint` matched).

## Completion Evidence

Local Stage 1 report (`.codex/tickets/reviews/wa-diff-ux-v2-test-{sha8}.md`), Stage 2 report (`.codex/tickets/reviews/wa-diff-ux-v2-check-{sha8}.md`), fresh visual screenshots under `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-outer-loop-*.png`, committed `verification` ticket events, and merged outer-loop tests on `main`.

## Stop Conditions

- Any Stage 1 defect requiring production code edits (halt and trigger bounded `fail-rework` loop with `test-lock` active; never edit production code inside `independent-test`).
- Stage 2 returns `fail-drift` or rework count exceeds 2 rounds (halt in `Blocked` and escalate immediately to `lim`).

## Risks and Escalation

- **Risk**: Flaky WebKit timing on async popover animations during E2E geometry checks. **Mitigation**: Use deterministic state/visibility waits in Playwright assertions rather than arbitrary sleeps and capture failure traces on retry. **Escalation**: Coordinating Agent → `lim` on fuse trip.

## Required Handoff

Present Stage 1 and Stage 2 verbatim reports + benchmark comparison + `docs/plans/wa-diff-ux-v2/rollout-checklist.md` to `lim` for `GATE-003` final human release acceptance.

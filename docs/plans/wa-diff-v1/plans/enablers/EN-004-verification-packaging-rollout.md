# Enabler Plan: Release Packaging, Outer-Loop Verification and 14-Day Dogfooding Rollout

ID: EN-004
Status: Draft
Parent phase: PHASE-004
Requirements: AC-001, AC-002, AC-003, AC-004, AC-005, AC-006, AC-007, AC-008, AC-009, AC-010, AC-011, AC-012, AC-013, AC-014, AC-015, AC-016, AC-017, AC-018, AC-019, AC-020, SEC-001, SEC-002, SEC-003, SEC-004, SEC-005, SEC-006, NFR-001, NFR-002, NFR-003, NFR-006, NFR-007, OBS-001, OBS-002, OBS-003
Depends on: GATE-003
Unlocks: GATE-004
Owner: lim (mandatory release acceptance)
Parallel group: None

## Outcome

Cleanly separate Builder release packaging & rollout preparation (`TASK-013`, committed to `main` before entering `Verifying`) from clean-context `standard`-tier dual-loop verification (`TASK-014`: test-only `independent-test` → pure read-only `implementation-check --expect-fingerprint` on final immutable `HEAD`), delivering the verified Apple Silicon `.app` bundle and rollout checklist to `lim` at `GATE-004` for final acceptance and 14-day personal dogfooding (`AC-016`).

## Current-System Evidence

- Enters only after `GATE-003` confirms all 8 capabilities (`TASK-001`–`TASK-012`) are integrated on `main` with inner-loop suites green.
- Enforces `pretool_guard.py` strict role boundaries (`independent-tester` writes ONLY test files; `implementation-checker` is pure read-only and binds `--expect-fingerprint` to the immutable final commit).

## Produced Contracts and Boundaries

- Release macOS bundle (`src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app`, installed to `/Applications/wa-diff.app` only after `lim` accepts `GATE-004`) and `docs/plans/wa-diff-v1/rollout-checklist.md` (authored in `TASK-013` before `Verifying`).
- Outer-loop black-box E2E, integration, smoke, and regression test suite (`tests/outer-loop/**`, `src-tauri/tests/outer_loop_ac_regression.rs`, authored strictly by `independent-test` in `TASK-014`).
- Structured verification events (`tickets.py verify --stage test` and `verify --stage check --tier standard --sync-phase`) and local audit reports under `.codex/tickets/reviews/`.

## Work Packages

- `TASK-013`: Build `aarch64-apple-darwin` release `.app` bundle, run final license audit & 30-repo benchmark pre-check, author `docs/plans/wa-diff-v1/rollout-checklist.md`, and merge to `main` before transitioning Ticket `wa-diff-v1` to `Verifying`.
- `TASK-014`: Execute clean-context `independent-test` (test-only write boundary covering `AC-001`–`AC-015`, `AC-017`–`AC-020` + UI visual verification) followed by pure read-only `implementation-check --expect-fingerprint`, and present `GATE-004` to `lim`.

## Sequence and Parallelization

Strictly sequential: `TASK-013` (Builder commit on `main`) → `tickets.py phase wa-diff-v1 Verifying` → `TASK-014` (`independent-test` commit of test files only → `implementation-check --expect-fingerprint` pure read-only) → `GATE-004`. On `fail-rework` (≤ 2 rounds), return to `Executing` with `test-lock` active and re-verify in a brand-new isolated context; on `fail-drift` or > 2 rounds, halt and escalate to `lim`.

## Tests, Evals, and Completion Evidence

- Black-box verification of `AC-001`–`AC-015` and `AC-017`–`AC-020` + live UI visual screenshots (`independent-test`).
- Concurrent external-writer stress regression (`outer_loop_ac_regression.rs`) verifying `git fsck --no-progress` clean and zero stray files in target repos (`BR-005`).
- Fresh passing `implementation-check --expect-fingerprint` verdict (`pass` or `pass-with-followups`) on the exact final `HEAD`.

## Downstream Unlocks

Unlocks `GATE-004` final release approval by `lim`, local installation to `/Applications/wa-diff.app`, and `AC-016` 14-day dogfooding.

## Risks and Human Checkpoints

- **Mandatory Human Checkpoint (`GATE-004`)**: `lim` reviews the verbatim verification reports, tests Finder/Dock launch (`AC-013`), authorizes installation to `/Applications/wa-diff.app`, and confirms `AC-016` 14-day replacement validation before closing `wa-diff-v1`.

## Exit Gate

- Gate: `GATE-004`
- Required evidence: Passing `verify --stage test` + passing `verify --stage check --tier standard` on immutable `HEAD` + `AC-013`/`AC-015`/`AC-020` evidence + explicit human acceptance by `lim`.
- Human approval: Required

# Task Plan: Clean-Context Dual-Loop Independent Verification (independent-test + implementation-check)

ID: TASK-007
Status: BLOCKED
Parent: IMPR-001
Requirements: AC-001, AC-002, AC-003, AC-004, AC-005, AC-006, AC-007, AC-008, AC-009, AC-010, FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, BR-001, BR-002, BR-003, BR-004, DR-001, DR-002, IR-001, IR-002, IR-003, IR-004, SEC-001, SEC-002, AI-001, NFR-001, NFR-002, NFR-003, NFR-004, OBS-001, OBS-002, DEC-001, DEC-002, DEC-003, DEC-004
Depends on: TASK-006
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim
Agent role/runtime: Stage 1 clean-context `independent-tester` (test-only write boundary) → Stage 2 pure read-only `implementation-checker`
Agent collaboration pattern: Builder-verifier
Agent execution size: Large
Expected agent cycles: 2
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-007-outer-loop-verify`
Worktree: `../wa-diff-ux-v3-wt-007`
Expected write set: `tests/outer-loop/e2e/wa-diff-ac.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v3.spec.ts`, `src-tauri/tests/outer_loop_ac_regression.rs`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: Approved `docs/plans/wa-diff-ux-v3/intent.md`, `spec.md` v0.4, `plan.md`, signed `.app` SHA-256 in `rollout-checklist.md`
Delegation level: D2
Monitoring level: M1
Supervision units: 1.5
Overnight-safe: No
Integration target/owner: `main` / `lim` (`GATE-003` mandatory human acceptance before install)
Human checkpoint: `GATE-003` — Mandatory verbatim report review & explicit approval from `lim` before installing `/Applications/wa-diff.app` and advancing ticket to `Done`

## Objective

Execute clean-context `Verifying` (`Verification tier: standard`): Stage 1 `independent-test` authors and runs black-box outer-loop Rust & Playwright WebKit E2E tests (`AC-001`–`AC-009`), fresh multi-resolution Light/Dark screenshots, production `vite preview` checks, and signed `.app` dual benchmark verification (preserving net line delta `≥ 0` on all modified test files); after Stage 1 passes and integrates to `main`, Stage 2 pure read-only `implementation-check --expect-fingerprint` independently audits code, tests, performance, and faithfulness to `intent.md`, `spec.md` v0.4, `plan.md`, and `DEC-001`–`DEC-004` before presenting `GATE-003` to `lim`.

## Execution Context

- Entered strictly AFTER `TASK-006` merges to `main` and Ticket `wa-diff-ux-v3` advances to `Phase: Verifying`.
- Stage 1 (`independent-test`) and Stage 2 (`implementation-check`) MUST run in separate clean-context subagents (never in the authoring/builder context).
- `check_implementation.py:432-441` enforces `weakened-test-net-loss` (`deleted > added` fails) for `--enforce-role independent-tester`. Therefore, when updating `tests/outer-loop/e2e/wa-diff-ac.spec.ts` (`2,002` lines), `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts` (`669` lines), and `src-tauri/tests/outer_loop_ac_regression.rs` (`2,723` lines) for the approved v3 contract (retired Inbox/`focus_inbox`/`get_all_dirty_diff`/legacy `blame_drawer` buttons), Stage 1 MUST maintain net line delta `≥ 0` on each modified file while adding the full new v3 E2E suite in `tests/outer-loop/e2e/wa-diff-ux-v3.spec.ts`.

## Implementation Boundary

- Must change (Stage 1 `independent-test` ONLY — strictly test files & local `.codex/tickets/reviews/` reports/screenshots):
  - `src-tauri/tests/outer_loop_ac_regression.rs` (net line delta `≥ 0`): Update `ux_v2_ac002_ac010_webview_commands_and_minimum_privilege_contract` (`L2659`) to assert `get_diff_file_blame` is registered and `!handlers.contains("get_all_dirty_diff")`, and add real-Git / real-SQLite `ux_v3_ac004_*`, `ux_v3_ac006_*`, and `ux_v3_ac007_*` outer-loop regression tests (`IR-001` all 5 scopes + annotated tag peeling + `commitMeta`, `IR-002`/`SEC-001` 5k/20k/2 MiB/bad-rev/non-blob/`.git`/unregistered/regular-file guards on `get_diff_file_blame` + shared `.git` on `get_file_blame`, `DR-001` v2 SQLite 5-table schema hash & data parity, `NFR-002` 5-run uncached 500-line blame `p95 ≤ 800 ms`).
  - `tests/outer-loop/e2e/wa-diff-ac.spec.ts` & `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts` (net line delta `≥ 0` on BOTH): Update only assertions directly affected by ratified `DEC-001`–`DEC-004` (removed Review Inbox/`focus_inbox`/`待处理` toggle/legacy `blame_drawer` triggers), preserving every unchanged v1/v2 behavioral & safety assertion and adding equivalent v3 continuity checks so net line delta stays `≥ 0`.
  - `tests/outer-loop/e2e/wa-diff-ux-v3.spec.ts` (new): Comprehensive black-box Playwright WebKit E2E coverage for `AC-001`–`AC-009` — 2-level Project → Worktree tree, collapse persistence, transient search expansion, mixed dirty/clean `仅看有改动` (`Cmd+1`) & `BR-001` sort, non-local manual refresh, missing Relocate/Remove, direct startup & multi-repo post-intake `BR-002` routing, empty-root & all-missing recovery screens with visible `批注 (⌘⇧N)` opening `NotesDrawer` (`全部仓库`), unavailable inline-edit draft preservation & recovery, Commit Graph resizable split (drag + keyboard clamping), normal/merge/off-page detached `commitMeta`/WIP read-only right pane, clickable parents, 1-click/`Enter`/double-click expand, Blame default ON in Commit Detail & default OFF (`0` calls) in Main Diff, `continuous` active-file-only Blame, `MM` combined `HEAD→WT` + `staged_patch` fallback, `collapseUnchanged = false`, all `FR-008` edge degradations (`staged-added`, `untracked`, `conflicted`, `needs_manual_load` + LRU overwrite, `blocked_too_large` byte-size vs line-count, error + retry), `CommitBlamePopover` Copy SHA &「查看此提交」, rapid commit/file-switch cancellation (`NFR-004`), absence of legacy `blame_drawer` buttons & `drawer-switch-blame` with `history_drawer` & `⌘P` preserved, 9-family spec-ID + `scope: uncommitted` 0-leak DOM/attribute scan, and fresh Light/Dark screenshots at `1024×680`, `1280×800`, and `1440×900` saved under `.codex/tickets/reviews/screenshots/`.
- Must not change (Stage 1): ANY production code (`src/**`, `src-tauri/src/**`, `scripts/**`) or protected files.
- Must not change (Stage 2 `implementation-check`): PURE READ-ONLY on ALL repository & test files (writes ONLY local report `.codex/tickets/reviews/wa-diff-ux-v3-check-{sha8}.md` and records `tickets.py verify --stage check --tier standard --sync-phase`).

## Planned Steps

1. Advance ticket to `Verifying` (`tickets.py phase wa-diff-ux-v3 Verifying`). Open worktree `../wa-diff-ux-v3-wt-007` on `feat/ux-v3-task-007-outer-loop-verify` from `main` (post-`TASK-006`).
2. **Stage 1 (`independent-test`, isolated clean subagent)**: Audit inner tests, update `outer_loop_ac_regression.rs`, `wa-diff-ac.spec.ts`, `wa-diff-ux-v2.spec.ts` (net line delta `≥ 0`), author `wa-diff-ux-v3.spec.ts`, run full Rust + TS + Playwright WebKit + `vite preview` + license + signed `.app` `--smoke` & 5-run dual benchmark, inspect fresh multi-res screenshots, run `check_implementation.py wa-diff-ux-v3 --enforce-role independent-tester`, save `.codex/tickets/reviews/wa-diff-ux-v3-test-{sha8}.md`, record `tickets.py verify --stage test --tier standard`, commit tests, and integrate `feat/ux-v3-task-007-outer-loop-verify` into `main` (on `fail-rework`, auto-loop back to `Executing` under `test-lock`, max 2 rounds).
3. **Stage 2 (`implementation-check`, brand-new pure read-only isolated subagent)**: Run `check_implementation.py wa-diff-ux-v3 --mode full` capturing fingerprint, execute 3-pass audit (re-running full Rust/TS/E2E/preview/license/codesign/dual-bench + visual inspection + spec/decision faithfulness audit), verify `--enforce-role implementation-checker --expect-fingerprint`, save `.codex/tickets/reviews/wa-diff-ux-v3-check-{sha8}.md`, and record `tickets.py verify --stage check --tier standard --sync-phase`.
4. **GATE-003 (Human Release Acceptance)**: Present verbatim Stage 1 & Stage 2 reports, dual benchmark comparison, and `rollout-checklist.md` to `lim`; only upon explicit acceptance back up `v2` + SQLite WAL snapshot, install `/Applications/wa-diff.app`, perform native Finder/menu smoke (`AC-010`), and advance Ticket `wa-diff-ux-v3` to `Done`.

## Tests and Evals

- Test files to add/update: `tests/outer-loop/e2e/wa-diff-ac.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v2.spec.ts`, `tests/outer-loop/e2e/wa-diff-ux-v3.spec.ts`, `src-tauri/tests/outer_loop_ac_regression.rs` (all in Expected write set)
- Test layers & real/mock boundary: Full 6-layer outer-loop verification — Integration (real Git/SQLite), Smoke (real signed `arm64` `.app` + `vite preview`), E2E (real Playwright WebKit across 6 viewport/theme pairs), Regression & Dual Benchmark (`Blame OFF` + `Blame ON` 5 runs on 30-repo APFS fixture)
- Commands:
  - `cargo test --manifest-path src-tauri/Cargo.toml` → 0 failed (all targets including `outer_loop_ac_regression`)
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` → 0 warnings
  - `bun run typecheck && bun run lint && bun test src/ && bun run test:functional && bun run build` → 0 errors, 0 failed
  - `CI=1 caffeinate -du bun run test:e2e` → 0 failed, 0 retries, 0 console/page errors
  - Built-bundle production preview check: `./node_modules/.bin/vite preview --host 127.0.0.1 --port 1420 --strictPort` + `env -u CI caffeinate -du bun run test:e2e --grep 'same-count external edits|UX v2 safety regressions|UX v3'` → 0 failed
  - `scripts/audit/check_licenses.sh` → exit 0, 0 violations
  - `codesign --verify --deep --strict --verbose=2 "$APP" && scripts/bench/run_30repo_bench.sh --runs 5 --no-build --app "$APP"` → exit 0, all `NFR-001` & `NFR-002` green (both Rust & `/usr/bin/footprint` CLI), live `wa-diff.db` unchanged
  - `cargo test --manifest-path src-tauri/Cargo.toml --test workspace_intake_and_hardening_integration prescan_30_real_repositories -- --nocapture` → exit 0, 5-run `p95 ≤ 1500 ms`
  - `python3 .agents/skills/implementation-check/scripts/check_implementation.py wa-diff-ux-v3 --mode full` → exit 0, 0 violations, 0 hard flags
- Required cases: Complete black-box verification of `AC-001`–`AC-009` + pre-install readiness for `AC-010`.
- Deferred to Verifying (independent-test): None — this task IS `Verifying` (`AC-010` post-install live macOS Finder/drag-drop & 7-day trial remain manual after `GATE-003`).
- Pass thresholds: Stage 1 `verify --stage test` PASS (`net line delta ≥ 0` on all modified test files) AND Stage 2 `verify --stage check` PASS with matching `--expect-fingerprint`, 0 blockers, 0 drift.

## Completion Evidence

Verbatim Stage 1 (`.codex/tickets/reviews/wa-diff-ux-v3-test-{sha8}.md`) and Stage 2 (`.codex/tickets/reviews/wa-diff-ux-v3-check-{sha8}.md`) reports, fresh screenshots under `.codex/tickets/reviews/screenshots/`, dual benchmark JSON report, committed `verify` ticket events, and `tickets.py task TASK-007 --status Done` event.

## Stop Conditions

On `fail-rework` (`≤ 2` rounds): return to `Executing` with `test-lock` active, fix production defects without weakening assertions, rebuild signed `.app` if Rust/frontend changed, and re-verify in brand-new clean contexts. On `> 2` rounds (fuse tripped) or ANY `fail-drift`: halt immediately in `Blocked` and escalate verbatim reports to `lim`. Never install `/Applications/wa-diff.app` before `GATE-003` human approval.

## Risks and Escalation

- Risk: Test net-line-loss trigger when retiring v2 Inbox assertions in `wa-diff-ac.spec.ts` / `wa-diff-ux-v2.spec.ts`. Mitigation: Replace retired Inbox assertions with richer v3 continuity assertions in place so `added ≥ deleted` on every modified test file, verified by `check_implementation.py --enforce-role independent-tester`. Escalate to `lim` if any spec/test conflict requires human authorization (`test-lock --unlock`).

## Required Handoff

Present verbatim Stage 1 and Stage 2 reports, dual benchmark comparison table, fresh screenshot paths, and `rollout-checklist.md` to `lim` at `GATE-003`.

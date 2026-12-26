# Task Plan: Rust Toolchain Bootstrap, Tauri v2 Scaffold, Frozen Contracts and Observability

ID: TASK-001
Status: READY FOR AGENT
Parent: EN-001
Requirements: DEC-001, SEC-004, SEC-006, OBS-001, OBS-002, OBS-003, NFR-003, NFR-006, NFR-007
Depends on: None
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local Codex/Antigravity)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-001-tauri-scaffold
Worktree: ../wa-diff-wt-001
Expected write set: `package.json`, `bun.lock`, `tsconfig.json`, `vite.config.ts`, `eslint.config.*`, `playwright.config.ts`, `index.html`, `src/index.css`, `src/styles/**`, `src/features/**/*.css`, `src/main.tsx`, `src/App.tsx`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/components/ErrorBoundary.tsx`, `src/components/ErrorBoundary.test.tsx`, `src/components/diff/DiffRendererAdapter.tsx`, `src/features/prototype/BenchHarness.tsx`, `src/features/radar/RadarSidebar.tsx`, `src/features/radar/AllDirtyAggregator.tsx`, `src/features/diff/DiffWorkbench.tsx`, `src/features/review/ReviewOverlaySlot.tsx`, `src/features/review/NotesDrawer.tsx`, `src/features/commit-drawer/CommitDrawer.tsx`, `src/features/commit-drawer/HunkStageControls.tsx`, `src/features/diagnostics/DiagnosticsDrawer.tsx`, `src/features/git-ops/GitOpsOverlays.tsx`, `src/features/graph/CommitGraphView.tsx`, `src/features/files-blame/FilesBlameSlot.tsx`, `src/features/inline-edit/InlineEditSlot.tsx`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/**`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/ipc/types.rs`, `src-tauri/src/diagnostics/mod.rs`, `src-tauri/src/diagnostics/footprint.rs`, `src-tauri/src/diagnostics/logger.rs`, `src-tauri/src/store/mod.rs`, `src-tauri/src/store/migrations.rs`, `src-tauri/src/store/review_repo.rs`, `src-tauri/src/env/mod.rs`, `src-tauri/src/os/mod.rs`, `src-tauri/src/os/editors.rs`, `src-tauri/src/os/trash.rs`, `src-tauri/src/os/volume.rs`, `src-tauri/src/git/mod.rs`, `src-tauri/src/git/executor.rs`, `src-tauri/src/git/parser.rs`, `src-tauri/src/git/worktree.rs`, `src-tauri/src/git/patch.rs`, `src-tauri/src/git/staging.rs`, `src-tauri/src/git/commit.rs`, `src-tauri/src/git/ops.rs`, `src-tauri/src/git/remote.rs`, `src-tauri/src/git/branch_worktree.rs`, `src-tauri/src/git/conflicts.rs`, `src-tauri/src/git/graph.rs`, `src-tauri/src/git/blame.rs`, `src-tauri/src/git/history.rs`, `src-tauri/src/git/files.rs`, `src-tauri/src/watcher/mod.rs`, `src-tauri/src/watcher/debounce.rs`, `src-tauri/src/workspace/mod.rs`, `src-tauri/src/workspace/registry.rs`, `src-tauri/src/diff/mod.rs`, `src-tauri/src/diff/service.rs`, `src-tauri/src/diff/classifier.rs`, `src-tauri/src/review/mod.rs`, `src-tauri/src/review/fingerprint.rs`, `src-tauri/src/review/export.rs`, `src-tauri/src/edit/mod.rs`, `src-tauri/src/edit/save_guard.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/commands/diagnostics.rs`, `src-tauri/src/commands/os.rs`, `src-tauri/src/commands/bench.rs`, `src-tauri/src/commands/workspace.rs`, `src-tauri/src/commands/diff.rs`, `src-tauri/src/commands/review.rs`, `src-tauri/src/commands/commit.rs`, `src-tauri/src/commands/git_ops.rs`, `src-tauri/src/commands/graph.rs`, `src-tauri/src/commands/blame_history.rs`, `src-tauri/src/commands/edit.rs`, `src-tauri/tests/diagnostics_unit.rs`, `.gitignore`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src-tauri/src/lib.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/git/mod.rs`, `src/App.tsx`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package.json`
Delegation level: D2
Monitoring level: M1
Supervision units: 3
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: Escalate to lim immediately if rustup installation or macOS responsibility_get_pid_responsible_for_pid symbol verification fails

## Objective

Install the local stable Rust toolchain (`aarch64-apple-darwin`), scaffold the Tauri v2 + React 19 + TypeScript + Bun/Vite desktop application with ALL downstream Cargo/npm dependencies declared up front, pre-wire compilable module/command/slot stubs across Rust (`lib.rs`, `commands/mod.rs`, `git/mod.rs`, all domain `mod.rs`) and React (`App.tsx`, `src/types/slots.ts`) so `PG-001`–`PG-004` run strictly file-disjoint, harden WebView CSP + external URL navigation blocking (`SEC-004`), and implement rotating redacted local logging, frontend Error Boundary, and the macOS `phys_footprint` responsible-PID probe (`spec.md` approval condition #2).

## Execution Context

- Approved baseline: `spec.md` v0.2 (`DEC-001`, `SEC-004`, `SEC-006`, `OBS-001`–`OBS-003`, `NFR-003`, `NFR-006`, `NFR-007`) on greenfield base `d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1`.
- Host observed: `macOS 26.5.1 arm64`, Swift `6.3.3` CLT, Node `v26.13.0`, Bun `1.3.5`, Homebrew `7.0.22`, Apple Git `2.50.1`; `rustc`/`cargo` absent (Proposed agent-assisted `rustup` install, ratified on Plan Approval).
- All paths in `Expected write set` are **Proposed** greenfield paths created by this task and become the verified baseline for downstream tasks.

## Implementation Boundary

- Must change: Install `rustup` stable (`aarch64-apple-darwin`) if absent; initialize Tauri v2 + React 19 + Vite + Bun + Playwright workspace; declare ALL downstream Rust dependencies in `src-tauri/Cargo.toml` (`tauri`, `tokio`, `serde`, `serde_json`, `rusqlite` bundled, `notify`, `trash`, `sha2`, `libc`, `arboard`, `chrono`, `thiserror`, `tracing`, dev-dep `tempfile`) and ALL frontend/test dependencies in `package.json` (`react`, `react-dom`, `zustand`, `@pierre/diffs`, `@tanstack/react-virtual`, `codemirror`, `@codemirror/state`, `@codemirror/view`, `@codemirror/language`, `dompurify`, `@types/dompurify`, `typescript`, `vite`, `@vitejs/plugin-react`, `eslint`, `@testing-library/react`, `happy-dom`, `@playwright/test`); define npm scripts `typecheck`, `lint`, `test`, `test:functional`, `test:e2e`, `build`, `tauri`; freeze typed IPC DTOs (`src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`) and React slot props (`src/types/slots.ts`); scaffold compilable stubs for every planned Rust domain module/submodule (`git/mod.rs` declaring all `git/*.rs` submodules), every `src-tauri/src/commands/*.rs` handler registered in `lib.rs`, and every React slot entry imported by `src/App.tsx`; configure strict CSP (`default-src 'self'`, `connect-src 'none'`, `worker-src 'self' blob:`, `img-src 'self' asset: blob: data:`) AND Tauri `on_navigation` callback blocking external URL navigation inside the app window (`SEC-004`); implement rotating redacted logger (`~/Library/Logs/wa-diff/`, 10 MB × 3), React `ErrorBoundary`, and macOS `phys_footprint` probe using `proc_pid_rusage` + `dlsym` `responsibility_get_pid_responsible_for_pid`; append standard build artifacts (`node_modules/`, `dist/`, `src-tauri/target/`, `playwright-report/`, `test-results/`) to `.gitignore`.
- May change: Tauri default window dimensions and dev-server port config in `src-tauri/tauri.conf.json`.
- Must not change: Approved planning/spec/intent docs or `.agents/` / `.codex/` workflow files; never store secrets or emit external network calls.

## Planned Steps

1. Verify local Rust installation; if missing, install stable Rust (`aarch64-apple-darwin`) via `rustup` non-interactively and confirm `rustc --version` and `cargo --version`.
2. Scaffold Tauri v2 + React 19 + TypeScript + Bun/Vite + Playwright workspace with all downstream dependencies in `package.json` and `src-tauri/Cargo.toml` and verify clean dependency resolution.
3. Author frozen IPC DTOs (`src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`), React slot interfaces (`src/types/slots.ts`), and compilable stubs for all Rust modules, all 12 Tauri command modules registered in `lib.rs`, and all React feature entry points imported by `src/App.tsx`.
4. Configure strict CSP + Tauri `on_navigation` external-URL block (`SEC-004`), and implement `diagnostics/logger.rs` (rotating 10 MB × 3, URL credential & secret redaction), `diagnostics/footprint.rs` (`proc_pid_rusage` + `responsibility_get_pid_responsible_for_pid`), and `src/components/ErrorBoundary.tsx`.
5. Write unit tests, verify all build/lint/test/clippy commands pass cleanly, verify available screenshot/UI preview tooling (`A-PLAN-02`), and record `task` event on commit.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/diagnostics_unit.rs`, `src/components/ErrorBoundary.test.tsx`
- Test layers & real/mock boundary: `Unit` and `Integration` (real `proc_pid_rusage` + `responsibility_get_pid_responsible_for_pid` against current process on macOS; temp directory for log rotation; React `happy-dom` testing harness for `ErrorBoundary`)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && bun run typecheck && bun run lint && bun test src/ && bun run build` → exit `0`, 0 warnings, 0 test failures
- Required cases: Rotating log size cap & URL credential redaction (`https://user:secret@host/repo.git` scrubbed); CSP config rejects remote origins while permitting `worker-src 'self' blob:` and local `img-src`; `on_navigation` policy helper rejects external `http://`/`https://` URLs (`SEC-004`); `ErrorBoundary` catches synthetic render error and offers reload; `phys_footprint` probe returns > 0 bytes for self PID and gracefully attributes same-user WebKit helpers via `responsibility_get_pid_responsible_for_pid`; all pre-registered Tauri command stubs compile cleanly
- Deferred to Verifying (independent-test): Packaged `.app` Finder launch (`AC-013`), full 30-repo `phys_footprint` measurement (`AC-015`), Error Boundary end-to-end persistence test (`AC-019`), and full license audit (`AC-020`)
- Pass thresholds: All build, clippy, typecheck, lint, Rust test, and Bun test commands exit `0`

## Completion Evidence

- Committed scaffold on `feat/task-001-tauri-scaffold` with passing output logs for `rustc --version`, `cargo test`, `cargo clippy`, `bun run typecheck`, `bun run lint`, `bun test src/`, `bun run build`, and verified `phys_footprint` probe output.

## Stop Conditions

- Pause and escalate to `lim` if `rustup` or crates/npm downloads fail due to network/proxy restrictions, if `@pierre/diffs` does not exist or has incompatible licensing (`NFR-007`), or if `responsibility_get_pid_responsible_for_pid` fails to link on `macOS 26.5.1 arm64`.

## Risks and Escalation

- Risk: Private macOS SPI linkage or Bun/Tauri config quirks on `macOS 26.5.1`. Mitigation: Validate symbol loading via `dlsym` with documented `/usr/bin/footprint` CLI fallback and isolate config early; escalate unresolved host blockers to `lim`.

## Required Handoff

Return the completed agent execution report (`.agents/skills/plan-readiness/assets/templates/agent-execution-report.md`) to the Coordinating Agent for integration into `main` before unlocking `PG-001`.

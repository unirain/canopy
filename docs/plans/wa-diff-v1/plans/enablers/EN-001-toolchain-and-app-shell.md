# Enabler Plan: Toolchain, Tauri v2 App Shell, IPC Contracts and Observability

ID: EN-001
Status: Draft
Parent phase: PHASE-001
Requirements: DEC-001, SEC-004, SEC-006, OBS-001, OBS-002, OBS-003, NFR-003, NFR-006, NFR-007
Depends on: None
Unlocks: EN-002, EN-003
Owner: lim (delegated execution: Coordinating Agent)
Parallel group: None

## Outcome

Establish the local Rust toolchain (`aarch64-apple-darwin`), Tauri v2 + React 19 + TypeScript + Bun/Vite application skeleton with ALL downstream Cargo/npm dependencies declared up front, complete pre-wired compilable stubs for every Rust domain module, Tauri command, and React UI slot (eliminating downstream manifest/registry collisions across `PG-001`–`PG-004`), hardened WebView CSP + external navigation blocking (`SEC-004`), frontend Error Boundary, rotating redacted diagnostic logs, and macOS `phys_footprint` responsible-PID measurement probe (`responsibility_get_pid_responsible_for_pid`).

## Current-System Evidence

- Observed host (`d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1`): `macOS 26.5.1 arm64`, Apple Git `2.50.1`, Apple Swift `6.3.3` CLT (`/Library/Developer/CommandLineTools`), `Node v26.13.0`, `Bun 1.3.5`, `Homebrew 7.0.22`; `rustc`/`cargo` absent (Proposed agent-assisted install in `TASK-001`, ratified upon Plan Approval).
- Repository is greenfield; zero `src/` or `src-tauri/` files exist yet.

## Produced Contracts and Boundaries

- Frozen manifests and build/lint/test/e2e commands (`package.json`, `playwright.config.ts`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`) declaring all downstream dependencies (`libc`, `serde_json`, `rusqlite`, `notify`, `trash`, `arboard`, `sha2`, `tempfile`, `@pierre/diffs`, `codemirror`, `dompurify`, `@tanstack/react-virtual`, `@testing-library/react`, `happy-dom`, `@playwright/test`).
- Frozen typed IPC DTOs (`src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`), React slot interfaces (`src/types/slots.ts`), and complete compilable stubs for all Rust domain modules (`store`, `env`, `os`, `git` + all planned submodules, `watcher`, `workspace`, `diff`, `review`, `edit`), all 12 Tauri command modules registered in `lib.rs`, and all React feature entry points imported by `src/App.tsx`.
- Hardened CSP (`default-src 'self'`, `connect-src 'none'`, `worker-src 'self' blob:`, `img-src 'self' asset: blob: data:`), Tauri `on_navigation` external URL block (`SEC-004`), and `ErrorBoundary` shell (`OBS-003`).
- `DiagnosticsService`: rotating redacted logger in `~/Library/Logs/wa-diff/` (`OBS-001`, `SEC-006`) and macOS `phys_footprint` attribution (`responsibility_get_pid_responsible_for_pid` + `proc_pid_rusage` per `spec.md` approval condition #2).

## Work Packages

- `TASK-001`: Install local Rust toolchain, scaffold Tauri v2 + React 19 + Bun/Vite workspace with all downstream dependencies and compilable module/command/slot stubs, configure CSP + `on_navigation` block, rotating redacted logging, Error Boundary, and macOS `phys_footprint` responsible-PID probe.

## Sequence and Parallelization

Sequential foundation (`TASK-001`); must land and pass smoke/build/unit checks on `main` before `PG-001` (`TASK-002`, `TASK-003`) branches from `main`.

## Tests, Evals, and Completion Evidence

- `cargo test --manifest-path src-tauri/Cargo.toml --lib`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`, `bun run typecheck`, `bun run lint`, `bun test src/`, `bun run build`.
- Unit tests verify URL credential redaction (`SEC-006`), `ErrorBoundary` crash recovery (`OBS-003`), CSP + external navigation blocking (`SEC-004`), and live `phys_footprint` probe returning non-zero self + WebKit attribution (`NFR-003`).

## Downstream Unlocks

Unlocks `EN-002` (`TASK-002` and `TASK-003` in parallel `PG-001`) and `EN-003` (`TASK-004`).

## Risks and Human Checkpoints

- Risk: `rustup` download blocked by offline/proxy or private SPI symbol changes on `macOS 26.5.1`. Escalate to `lim` immediately if toolchain installation or `responsibility_get_pid_responsible_for_pid` linkage fails.

## Exit Gate

- Gate: `GATE-001`
- Required evidence: `TASK-001` merged on `main` with all scaffold, stub registration, logging, CSP/navigation-block, Error Boundary, and `phys_footprint` probe checks green, contributing to `GATE-001`.
- Human approval: Not required (escalate only on blocker/failure)

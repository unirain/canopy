# Project Execution Plan: wa-diff — macOS Multi-Project and Worktree Code Review Workbench

Type: Project
Status: Approved
Version: 0.2
Owner: lim (Project Owner & Final Decision Authority)
Intent: [docs/plans/wa-diff-v1/intent.md](intent.md) (Approved, sha256: `21ac74cdb7037e0b13f346d56f0c574b8a7f9a9b285d61b8e2ae4adaffdc322e`)
Specification: [docs/plans/wa-diff-v1/spec.md](spec.md) (Approved, sha256: `29bec66c9cbd2842b7e83e162aea2b0f96232708a3d7b26732a9fa8065f79685`)
Specification version: 0.2
Repository: `/Users/lim/workspace/code/unirain/wa-diff` (local Git repository, default branch `main`)
Base revision: `d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1`
Verification tier: standard
Verification tier rationale: Multi-TASK greenfield desktop application spanning Rust backend, SQLite persistence, macOS OS/FSEvents/Git CLI security boundaries, and React/WKWebView UI surfaces requiring full dual-loop independent testing and pure read-only audit.
Last updated: 2026-12-26

## Planning Objective

Deliver `wa-diff` v1—a fast, local-only Apple Silicon (`arm64`, macOS 15+) Code Review and Git desktop workbench built on Tauri v2 (`DEC-001`) and system `git` CLI (`DEC-002`)—that replaces GitHub Desktop across 5–30 local repositories and concurrent linked worktrees while honoring all 59 approved specification requirements (`FR-001`–`FR-027`, `BR-001`–`BR-006`, `DR-001`–`DR-005`, `IR-001`–`IR-005`, `SEC-001`–`SEC-006`, `NFR-001`–`NFR-007`, `OBS-001`–`OBS-003`), all 7 ratified decisions (`DEC-001`–`DEC-007`), all 20 acceptance scenarios (`AC-001`–`AC-020`), and all mandatory approval conditions carried from `spec.md` v0.2.

- **Preserved behavior (Must Remain Unchanged)**: Target Git repositories remain 100% standard (`git fsck` clean, zero private metadata or temp swap files inside target repos per `BR-005`, zero bare `git push --force` per `BR-002`, zero silent data loss per `BR-001`, and safe coexistence with external AI agents, IDEs, and terminal `git`).
- **Explicit non-goals (excluded from all work items)**: No embedded AI agent runtime/terminal, no remote PR/CI APIs, no built-in `Merge`/`Rebase`/`Cherry-pick`/3-way merge editor, no LSP/IDE features, no Intel/Windows/Linux targets, and no cloud backend or telemetry.
- **Stop-loss priority**: `PHASE-001` establishes foundational enablers and gates full feature buildout on `GATE-001`—proving ≤ 2.0 s cold start, ≤ 2.0 s incremental refresh, ≤ 300 MB summed macOS `phys_footprint` (with `responsibility_get_pid_responsible_for_pid` WebKit attribution), and `@pierre/diffs` license/WKWebView compatibility on a 30-repo APFS fixture before `PHASE-002` unlocks.

## Approved Inputs and Baseline

- **Specification approval evidence**: `lim` explicitly approved `docs/plans/wa-diff-v1/spec.md` v0.2 (`sha256: 29bec66c9cbd2842b7e83e162aea2b0f96232708a3d7b26732a9fa8065f79685`, committed at `d068f4e`) on 2026-12-26, ratifying `DEC-001`–`DEC-007` and attaching 4 mandatory planning conditions:
  1. `IR-004` discovery must scan `/Applications`, `~/Applications`, `/System/Applications` (or query macOS Launch Services by bundle ID) plus `.app` CLI paths so host `iTerm 2` (`/Users/lim/Applications/iTerm.app`), `Terminal`, `Finder`, and `Antigravity IDE` are detected.
  2. `NFR-003`/`OBS-002`/`AC-015` memory accounting must attribute `com.apple.WebKit.*` helpers specifically to `wa-diff` via `responsibility_get_pid_responsible_for_pid` (because macOS WebKit XPC helpers run under `PPID = 1`).
  3. `FR-019` `Stash apply/pop` conflicts must disable destructive Abort (never running unsafe `git reset --merge`) and return to normal dirty state (preserving the stash entry on `pop`) once unmerged paths are resolved externally.
  4. Enforce all 5 Round-2 defensive checks: `non-LFS` predicate in `FR-026`, > 2 MB untracked `size + mtime_ns` fingerprint cap in `DR-002`, unborn-`HEAD` fallback (`git rm --cached --` and empty-tree diff) in `Workflow 4`/`DR-002`, CRLF preservation + non-UTF-8 read-only guard in `FR-026`, and `lstat` + parent `realpath` check for untracked symlink Trash in `SEC-002`/`BR-003`.
- **Parent architecture/decisions**: `DEC-001` (Tauri v2 Rust + `WKWebView` + React 19/TS), `DEC-002` (System `git` CLI + `GIT_OPTIONAL_LOCKS=0` read pool ≤ 8 + per-common-git-dir write mutex), `DEC-003` (`Files` tree + Trash discard + dirty Worktree intercept/strong-confirm + 30-repo `phys_footprint` ≤ 300 MB + arm64 macOS 15+), `DEC-004` (SQLite WAL + canonical `uncommitted` `diff_sha256` + `Outdated` retention + Markdown clipboard export), `DEC-005` (Radar + All-Dirty + Collapsible Commit Drawer + `@pierre/diffs` + on-demand `CodeMirror 6` + `O_NOFOLLOW` zero-temp-file in-place write), `DEC-006` (allowlisted login-shell env probe + local editor handoff + Submodule/LFS/non-local degradation), `DEC-007` (Custom Canvas/SVG virtualized Commit Graph).
- **Project instructions & live hook contracts (Observed)**:
  - `.agents/plugins/sdlc-tickets/rules/AGENTS.md` (SDLC Ticket workflow, dual-loop verification, test-lock, local `.codex/tickets/` exclusion), `.gitignore` (ignores `.codex/tickets/` and `.DS_Store`), and `.codex/hooks.json` (`SessionStart`, `PreCompact`, `PreToolUse` -> `.agents/skills/implementation-check/scripts/pretool_guard.py`).
  - **Critical hook invariant (Observed in `pretool_guard.py:218` & `check_implementation.py:191-246`)**: `pretool_guard.py` and full-ticket `check_implementation.py` compute the **ticket-wide union** of `Protected files/surfaces` across all `TASK-*.md` files. Therefore, machine-parsed `Protected files/surfaces` across all tasks MUST list ONLY ticket-wide immutable files (`docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`), while per-task peer-lane / frozen-contract restrictions are enforced in `## Implementation Boundary -> Must not change` and `independent-test`'s test-only boundary is enforced natively by `pretool_guard.py` (`role == "independent-tester"`).
- **Observed repository & host baseline (`d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1`)**:
  - Greenfield Git repository containing only `.gitignore`, `docs/plans/wa-diff-v1/ticket.md`, `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, and `docs/plans/wa-diff-v1/ticket-events/*.json` (plus pre-existing untracked `.agents/` and `.codex/hooks.json`). Zero source files, lockfiles, or tests exist yet; all planned `src/`, `src-tauri/`, `tests/`, and `scripts/` paths below are **Proposed** greenfield paths scaffolded and frozen by `TASK-001`.
  - Host verified: `macOS 26.5.1 (arm64)`, `Apple Git 2.50.1 (Apple Git-155)`, `Apple Swift 6.3.3` via `/Library/Developer/CommandLineTools` (no `Xcode.app`), `Node v26.13.0`, `npm 11.20.0`, `Bun 1.3.5`, `Homebrew 7.0.22`, `Python 3.9.6`; `rustc`/`cargo` absent (Proposed agent-assisted `rustup` install in `TASK-001`, pending final Plan approval).
- **Verified vs Proposed build/test/eval commands**:
  - Verified today on host: `python3 .agents/skills/manage-tickets/scripts/tickets.py doctor`, `git status --short`, `bun --version`, `git --version`, `/usr/bin/footprint --help`, `/usr/sbin/screencapture -h`.
  - Proposed greenfield commands created and verified by `TASK-001` before any downstream task unlocks: `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`, `bun run typecheck`, `bun run lint`, `bun test src/`, `bun run test:functional`, `bun run test:e2e`, `bun run build`, `bun run tauri build --target aarch64-apple-darwin`, `scripts/bench/run_30repo_bench.sh`, and `scripts/audit/check_licenses.sh`.
- **Baseline confidence**: `Verified` for repository baseline and `PHASE-001`; `Provisional (revalidation checkpoint after GATE-001)` for concrete `PHASE-002`–`PHASE-004` file paths until `TASK-001` scaffolds the repository and `GATE-001` confirms the Tauri v2 + `@pierre/diffs` architecture.

## System Decomposition

Extracted from `spec.md` v0.2 into 4 first-class Foundation Enablers, 4 Product Epics, 9 Independently Demonstrable Features, and 14 Atomic Tasks:

- **Foundations (Enablers)**:
  - `EN-001` (`PHASE-001`): Rust toolchain bootstrap, Tauri v2 + React 19 + Bun/Vite app shell, frozen manifests (with all downstream Rust/JS dependencies), pre-wired compilable stubs for every Rust module, Tauri command, and React slot so parallel tasks never collide on `lib.rs`/`commands/mod.rs`/`git/mod.rs`/`App.tsx`, WebView CSP + external-navigation blocking (`SEC-004`), Error Boundary, rotating redacted logs (`OBS-001`), and macOS `phys_footprint` responsible-PID probe.
  - `EN-002` (`PHASE-001`): Core backend engine—SQLite WAL `ReviewStore` (`0600` perms, pre-migration backup, `Relocate` cascade, housekeeping), allowlisted login-shell `EnvResolver`, `OsBridge` (Launch Services + `/Applications` + `~/Applications` + `/System/Applications` editor discovery, macOS Trash w/ symlink parent `realpath`, Clipboard), `GitExecutor` (`GIT_OPTIONAL_LOCKS=0` read pool ≤ 8, per-common-git-dir write mutex, `git rev-parse --git-path`, `-z` parsing, `--end-of-options`, unborn-`HEAD`, lock retry), and `FsWatcher` (local APFS `FSEvents` 250 ms debounce, ignore filter, overflow rescan, non-local manual-refresh downgrade).
  - `EN-003` (`PHASE-001`): 30-repository APFS benchmark fixture generator and minimal Tauri v2 + `@pierre/diffs` stop-loss prototype validating `NFR-001`–`NFR-003` and `A-SPEC-01`.
  - `EN-004` (`PHASE-004`): Split cleanly into Builder release packaging + license/30-repo audit + `rollout-checklist.md` (`TASK-013`, committed BEFORE entering `Verifying`) followed by clean-context dual-loop `Verifying` (`TASK-014`: test-only `independent-test` → pure read-only `implementation-check --expect-fingerprint` on final immutable `HEAD`).
- **Product Capabilities (Epics & Features)**:
  - `EP-001` (`PHASE-002`): Multi-Project & Worktree Radar + Default External Editor Settings + All-Dirty Review Diff (`FEAT-001`, `FEAT-002`).
  - `EP-002` (`PHASE-002`): Viewed Progress & Inline Review Annotations (`FEAT-003`, `FEAT-004`).
  - `EP-003` (`PHASE-002`): Daily Local Git Operations, Conflicts & Hook Safety (`FEAT-005`, `FEAT-006`).
  - `EP-004` (`PHASE-003`): Visual Commit Graph, Blame/File-Line History & Safe Inline Diff Editing (`FEAT-007`, `FEAT-008`, `FEAT-009`).

## Foundation and Enabler Register

| ID | Enabler | Dependencies | Unlocks | Owner | Exit gate |
|---|---|---|---|---|---|
| `EN-001` | [Toolchain, Tauri v2 App Shell, IPC Contracts & Observability](plans/enablers/EN-001-toolchain-and-app-shell.md) | None | `EN-002`, `EN-003` | `lim` (delegated execution: Coordinating Agent) | `GATE-001` |
| `EN-002` | [Core Local Data Store, Env/OS Bridge, Git Executor & FSEvents Watcher](plans/enablers/EN-002-core-git-watcher-store.md) | `EN-001` | `EN-003`, `EP-001`, `EP-002`, `EP-003`, `EP-004` | `lim` (delegated execution: Coordinating Agent) | `GATE-001` |
| `EN-003` | [30-Repo Benchmark Fixture & Architectural Stop-Loss Prototype](plans/enablers/EN-003-benchmark-stop-loss-prototype.md) | `EN-001`, `EN-002` | `PHASE-002` (`EP-001`, `EP-002`, `EP-003`) | `lim` (mandatory stop-loss escalation) | `GATE-001` |
| `EN-004` | [Release Packaging, Outer-Loop Verification & 14-Day Dogfooding Rollout](plans/enablers/EN-004-verification-packaging-rollout.md) | `GATE-003` | Final v1 release & `AC-016` dogfooding | `lim` (mandatory release acceptance) | `GATE-004` |

## Epic and Feature Map

| Epic/functionality | Features | Dependencies | Shared contracts | Owner |
|---|---|---|---|---|
| [EP-001](plans/epics/EP-001-radar-and-diff-workbench.md) — Multi-Project Radar & Multi-Scope Diff Workbench | `FEAT-001` (Workspace Registry, Default Editor Settings, Radar Sidebar & All-Dirty Overview), `FEAT-002` (Multi-Scope `@pierre/diffs` Viewer & Safe Fallback Cards) | `GATE-001` (`EN-001`, `EN-002`, `EN-003`) | Frozen IPC DTOs (`src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`), frozen React slots (`src/types/slots.ts`), `scope_key = uncommitted` | `lim` (delegated execution: Coordinating Agent) |
| [EP-002](plans/epics/EP-002-review-state-and-ai-export.md) — Viewed Progress & Inline AI Annotations | `FEAT-003` (Viewed Fingerprinting & Auto-Stale), `FEAT-004` (Inline/Multi-Line Annotations, Outdated Retention & AI Markdown Export) | `EP-001` (`TASK-005`, `TASK-006`) | SQLite `viewed_states` / `annotations` tables (`DR-002`, `DR-003`), `src/types/slots.ts` (`ReviewOverlaySlot`) | `lim` (delegated execution: Coordinating Agent) |
| [EP-003](plans/epics/EP-003-local-git-ops-and-safety.md) — Daily Local Git Operations, Conflicts & Hook Safety | `FEAT-005` (Collapsible Staging/Commit/Amend Drawer, Hook Guard & Diagnostics Drawer w/ `OBS-003` Hints), `FEAT-006` (Safe Discard/Trash, Revert, Stash, Remote/`--force-with-lease`/`pre-push` Hook Guard, Branch/Worktree CRUD, Conflicts & External Handoff) | `EP-001` (`TASK-005`, `TASK-006`) | `GitExecutor` write mutex & structured error codes (`INDEX_LOCKED`, `HOOK_REJECTED`, `MERGE_CONFLICT`, `AUTH_REQUIRED`, `DIRTY_WORKTREE_BLOCKED`), HIL confirmation contract | `lim` (delegated execution: Coordinating Agent) |
| [EP-004](plans/epics/EP-004-graph-blame-and-inline-edit.md) — Commit Graph, Blame/History & Safe Inline Editing | `FEAT-007` (Canvas/SVG Virtualized Commit Graph), `FEAT-008` (`Files` Tree, Git Blame & File/Line History), `FEAT-009` (On-Demand `CodeMirror 6` Inline Diff Edit & `O_NOFOLLOW` Save Guard) | `GATE-002` (`EP-001`, `EP-002`, `EP-003`) | `GitExecutor` read/write queues, `src/types/slots.ts` (`FilesBlameSlot`, `InlineEditSlot`), `O_NOFOLLOW` baseline fingerprint DTO | `lim` (delegated execution: Coordinating Agent) |

## Dependency Graph and Critical Path

- **Critical path**: `TASK-001` (`EN-001` toolchain, full module/command/slot stubs & frozen dependencies) → `TASK-003` (`EN-002` `GitExecutor` + `FsWatcher`) → `TASK-004` (`EN-003` 30-repo benchmark stop-loss prototype) → `GATE-001` → `TASK-006` (`FEAT-002` Multi-scope `@pierre/diffs` viewer) → `TASK-008` (`FEAT-005` Staging/Commit/Hooks/Diagnostics) → `TASK-009` (`FEAT-006` Destructive/Remote/Worktree/Conflicts) → `GATE-002` → `TASK-011` (`FEAT-008` Files/Blame/History) → `TASK-012` (`FEAT-009` Inline Diff Editing & `O_NOFOLLOW` save guard) → `GATE-003` → `TASK-013` (`EN-004` Builder `.app` packaging, license audit & `rollout-checklist.md`) → `TASK-014` (`EN-004` `Verifying`: `independent-test` → `implementation-check`) → `GATE-004`.
- **Why sequential segments cannot move earlier**:
  - Nothing Rust/Tauri can compile or verify before `TASK-001` installs `rustup`, declares all downstream dependencies, and freezes the module/command/slot contract shell.
  - `PHASE-002` cannot start before `GATE-001` empirically proves ≤ 2.0 s startup/refresh, ≤ 300 MB summed `phys_footprint`, and `@pierre/diffs` WKWebView viability (mandatory stop-loss from `spec.md` `NFR-003`).
  - `TASK-009` builds directly on `TASK-008`'s Commit/Diagnostics/HIL confirmation layer and mutates high-risk Git write paths.
  - `TASK-012` builds on the stable `DiffWorkbench` + `Files` surfaces (`GATE-002`, `TASK-011`) and exercises high-risk `O_NOFOLLOW` disk-conflict writes.
  - `TASK-013` (Builder packaging + `rollout-checklist.md`) must commit to `main` BEFORE entering `Verifying` (`TASK-014`) so `independent-test` writes strictly test files and `implementation-check --expect-fingerprint` validates the final immutable `HEAD`.
- **Cycles**: None (strictly acyclic DAG verified by `evaluate_plan.py`).
- **Hidden/unverified dependencies**: None. Host `rustup` / crates / npm network availability during `TASK-001` and UI screenshot harness availability (`A-PLAN-02`) are explicitly tracked under `Risks, Assumptions, and Blockers`.

```mermaid
flowchart LR
  T1("TASK-001 (EN-001)") --> T2("TASK-002 (EN-002 Store/Env/OS)")
  T1 --> T3("TASK-003 (EN-002 Git/Watcher)")
  T2 --> T4("TASK-004 (EN-003 30-Repo Bench)")
  T3 --> T4
  T4 --> G1{"GATE-001 Stop-Loss"}
  G1 --> T5("TASK-005 (FEAT-001 Radar/All-Dirty)")
  G1 --> T6("TASK-006 (FEAT-002 Diff Viewer)")
  T5 --> T7("TASK-007 (EP-002 Viewed/Notes)")
  T6 --> T7
  T5 --> T8("TASK-008 (FEAT-005 Stage/Commit)")
  T6 --> T8
  T8 --> T9("TASK-009 (FEAT-006 Git Ops/Conflicts)")
  T7 --> G2{"GATE-002 Core Workbench"}
  T9 --> G2
  G2 --> T10("TASK-010 (FEAT-007 Commit Graph)")
  G2 --> T11("TASK-011 (FEAT-008 Files/Blame/Hist)")
  T11 --> T12("TASK-012 (FEAT-009 Inline Edit)")
  T10 --> G3{"GATE-003 Feature Complete"}
  T12 --> G3
  G3 --> T13("TASK-013 (EN-004 Package/Rollout)")
  T13 --> T14("TASK-014 (EN-004 Verifying)")
  T14 --> G4{"GATE-004 Release"}
```

## Phase Plan and Gates

### PHASE-001 — Foundation Enablers & 30-Repo Benchmark Stop-Loss Prototype

- **Objective**: Provision Rust toolchain, scaffold Tauri v2 + React 19 app shell with complete pre-wired module/command/slot stubs, all downstream Cargo/npm dependencies, CSP + external-navigation blocking (`SEC-004`), and observability; build the core Rust backend services (`ReviewStore`, `EnvResolver`, `OsBridge`, `GitExecutor`, `FsWatcher`); and empirically prove `NFR-001`–`NFR-003` + `A-SPEC-01` on a 30-repository APFS fixture.
- **Planning confidence**: High (directly grounded in verified host baseline `d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1`).
- **Entry criteria**: Explicit human approval of `plan.md` v0.2 (`APPROVED — READY TO IMPLEMENT`) and Ticket `wa-diff-v1` in `Executing` phase.
- **Enablers/epics/features**: `EN-001`, `EN-002`, `EN-003`.
- **Sequential work**: `TASK-001` → (`PG-001`) → `TASK-004` → `GATE-001`.
- **Parallel groups**: `PG-001` (`TASK-002` + `TASK-003`).
- **Integration point**: Coordinating Agent integrates `TASK-001`, then `TASK-002` followed by `TASK-003`, then `TASK-004` into `main` with full `cargo test` + `bun test src/` + `bun run typecheck`.
- **Verification**: Unit & integration tests for SQLite/Env/OS/Git/FSEvents, CSP & navigation-block checks, license audit, and automated 5-run 30-repo cold-start, incremental-refresh, and summed `phys_footprint` benchmark (`scripts/bench/run_30repo_bench.sh`).
- **Exit gate**: `GATE-001` — All `TASK-001`–`TASK-004` tests green AND 30-repo prototype meets cold start ≤ 2.0 s (p95), incremental refresh ≤ 2.0 s (p95), summed macOS `phys_footprint` (`wa-diff` + responsible `com.apple.WebKit.*`) ≤ 300 MB, and `@pierre/diffs` license + WKWebView render check passes.
- **Human checkpoint**: Conditional escalation required — if `GATE-001` passes all thresholds cleanly, Coordinating Agent logs benchmark evidence and revalidates `PHASE-002` task paths before continuing under the ratified AI-delegated supervision exception; if ANY threshold or `@pierre/diffs` check fails, execution HALTS immediately and escalates to `lim` for architecture re-selection or fallback to `CodeMirror 6` (`@codemirror/merge`).

### GATE-001 — 30-Repo Benchmark Stop-Loss & Path Revalidation Gate

- **Parent phase**: `PHASE-001`
- **Depends on**: `TASK-004`
- **Pass criteria**:
  1. `TASK-001`, `TASK-002`, `TASK-003`, and `TASK-004` merged cleanly on `main` with zero lint/type/test failures.
  2. Benchmark report saved under `.codex/tickets/reviews/wa-diff-v1-bench-gate001.md` proves p95 cold start ≤ 2.0 s (`NFR-001`), p95 external incremental refresh ≤ 2.0 s (`NFR-002`), and summed `phys_footprint` (via `responsibility_get_pid_responsible_for_pid`) ≤ 300 MB (`NFR-003`).
  3. `@pierre/diffs` open-source license verified (`NFR-007`) and React 19 / Shiki Web Worker rendering verified inside Tauri `WKWebView` (`A-SPEC-01`).
  4. Coordinator verifies actual scaffolded `src/` and `src-tauri/` paths match `PHASE-002` task write sets before promoting `TASK-005` and `TASK-006` to `READY FOR AGENT`.

### PHASE-002 — Core Review & Git Workbench (Main Path Replacing GitHub Desktop)

- **Objective**: Deliver the complete primary workflow replacing GitHub Desktop—Multi-Repo/Worktree Radar, Default External Editor settings (`FR-021`), All-Dirty Overview, multi-scope `@pierre/diffs` review with safe fallback cards, Viewed progress tracking, inline review annotations + AI Markdown export, collapsible Staging/Commit/Amend drawer, Diagnostics Drawer with `OBS-003` lock/env hints, Hook/Conflict protection (including `pre-push` hook preservation & non-destructive Stash conflict handling), safe destructive/remote/worktree operations, and external editor handoff.
- **Planning confidence**: Medium (file paths verified against `TASK-001` scaffold at `GATE-001` revalidation checkpoint).
- **Entry criteria**: `GATE-001` passed and recorded via `tickets.py task` / `handoff`.
- **Enablers/epics/features**: `EP-001` (`FEAT-001`, `FEAT-002`), `EP-002` (`FEAT-003`, `FEAT-004`), `EP-003` (`FEAT-005`, `FEAT-006`).
- **Sequential work**: `PG-002` (`TASK-005` + `TASK-006`) → `PG-003` (`TASK-007` + `TASK-008`) → `TASK-009` → `GATE-002`.
- **Parallel groups**: `PG-002`, `PG-003`.
- **Integration point**: Coordinating Agent integrates `PG-002` (`TASK-005` then `TASK-006`), then `PG-003` (`TASK-007` then `TASK-008`), then `TASK-009` on `main`, verifying combined `cargo test` + `bun test src/` + UI visual screenshots after each integration step.
- **Verification**: Builder unit/functional/integration tests + 2–3 round UI visual screenshot checks saved in `.codex/tickets/reviews/screenshots/`.
- **Exit gate**: `GATE-002` — All `TASK-005`–`TASK-009` tests passing, zero console/IPC errors, UI visual loops clean, and core multi-repo review + annotation export + Git commit/push/worktree/conflict flows working end-to-end on `main`.
- **Human checkpoint**: Proposed Governance Exception (delegated to Coordinating Agent verification gate unless `lim` requests a manual human stop at `GATE-002` during Plan approval); escalates immediately to `lim` on spec drift, repeated test failure, safety defect, or `phys_footprint` > 300 MB.

### GATE-002 — Core Workbench Dogfoodable Milestone Gate

- **Parent phase**: `PHASE-002`
- **Depends on**: `TASK-007`, `TASK-009`
- **Pass criteria**:
  1. `EP-001`, `EP-002`, and `EP-003` (`TASK-005`–`TASK-009`) merged on `main` with full test suite green.
  2. Combined `phys_footprint` spot-check on the 30-repo fixture remains ≤ 300 MB after full Radar + Diff + Notes + Commit Drawer UI load.
  3. Coordinator revalidates `PHASE-003` task write sets against current `main` before promoting `TASK-010` and `TASK-011` to `READY FOR AGENT`.

### PHASE-003 — Deep Context & Safe Inline Editing

- **Objective**: Deliver the three remaining v1 depth capabilities—visual virtualized Canvas/SVG Commit Graph (`DEC-007`), lightweight `Files` tree + Git Blame + file/line history, and on-demand `CodeMirror 6` inline diff editing with `O_NOFOLLOW` zero-temp-file save protection.
- **Planning confidence**: Medium (revalidated at `GATE-002`).
- **Entry criteria**: `GATE-002` passed.
- **Enablers/epics/features**: `EP-004` (`FEAT-007`, `FEAT-008`, `FEAT-009`).
- **Sequential work**: `PG-004` (`TASK-010` + `TASK-011`) → `TASK-012` → `GATE-003`.
- **Parallel groups**: `PG-004`.
- **Integration point**: Coordinating Agent integrates `TASK-010` then `TASK-011`, then `TASK-012` on `main`.
- **Verification**: Builder unit/functional/integration tests (including `O_NOFOLLOW` external-edit conflict, symlink read-only, CRLF/non-UTF-8/non-LFS guards, and `git fsck` cleanliness checks) + 2–3 round UI screenshot checks for Commit Graph, Blame/History, and Split/Unified inline editor.
- **Exit gate**: `GATE-003` — All 8 v1 capabilities integrated on `main` with all inner-loop test suites green and 30-repo benchmark still within `NFR-001`–`NFR-003`.
- **Human checkpoint**: Proposed Governance Exception (delegated to Coordinating Agent verification gate unless `lim` requests a manual human stop at `GATE-003`); escalates immediately to `lim` on safety defect, unresolved drift, or benchmark breach.

### GATE-003 — Feature-Complete Integration Gate

- **Parent phase**: `PHASE-003`
- **Depends on**: `TASK-010`, `TASK-012`
- **Pass criteria**:
  1. `TASK-001`–`TASK-012` all `Done` and merged cleanly to `main`.
  2. Full inner-loop Cargo + Bun unit/functional/integration tests, `clippy`, `typecheck`, `lint`, and `build` pass with zero warnings/errors.
  3. 30-repo fixture benchmark re-confirmed ≤ 2.0 s cold start, ≤ 2.0 s refresh, and ≤ 300 MB summed `phys_footprint`.
  4. Ready to execute `TASK-013` (release packaging & rollout checklist) before entering Ticket `Verifying` phase (`TASK-014`).

### PHASE-004 — Release Packaging, Outer-Loop Verification & 14-Day Rollout

- **Objective**: First complete Builder release packaging (`/Applications/wa-diff.app` bundle build), final dependency license audit, and `rollout-checklist.md` (`TASK-013`, committed while still in `Executing`); then advance Ticket `wa-diff-v1` to `Verifying` and execute clean-context dual-loop verification (`TASK-014`: test-only `independent-test` → pure read-only `implementation-check --expect-fingerprint` on the final immutable `HEAD`); finally hand off the verified `.app` bundle and reports to `lim` at `GATE-004` for release acceptance and 14-day personal dogfooding (`AC-016`).
- **Planning confidence**: High (standard SDLC `Verifying` pipeline).
- **Entry criteria**: `GATE-003` passed.
- **Enablers/epics/features**: `EN-004`.
- **Sequential work**: `TASK-013` (Builder packaging + license/30-repo pre-check + `rollout-checklist.md` committed on `main`) → `tickets.py phase wa-diff-v1 Verifying` → `TASK-014` (`independent-test` test-only commit → `implementation-check --expect-fingerprint` pure read-only) → `GATE-004`.
- **Parallel groups**: None (`Verifying` runs strictly in clean isolated contexts).
- **Integration point**: Coordinating Agent lands `TASK-013` on `main`, transitions Ticket to `Verifying`, commits `independent-test`'s passing outer-loop test files, records `verify --stage test` and `verify --stage check --tier standard --sync-phase`, and delivers the final release package to `lim`.
- **Verification**: Full outer-loop black-box `AC-001`–`AC-015`, `AC-017`–`AC-020` + live visual UI verification + concurrent external-writer `git fsck` regression + pure read-only `implementation-check` audit; `AC-016` verified via `lim`'s 14-day dogfooding.
- **Exit gate**: `GATE-004` — Fresh passing `verify --stage check --tier standard` (`pass` or `pass-with-followups`) on the exact final `HEAD` fingerprint, packaged `arm64` `.app` bundle ready, and explicit human acceptance by `lim`.
- **Human checkpoint**: Required — `lim` reviews the verbatim verification reports, tests Finder/Dock launch (`AC-013`), authorizes installation to `/Applications/wa-diff.app`, and tracks 14-day dogfooding (`AC-016`) before closing `wa-diff-v1`.

### GATE-004 — Final Verification & Human Release Acceptance Gate

- **Parent phase**: `PHASE-004`
- **Depends on**: `TASK-014`
- **Pass criteria**:
  1. `independent-test` passes black-box functional, integration, smoke, E2E, regression, and visual UI checks covering `AC-001`–`AC-015` and `AC-017`–`AC-020` (`verify --stage test --tier standard`).
  2. Pure read-only `implementation-check --expect-fingerprint` passes on the exact final immutable `HEAD` with zero unresolved blockers, zero protected-surface hits, and zero spec drift (`verify --stage check --tier standard --sync-phase`).
  3. `arm64` `.app` bundle passes license/zero-paid-dependency audit (`AC-020`), boots cleanly from Finder/Dock (`AC-013`), and `lim` grants explicit release acceptance (proceeding into `AC-016` 14-day replacement validation).

## Parallel Workstreams

| PG | Work items | Class | Shared surfaces | Coordination/contract owner | Integration order |
|---|---|---|---|---|---|
| `PG-001` | `TASK-002`, `TASK-003` | Parallel-partitioned | Read-only consumption of `TASK-001`-frozen `src-tauri/src/ipc/types.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/git/mod.rs`, and `src-tauri/Cargo.toml`; zero overlapping write paths | Coordinating Agent (delegated by `lim`) | `TASK-002` then `TASK-003` onto `main`, then combined `cargo test` |
| `PG-002` | `TASK-005`, `TASK-006` | Parallel-coordinated | Read-only consumption of `TASK-001`-frozen `src/types/ipc.ts`, `src/types/slots.ts`, and `src/App.tsx`; disjoint `src-tauri/src/workspace/*` + `src/features/radar/*` vs `src-tauri/src/diff/*` + `src/features/diff/*` | Coordinating Agent (delegated by `lim`) | `TASK-005` then `TASK-006` onto `main`, followed by combined `cargo test` + `bun test src/` |
| `PG-003` | `TASK-007`, `TASK-008` | Parallel-partitioned | Read-only consumption of frozen `src/types/slots.ts`; disjoint `src-tauri/src/review/*` + `src-tauri/src/commands/review.rs` + `src/features/review/*` (`TASK-007`) vs `src-tauri/src/git/{patch,staging,commit}.rs` + `src-tauri/src/commands/commit.rs` + `src/features/commit-drawer/*` + `src/features/diagnostics/*` (`TASK-008`) | Coordinating Agent (delegated by `lim`) | `TASK-007` then `TASK-008` onto `main`, followed by combined tests & screenshot check |
| `PG-004` | `TASK-010`, `TASK-011` | Parallel-partitioned | Read-only consumption of frozen `src-tauri/src/git/mod.rs` and `src/types/slots.ts`; disjoint `src-tauri/src/git/graph.rs` + `src-tauri/src/commands/graph.rs` + `src/features/graph/*` (`TASK-010`) vs `src-tauri/src/git/{blame,history,files}.rs` + `src-tauri/src/commands/blame_history.rs` + `src/features/files-blame/*` (`TASK-011`) | Coordinating Agent (delegated by `lim`) | `TASK-010` then `TASK-011` onto `main`, followed by combined tests & screenshot check |

## Engineer and Agent Capacity

- **Proposed Governance Exception (workshop selection 2026-12-26; ratified on disk upon Human Approval of `plan.md` v0.2)**: `lim` is the sole human owner/engineer and proposed delegating routine Builder execution, worktree integration to local `main`, and intermediate milestone verification (`TASK-001`–`TASK-013`, `PG-001`–`PG-004`) to the **Coordinating Agent** (an AI supervisor, explicitly NOT counted as a human engineer), while `lim` retains human ownership of: (1) Plan Approval, (2) `GATE-001` stop-loss breach escalation, (3) `fail-drift` / > 2 `fail-rework` verification fuse escalation, (4) unexpected security/permission/license blockers, and (5) `GATE-004` Final Release Acceptance & 14-day dogfooding (`AC-016`).

| Role / Actor | Domain/authority | Safe supervision units | Assigned units | Agent lanes | Review capacity | Reserve |
|---|---|---:|---:|---:|---:|---:|
| `lim` (Sole Human Engineer & Owner) | Final authority on Plan approval, `GATE-001` stop-loss escalation, `fail-drift` / rework-fuse escalations, and `GATE-004` final acceptance & 14-day dogfooding (`AC-016`) | 2 (human exception & release gates) | 0 routine (on-call at human gates) | 0 direct | Exception & release gates | 2 |
| Coordinating Agent (AI Delegate — Proposed Governance Exception) | Local worktree Builder dispatch, frozen-contract stewardship, sequential branch merges onto `main`, inner-loop & visual check verification, and `Verifying` orchestration | 6 (AI orchestration budget) | 4 max per active PG | 2 concurrent Builder worktrees max | 2 branches/cycle + combined test run | 2 (reserved for merge/rework/verification) |

- **Effective concurrency**: **2 active local Builder worktree lanes** (`min(AI orchestration budget = 2 lanes @ 4/6 units, dependency-ready work = 2 in PG-001..PG-004, non-conflicting ownership = 2 disjoint module trees, local Apple Silicon Cargo+Vite build contention = 2, integration capacity = 2)`).
- **Limiting factor**: Local Apple Silicon Cargo/Vite compilation + macOS desktop UI verification contention and Coordinating Agent integration/revalidation cadence; keeping WIP ≤ 2 prevents stale worktrees and integration debt.
- **Delivery range and assumptions**: Calendar dates are intentionally omitted per `project.md`; throughput depends on `TASK-001` Rust toolchain download speed and `GATE-001` benchmark results (no speculative calendar dates committed).

## Execution Orchestration

| Phase | Parent | Task | Depends on | PG | Engineer | Agents/pattern/runtime | Environment | Worktree/branch | D/M | Units | Overnight | Gate |
|---|---|---|---|---|---|---|---|---|---|---:|---|---|
| `PHASE-001` | `EN-001` | [TASK-001](plans/tasks/TASK-001-rust-toolchain-and-tauri-scaffold.md) | None | None | `lim` (AI delegate: Coord) | Builder-verifier (Local Codex/Antigravity) | Local | `../wa-diff-wt-001` / `feat/task-001-tauri-scaffold` | `D2`/`M1` | 3 | No | `GATE-001` |
| `PHASE-001` | `EN-002` | [TASK-002](plans/tasks/TASK-002-sqlite-store-and-env-os-bridge.md) | `TASK-001` | `PG-001` | `lim` (AI delegate: Coord) | Contract-first Builder (Local subagent) | Local | `../wa-diff-wt-002` / `feat/task-002-store-env-os` | `D3`/`M1` | 2 | Yes | `GATE-001` |
| `PHASE-001` | `EN-002` | [TASK-003](plans/tasks/TASK-003-git-executor-and-fswatcher-core.md) | `TASK-001` | `PG-001` | `lim` (AI delegate: Coord) | Contract-first Builder (Local subagent) | Local | `../wa-diff-wt-003` / `feat/task-003-git-fswatcher` | `D3`/`M1` | 2 | Yes | `GATE-001` |
| `PHASE-001` | `EN-003` | [TASK-004](plans/tasks/TASK-004-30repo-fixture-and-stoploss-benchmark.md) | `TASK-002`, `TASK-003` | None | `lim` (AI delegate: Coord) | Researcher-builder-verifier (Local subagent) | Local | `../wa-diff-wt-004` / `feat/task-004-bench-prototype` | `D2`/`M1` | 3 | No | `GATE-001` |
| `PHASE-002` | `FEAT-001` | [TASK-005](plans/tasks/TASK-005-workspace-registry-radar-and-all-dirty.md) | `GATE-001` | `PG-002` | `lim` (AI delegate: Coord) | Contract-first Builder (Local subagent) | Local | `../wa-diff-wt-005` / `feat/task-005-radar-all-dirty` | `D3`/`M1` | 2 | Yes | `GATE-002` |
| `PHASE-002` | `FEAT-002` | [TASK-006](plans/tasks/TASK-006-multi-scope-diff-viewer-and-fallbacks.md) | `GATE-001` | `PG-002` | `lim` (AI delegate: Coord) | Contract-first Builder (Local subagent) | Local | `../wa-diff-wt-006` / `feat/task-006-diff-viewer` | `D3`/`M1` | 2 | Yes | `GATE-002` |
| `PHASE-002` | `EP-002` | [TASK-007](plans/tasks/TASK-007-viewed-fingerprinting-and-annotations.md) | `TASK-005`, `TASK-006` | `PG-003` | `lim` (AI delegate: Coord) | Independent builder (Local subagent) | Local | `../wa-diff-wt-007` / `feat/task-007-viewed-notes` | `D3`/`M1` | 2 | Yes | `GATE-002` |
| `PHASE-002` | `FEAT-005` | [TASK-008](plans/tasks/TASK-008-staging-commit-amend-and-hook-guard.md) | `TASK-005`, `TASK-006` | `PG-003` | `lim` (AI delegate: Coord) | Builder-verifier (Local subagent) | Local | `../wa-diff-wt-008` / `feat/task-008-staging-commit` | `D3`/`M1` | 2 | No | `GATE-002` |
| `PHASE-002` | `FEAT-006` | [TASK-009](plans/tasks/TASK-009-destructive-remote-worktree-and-conflicts.md) | `TASK-008` | None | `lim` (AI delegate: Coord) | Sequential high-risk (Local subagent) | Local | `../wa-diff-wt-009` / `feat/task-009-git-ops-safety` | `D2`/`M2` | 4 | No | `GATE-002` |
| `PHASE-003` | `FEAT-007` | [TASK-010](plans/tasks/TASK-010-commit-graph-dag-and-canvas-renderer.md) | `GATE-002` | `PG-004` | `lim` (AI delegate: Coord) | Independent builder (Local subagent) | Local | `../wa-diff-wt-010` / `feat/task-010-commit-graph` | `D3`/`M1` | 2 | Yes | `GATE-003` |
| `PHASE-003` | `FEAT-008` | [TASK-011](plans/tasks/TASK-011-files-tree-blame-and-line-history.md) | `GATE-002` | `PG-004` | `lim` (AI delegate: Coord) | Independent builder (Local subagent) | Local | `../wa-diff-wt-011` / `feat/task-011-files-blame-hist` | `D3`/`M1` | 2 | Yes | `GATE-003` |
| `PHASE-003` | `FEAT-009` | [TASK-012](plans/tasks/TASK-012-codemirror-inline-edit-and-save-guard.md) | `TASK-011` | None | `lim` (AI delegate: Coord) | Sequential high-risk (Local subagent) | Local | `../wa-diff-wt-012` / `feat/task-012-inline-edit` | `D2`/`M2` | 4 | No | `GATE-003` |
| `PHASE-004` | `EN-004` | [TASK-013](plans/tasks/TASK-013-release-packaging-and-rollout-prep.md) | `GATE-003` | None | `lim` (AI delegate: Coord) | Builder-verifier (Local subagent) | Local | `../wa-diff-wt-013` / `feat/task-013-package-rollout` | `D2`/`M1` | 2 | No | `GATE-004` |
| `PHASE-004` | `EN-004` | [TASK-014](plans/tasks/TASK-014-outer-loop-independent-verification.md) | `TASK-013` | None | `lim` (GATE-004 acceptance) | `independent-test` → `implementation-check` | Local | `../wa-diff-wt-014` / `feat/task-014-outer-loop-verify` | `D2`/`M1` | 3 | No | `GATE-004` |

## Integration and Assembly

- **Zero-collision contract-first baseline (`TASK-001`)**: `TASK-001` scaffolds and wires compilable stubs for ALL 12 Rust command modules (`src-tauri/src/commands/*`), ALL Rust domain modules and submodules (including `src-tauri/src/git/mod.rs` declaring every `git/*.rs` submodule), ALL frozen manifests (`src-tauri/Cargo.toml`, `package.json`, `playwright.config.ts`, `src-tauri/tauri.conf.json`), typed IPC DTOs (`src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`), and typed React layout/overlay slots (`src/types/slots.ts`, `src/App.tsx`). Downstream tasks in `PG-001`–`PG-004` ONLY implement their own dedicated module/slot files without touching shared registration files.
- **Hook-compatible protection boundaries**: Per observed `pretool_guard.py:218`, machine-parsed `Protected files/surfaces` across all 14 tasks lists strictly ticket-wide immutable files (`docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`); per-task peer-lane boundaries live in `## Implementation Boundary -> Must not change` and are audited on branch merge and by `implementation-check` per-task diff inspection.
- **Worktree lifecycle (`manage-tickets`)**: Every writing Builder operates in its own isolated Git worktree (`../wa-diff-wt-NNN`, dedicated branch `feat/task-NNN-*`), registers via `tickets.py branch wa-diff-v1`, commits `task` events alongside code via `commit-code-changes`, and never shares a worktree with another writer.
- **Integration owner, order & cadence**: Coordinating Agent merges completed short-lived task branches into local `main` strictly in the order listed under `Parallel Workstreams`, runs combined `cargo test` + `cargo clippy` + `bun run typecheck` + `bun test src/` + `bun run build` on `main`, records `tickets.py integrate wa-diff-v1 --branch ... --into main`, and cleans up worktrees only after `tickets.py doctor --before-cleanup` on the target worktree path passes.
- **Rebase & revalidation trigger**: Any parallel task still in flight if `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, or manifests change on `main` must rebase onto updated `main` and re-run its full local verification commands before merge.
- **Unattended / overnight rules**: Only tasks marked `Overnight: Yes` (`D3`/`M1`, isolated worktree, reversible, deterministic local tests, zero push, zero host-app installs) may run asynchronously; they must stop at a verified local commit + execution report handoff and never self-merge into `main`.

## Quality and Evidence

### Test Strategy and Boundary Matrix

| Layer | Scope & target cases | Real vs. mock boundary | Owner (Builder TASK / Independent Test) | Command & pass signal |
|---|---|---|---|---|
| Unit | Pure logic: `-z` Git output & hunk/reverse-patch builders, canonical `scope_key`, `diff_sha256` & >2 MB untracked cap, `snippet_hash` invalidation, Markdown export (incl. detached `HEAD`), path-traversal/flag-injection guards, dirty-worktree classifier, Commit Graph DAG lane layout, CRLF/UTF-8/non-LFS guards, CSP & URL redaction | External IO, OS calls, and Git subprocesses isolated via traits/fakes; pure deterministic fixtures | Builder (`TASK-001`–`TASK-012`, required with code) | `cargo test --manifest-path src-tauri/Cargo.toml --lib && bun test src/` → exit `0`, 0 failures |
| Functional | All `FR-001`–`FR-027`, `BR-001`–`BR-006`, `SEC-001`–`SEC-006`, HIL confirmation modals, All-Dirty/Uncommitted shared `Viewed` state, `Outdated` annotations, Split/Unified CodeMirror edit + unsaved-draft guard, Stash conflict non-destructive behavior, Error Boundary recovery & `OBS-003` lock/auth hints | Real domain services + real React feature components with typed IPC test harness; never mock away core business rules under test | Builder local functional (`TASK-005`–`TASK-012`) + `independent-test` black-box `AC-*` (`TASK-014` / `Verifying`) | `bun run test:functional && cargo test --manifest-path src-tauri/Cargo.toml --tests` → exit `0`, 0 failures |
| Integration | Real temp Git repos & linked worktrees on APFS: `GIT_OPTIONAL_LOCKS=0`, per-common-git-dir write mutex, `git rev-parse --git-path`, `.git/index.lock` fault injection, rejecting `pre-commit`/`commit-msg`/`pre-push` hooks, `Pull`/`revert`/`Stash pop` conflicts + resolved commit completion, `--force-with-lease` against local bare remote, unborn-`HEAD`, macOS Trash + `lstat` symlink parent check, `O_NOFOLLOW` external-edit conflict, `FSEvents` 250 ms debounce/overflow + non-local volume downgrade, SQLite WAL `0600` + `Relocate` cascade + housekeeping + pre-migration backup, Login Shell `env -0` probe, Launch Services/`~/Applications` editor discovery | Real temp Git repos, real Apple Git CLI, real SQLite WAL DB, real local APFS `FSEvents`, real macOS Trash temp files; only non-local volume predicate & external editor spawn argv are cleanly isolated in automated tests | Builder integration (`TASK-001`–`TASK-003`, `TASK-005`–`TASK-012`) + `independent-test` (`TASK-014` / `Verifying`) | `cargo test --manifest-path src-tauri/Cargo.toml --tests` → exit `0`, 0 failures, `git fsck --no-progress` clean on all temp repos |
| Smoke | Compiled macOS `arm64` binary/app cold boot, IPC command registration, CSP & external-navigation block load, 30-repo fixture load (`--smoke`), dependency license & zero-paid-endpoint audit (`AC-020`) | Real Tauri v2 binary + real `WKWebView` + real local 30-repo APFS fixture; zero core mocking | `TASK-004` (`GATE-001`), `TASK-013`, `TASK-014` (`independent-test` / `Verifying`) | `scripts/bench/run_30repo_bench.sh --smoke && scripts/audit/check_licenses.sh` → exit `0`, app healthy, 0 non-OSS deps |
| E2E | User-visible cross-layer `AC-001`–`AC-015` and `AC-017`–`AC-020` flows + UI visual verification (`1440×900` & `1280×800` light/dark states, default/empty/loading/error/overflow) | Real Tauri app / Playwright harness + real temp multi-repo/worktree workspace on local APFS; remote Git origins use local bare repos; screenshots saved locally to `.codex/tickets/reviews/screenshots/` | Builder 2–3 round visual loop (`TASK-004`–`TASK-012`) + `independent-test` clean-context E2E & fresh screenshots (`TASK-014` / `Verifying`) | `bun run test:e2e && scripts/bench/run_30repo_bench.sh --runs 5` → exit `0`, 0 console/IPC errors, screenshots captured |
| Regression / NFR / AI Eval | `AI Eval`: Not applicable — v1 contains no LLM or embedded AI agent runtime per `spec.md`. `Regression & NFR`: 30-repo p95 cold start ≤ 2.0 s (`NFR-001`), p95 refresh ≤ 2.0 s (`NFR-002`), summed macOS `phys_footprint` via `responsibility_get_pid_responsible_for_pid` ≤ 300 MB (`NFR-003`), concurrent external-writer stress confirming `git fsck` clean, zero stray metadata/temp files in target repos (`BR-005`), zero bare `--force` (`BR-002`), hook failure draft preservation, plus `Manual` 14-day dogfooding (`AC-016`) | Equivalent 30-repo APFS baseline fixture & live concurrent external `git`/file writers; unchanged-behavior invariants asserted after every run | Targeted in `TASK-004`, `TASK-009`, `TASK-012`; full suite in `TASK-014` / `Verifying`; `AC-016` manual by `lim` | `scripts/bench/run_30repo_bench.sh --runs 5 && cargo test --manifest-path src-tauri/Cargo.toml --test git_ops_safety_integration --test inline_edit_safety_integration --test outer_loop_ac_regression` → exit `0`, p95 ≤ 2.0 s, `phys_footprint` ≤ 300 MB |

### UI Visual Feedback Loop Contract

All UI-affecting tasks (`TASK-004`–`TASK-012`) must execute a 2–3 round inner-loop visual feedback cycle (`implement → screenshot → compare → adjust`) covering viewports `1440×900` and `1280×800`, macOS light and dark appearance, and default/empty/loading/error/overflow states, saving screenshots locally to `.codex/tickets/reviews/screenshots/wa-diff-v1-{task}-{state}.png` (never committed to Git). Outer-loop `independent-test` (`TASK-014`) starts the real app, verifies zero console/IPC errors, and captures fresh screenshots under `### Visual / UI Verification`.

### Requirement Verification Map

| Spec requirement | Work items | Test/eval/inspection | Completion evidence | Release evidence |
|---|---|---|---|---|
| `FR-001`, `FR-002`, `FR-003` | `TASK-002`, `TASK-003`, `TASK-005` | `AC-001`, `AC-016`, `AC-018` (`Unit`, `Integration`, `Smoke`, `E2E`, `Manual`) | Builder tests + screenshots + `TASK-005` report | `GATE-001`, `GATE-002`, `GATE-004` |
| `FR-004`, `FR-005`, `FR-006`, `FR-007`, `BR-006`, `NFR-004` | `TASK-004`, `TASK-005`, `TASK-006` | `AC-002`, `AC-003`, `AC-016` (`Unit`, `Functional`, `Integration`, `E2E`) | `@pierre/diffs` WKWebView checks + fallback tests | `GATE-001`, `GATE-002`, `GATE-004` |
| `FR-008`, `FR-024`, `FR-025` | `TASK-011` | `AC-011` (`Unit`, `Functional`, `Integration`) | `Files`/Blame/History tests + screenshots | `GATE-003`, `GATE-004` |
| `FR-009`, `IR-003` | `TASK-003`, `TASK-005` | `AC-004`, `AC-017` (`Integration`, `Functional`, `E2E`) | `FSEvents` debounce/overflow + non-local volume downgrade tests | `GATE-001`, `GATE-002`, `GATE-004` |
| `FR-010`, `FR-011`, `DR-001`, `DR-002` | `TASK-002`, `TASK-007` | `AC-004`, `AC-014`, `AC-016`, `AC-018` (`Unit`, `Integration`, `E2E`) | Shared `uncommitted` `diff_sha256`, >2 MB cap, unborn-`HEAD`, `Relocate` tests | `GATE-002`, `GATE-004` |
| `FR-012`, `FR-013`, `FR-014`, `DR-003`, `DR-005`, `IR-005` | `TASK-002`, `TASK-007` | `AC-005`, `AC-016`, `AC-018` (`Unit`, `Functional`, `Integration`) | `Outdated` retention, housekeeping, detached-`HEAD` Markdown clipboard export tests | `GATE-002`, `GATE-004` |
| `FR-015`, `FR-020`, `OBS-002`, `OBS-003` | `TASK-001`, `TASK-008`, `TASK-009` | `AC-006`, `AC-007`, `AC-009`, `AC-015`, `AC-016`, `AC-019` (`Unit`, `Functional`, `Integration`, `Regression`) | Hunk/line stage/unstage, Amend warning, `pre-commit`/`commit-msg`/`pre-push` hook draft/commit preservation, Diagnostics Drawer + `index.lock`/`EnvResolver` hints + Error Boundary reload | `GATE-002`, `GATE-004` |
| `FR-016`, `FR-017`, `FR-018`, `FR-019`, `FR-021`, `BR-001`–`BR-004`, `IR-001`, `IR-002`, `IR-004` | `TASK-002`, `TASK-003`, `TASK-005`, `TASK-009` | `AC-006`, `AC-007`, `AC-008`, `AC-009`, `AC-013`, `AC-016` (`Integration`, `Functional`, `Regression`, `Manual`) | Trash/symlink-parent tests, dirty Worktree guard, `--force-with-lease`, Stash conflict non-destructive semantics, Default Editor selector UI & Launch Services/`~/Applications` editor discovery | `GATE-002`, `GATE-004` |
| `FR-022`, `FR-023`, `DEC-007` | `TASK-010` | `AC-010` (`Unit`, `Functional`, `Integration`) | DAG pagination, Canvas/SVG lane tests + screenshots | `GATE-003`, `GATE-004` |
| `FR-026`, `FR-027`, `BR-005` | `TASK-012` | `AC-012`, `AC-014` (`Unit`, `Integration`, `Regression`) | Split/Unified CodeMirror edit, unsaved guard, CRLF/UTF-8/non-LFS/symlink guards, `O_NOFOLLOW` conflict block + zero temp files | `GATE-003`, `GATE-004` |
| `DR-004`, `SEC-001`–`SEC-006`, `OBS-001` | `TASK-001`, `TASK-002`, `TASK-003`, `TASK-013`, `TASK-014` | `AC-014`, `AC-019` (`Unit`, `Integration`, `Functional`, `Regression`) | `0600` DB perms + migration backup, argv/path-traversal tests, CSP + external navigation block (`on_navigation`) & log redaction | `GATE-001`, `GATE-004` |
| `NFR-001`, `NFR-002`, `NFR-003`, `NFR-005`, `NFR-006`, `NFR-007` | `TASK-001`, `TASK-004`, `TASK-013`, `TASK-014` | `AC-001`, `AC-004`, `AC-009`, `AC-015`, `AC-020` (`Smoke`, `E2E`, `Regression`) | 30-repo p95 ≤ 2.0 s, summed `phys_footprint` ≤ 300 MB via responsible-PID, license audit | `GATE-001`, `GATE-003`, `GATE-004` |

## Environments, Rollout, and Recovery

- **Execution environment**: Local macOS Apple Silicon (`arm64`, macOS 26.5.1 observed; targeting macOS 15+). `TASK-001` installs Rust (`rustup` stable, `aarch64-apple-darwin`) locally without touching any tracked repository files outside `wa-diff`.
- **Configuration & secrets**: Zero app-stored secrets; `EnvResolver` extracts only allowlisted login-shell variables (`PATH`, `SSH_AUTH_SOCK`, `GNUPGHOME`, `GIT_SSH_COMMAND`, `LANG`, `LC_*`, `HOME`, `TMPDIR`) in memory. App data lives strictly in `~/Library/Application Support/wa-diff/wa-diff.db` (`0600`), backups in `~/Library/Application Support/wa-diff/backups/`, and redacted logs in `~/Library/Logs/wa-diff/`.
- **Migrations**: Versioned SQLite migrations via `PRAGMA user_version` with automatic timestamped pre-migration backup (retaining latest 5 snapshots per `DR-004`).
- **Rollout**:
  1. `PHASE-001` (`GATE-001`): Benchmark prototype proves 30-repo `≤ 2.0 s` / `≤ 300 MB` stop-loss bar.
  2. `PHASE-002` (`GATE-002`): Core workbench ready for early parallel dogfooding alongside GitHub Desktop.
  3. `PHASE-004` (`TASK-013` → `TASK-014` → `GATE-004`): Verified release build installed to `/Applications/wa-diff.app` after `lim`'s approval for 14-day GitHub Desktop replacement test (`AC-016`).
- **Rollback & recovery**: Zero target-repo lock-in (`BR-005`); closing/removing `/Applications/wa-diff.app` immediately restores GitHub Desktop / `git` CLI workflows with zero repo repair needed; SQLite state rolls back cleanly by restoring any snapshot from `~/Library/Application Support/wa-diff/backups/`.

## Risks, Assumptions, and Blockers

- **Risk**: `GATE-001` stop-loss failure—Tauri v2 + `@pierre/diffs` `WKWebView` combined `phys_footprint` exceeds 300 MB or `@pierre/diffs` exhibits Safari/WebKit bugs or incompatible licensing (`A-SPEC-01`). **Mitigation**: Validate first in `TASK-004` before `PHASE-002`; fallback adapter swaps to `CodeMirror 6` (`@codemirror/merge`) or escalates to `lim` for architecture re-selection. **Owner**: `lim` (escalation) / Coordinating Agent.
- **Risk**: `rustup` or npm/crates download failure during `TASK-001` due to offline/proxy network restrictions. **Mitigation**: `TASK-001` verifies connectivity early and pauses immediately with actionable offline/mirror guidance if blocked. **Owner**: `lim` (escalation) / Coordinating Agent.
- **Risk**: `responsibility_get_pid_responsible_for_pid` private macOS SPI availability or signature differences across macOS versions (`spec.md` approval condition #2). **Mitigation**: Verify symbol linkage via `dlsym` with `/usr/bin/footprint` + `proc_pid_rusage` fallback inside `TASK-001` and `TASK-004` on the live `macOS 26.5.1 arm64` host before `GATE-001`. **Owner**: Coordinating Agent.
- **Risk**: Subtle Git edge cases (unborn `HEAD`, filenames starting with `-`, linked worktree `.git` file pointers, concurrent `index.lock` storms, `pre-push` hook failure, Stash conflict preservation). **Mitigation**: Dedicated integration/regression tests in `TASK-003`, `TASK-008`, `TASK-009`, `TASK-012` plus black-box stress testing in `TASK-014`. **Owner**: Coordinating Agent.
- **Risk**: Governance risk from AI-delegated routine supervision across `TASK-009` (destructive Git ops) and `TASK-012` (`O_NOFOLLOW` disk writes) without intermediate human code review before `GATE-004`. **Mitigation**: Mandatory `standard`-tier dual-loop verification (`independent-test` + pure read-only `implementation-check`), strict `test-lock`, `git fsck` regression assertions, and immediate escalation fuse on `fail-drift` or > 2 rework rounds. **Acceptance owner**: `lim` (must explicitly ratify or tighten at Plan Human Approval).
- **Assumption**: `A-PLAN-01` — Local Apple Silicon Mac has internet access during `TASK-001` to install `rustup` and fetch Cargo/npm packages (`Tauri v2`, `rusqlite`, `notify`, `trash`, `libc`, `arboard`, `react`, `@pierre/diffs`, `codemirror`, `dompurify`, `@playwright/test`). Validation: `TASK-001` step 1; owner: `lim` / Coordinating Agent.
- **Assumption**: `A-PLAN-02` — Playwright / Tauri WebDriver or `/usr/sbin/screencapture` (observed present) is usable for the 2–3 round UI visual loop (`TASK-004`–`TASK-012`) and `independent-test` visual checks (`TASK-014`). Validation: `TASK-001` verifies Vite preview + screenshot capture harness; owner: Coordinating Agent.
- **Blocker**: None (`rustup` installation is planned cleanly as `TASK-001`).
- **Accepted risk/deferred matter**: Pending formal ratification at `Human Approval` of `plan.md` v0.2: (a) v1 8-capability breadth sequenced via `GATE-001` stop-loss + main-path priority (already ratified in `spec.md` v0.2), (b) `O_NOFOLLOW` in-place write power-loss window (already ratified in `DEC-005`), and (c) **Proposed Governance Exception** delegating routine Builder supervision, worktree integration to local `main`, and intermediate milestone checks (`GATE-002`, `GATE-003`, `TASK-009`, `TASK-012`) to the Coordinating Agent while reserving Plan approval, `GATE-001` stop-loss failures, `fail-drift`/rework-fuse escalations, and `GATE-004` release acceptance for `lim`.

## Requirement Traceability

All 59 specification requirements (`FR-001`–`FR-027`, `BR-001`–`BR-006`, `DR-001`–`DR-005`, `IR-001`–`IR-005`, `SEC-001`–`SEC-006`, `NFR-001`–`NFR-007`, `OBS-001`–`OBS-003`), all 7 decisions (`DEC-001`–`DEC-007`), all 20 acceptance scenarios (`AC-001`–`AC-020`), and all 4 `spec.md` v0.2 approval conditions map cleanly to `TASK-001`–`TASK-014` and `GATE-001`–`GATE-004` in the Requirement Verification Map above. Zero unmapped requirements and zero orphan work items exist.

## Ready Queue

### Ready for Supervised Execution (Active Queue)
| Task | State | Queue class | Dependencies | Base stable | Contract stable | Execution contract complete | Owner |
|---|---|---|---|---|---|---|---|
| `TASK-001` | `READY FOR AGENT` | Supervised (`Overnight: No`, `D2`/`M1`) | None | Yes (`d068f4e`) | Yes (`spec.md` v0.2) | Yes | `lim` (AI delegate: Coord) |

### Blocked — Future Overnight-Safe Queue (`Overnight: Yes`, `D3`/`M1`)
| Task | State | Dependencies | Base stable | Contract stable | Execution contract complete | Owner |
|---|---|---|---|---|---|---|
| `TASK-002` | `BLOCKED` | `TASK-001` | Yes | Pending `TASK-001` | Yes | `lim` (AI delegate: Coord) |
| `TASK-003` | `BLOCKED` | `TASK-001` | Yes | Pending `TASK-001` | Yes | `lim` (AI delegate: Coord) |
| `TASK-005` | `BLOCKED` | `GATE-001` | Pending `GATE-001` | Pending `GATE-001` | Yes (revalidated at `GATE-001`) | `lim` (AI delegate: Coord) |
| `TASK-006` | `BLOCKED` | `GATE-001` | Pending `GATE-001` | Pending `GATE-001` | Yes (revalidated at `GATE-001`) | `lim` (AI delegate: Coord) |
| `TASK-007` | `BLOCKED` | `TASK-005`, `TASK-006` | Pending `GATE-001` | Pending `GATE-001` | Yes (revalidated at `GATE-001`) | `lim` (AI delegate: Coord) |
| `TASK-010` | `BLOCKED` | `GATE-002` | Pending `GATE-002` | Pending `GATE-002` | Yes (revalidated at `GATE-002`) | `lim` (AI delegate: Coord) |
| `TASK-011` | `BLOCKED` | `GATE-002` | Pending `GATE-002` | Pending `GATE-002` | Yes (revalidated at `GATE-002`) | `lim` (AI delegate: Coord) |

### Blocked — Future Supervised / High-Risk Queue (`Overnight: No`)
| Task | State | Dependencies | Base stable | Contract stable | Execution contract complete | Owner |
|---|---|---|---|---|---|---|
| `TASK-004` | `BLOCKED` | `TASK-002`, `TASK-003` | Yes | Pending `TASK-001` | Yes | `lim` (stop-loss escalation) |
| `TASK-008` | `BLOCKED` | `TASK-005`, `TASK-006` | Pending `GATE-001` | Pending `GATE-001` | Yes (revalidated at `GATE-001`) | `lim` (AI delegate: Coord) |
| `TASK-009` | `BLOCKED` | `TASK-008` | Pending `GATE-001` | Pending `GATE-001` | Yes (revalidated at `GATE-001`) | `lim` (AI delegate: Coord) |
| `TASK-012` | `BLOCKED` | `TASK-011` | Pending `GATE-002` | Pending `GATE-002` | Yes (revalidated at `GATE-002`) | `lim` (AI delegate: Coord) |
| `TASK-013` | `BLOCKED` | `GATE-003` | Pending `GATE-003` | Pending `GATE-003` | Yes (revalidated at `GATE-003`) | `lim` (AI delegate: Coord) |
| `TASK-014` | `BLOCKED` | `TASK-013` | Pending `TASK-013` | Pending `TASK-013` | Yes (revalidated at `TASK-013`) | `lim` (`GATE-004` acceptance) |

## Human Checkpoints

- **Decomposition review**: Proposed (workshop selection 2026-12-26; ratified on disk upon Human Approval of `plan.md` v0.2) — 4-phase dependency decomposition + mandatory `GATE-001` 30-repo stop-loss prototype.
- **Execution-orchestration review & Proposed Governance Exception**: Proposed (workshop selection 2026-12-26; ratified on disk upon Human Approval of `plan.md` v0.2) — `standard` verification tier, agent-assisted Rust `rustup` install in `TASK-001`, max 2 concurrent local worktree lanes, and **Governance Exception** delegating routine Builder supervision, parallel-group integration to `main`, and intermediate high-risk reviews (`TASK-009`, `TASK-012`, `GATE-002`, `GATE-003`) to the Coordinating Agent (no intermediate human stop unless `lim` opts in at Plan Approval).
- **Mandatory human gates (non-delegable)**: Plan Approval (this gate), `GATE-001` stop-loss breach escalation, `fail-drift` or > 2 `fail-rework` verification fuse escalation, and `GATE-004` Final Release Acceptance + 14-day dogfooding (`AC-016`).

## Human Approval

- Decision: Approved
- Approver: lim
- Approved plan version: 0.2
- Specification version: 0.2 (sha256: `29bec66c9cbd2842b7e83e162aea2b0f96232708a3d7b26732a9fa8065f79685`)
- Repository base revision: `d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1`
- Approval evidence: Explicit user approval ("/goal 批准并开始执行") on 2026-12-26 for evaluated plan bundle v0.2 (bundle_sha256: `43aa5a3182c1e843e904acd98a5e56f4fe0eeaf10c5909b337c09ef9731ceb19`; independent readiness-eval Round 2: 91/100, READY FOR HUMAN REVIEW).
- Conditions and accepted risks: (1) Ratified Proposed Governance Exception delegating routine Builder supervision, local worktree merges to main, and intermediate verification checks (TASK-009, TASK-012, GATE-002, GATE-003) to the Coordinating Agent while reserving GATE-001 stop-loss failure escalation, fail-drift / >2 rework fuse escalation, and GATE-004 release acceptance for lim; (2) Folded the 3 Round-2 IMPORTANT write-set/wiring refinements into TASK-001 (adding `src-tauri/icons/**`, `eslint.config.*`, `src/index.css`, `src/styles/**`, `src/features/**/*.css`), TASK-008 (adding `src-tauri/src/commands/diagnostics.rs`), and TASK-009 (adding `src/features/commit-drawer/CommitDrawer.tsx`, `src-tauri/src/git/commit.rs` for conflict Commit gating and `MERGE_MSG` hydration) prior to mandate registration.

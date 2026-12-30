# AGENT.md — Canopy (`wa-diff`) Architecture & Engineering Guide

This guide distills the system architecture, module map, invariants, and verification workflow for coding agents working in this repository (**Canopy**, current binary/package codename `wa-diff`).

For Ticket lifecycle rules, also follow `.agents/plugins/sdlc-tickets/rules/AGENTS.md`.

---

## 1. Product Identity & Scope Boundary

- **What this app is**: A lightweight, local-only macOS (`arm64`, macOS 15+) multi-repository and multi-worktree code review & daily Git workbench built with **Tauri v2 (Rust + native `WKWebView` + React 19/TypeScript)**.
- **Strict Non-Goals (do not introduce)**:
  - No embedded AI agent runtime, chat UI, or LLM inference.
  - No remote PR/CI platform APIs (GitHub/GitLab/Bitbucket APIs).
  - No built-in Git `merge`, `rebase`, `cherry-pick`, or in-app 3-way merge conflict editor (detect conflicts cleanly and hand off to external IDE/Terminal).
  - No full IDE features (LSP, build runner, debugger), no cloud sync, and no telemetry.

---

## 2. Two-Layer Architecture & Trust Zones

```text
+-----------------------------------------------------------------------------+
|  Presentation Layer — macOS WKWebView (React 19 + TypeScript + Zustand)     |
|  - Strictly unprivileged: CSP blocks remote origins (connect-src 'none')    |
|  - Communicates exclusively via typed Tauri IPC commands & event streams    |
+-------------------------------------+---------------------------------------+
                                      | Typed IPC (src/types/ipc.ts <-> src-tauri/src/ipc/types.rs)
+-------------------------------------v---------------------------------------+
|  Core Backend — Rust (Tokio async runtime, local OS authority)              |
|  - Process-wide GitExecutor: bounded read semaphore (6) + per-common-dir    |
|    write mutex; delegates all Git work to system `git` CLI                  |
|  - FsWatcher (macOS FSEvents + debounce) + WorkspaceRegistry + Intake       |
|  - ReviewStore (SQLite WAL) + SaveGuard (O_NOFOLLOW) + OsBridge             |
+-----------------------------------------------------------------------------+
```

### Runtime & Data Paths
- **SQLite DB (WAL mode)**: `~/Library/Application Support/wa-diff/wa-diff.db`
- **Diagnostic Logs**: `~/Library/Logs/wa-diff/` (credentials/URL tokens must be redacted)
- **Target Repositories**: Shared mutable local disk concurrently edited by external AI agents, IDEs, and terminal `git`. Never assume exclusive ownership.

---

## 3. Repository & Module Map

### Rust Backend (`src-tauri/src/`)
| Path | Responsibility |
|---|---|
| `lib.rs` | `AppState` wiring, process-wide `GitExecutor` (`OnceLock`, max read concurrency `6`), `StartupScan` handoff while WebKit boots, `is_navigation_allowed` (`SEC-004`). |
| `ipc/types.rs` | Canonical IPC request/response/event structs (keep synchronized with `src/types/ipc.ts`). |
| `commands/` | Tauri command entrypoints: `workspace`, `diff`, `review`, `commit`, `git_ops`, `graph`, `blame_history`, `edit`, `os`, `diagnostics`, `bench`. |
| `git/` | `executor.rs` (read semaphore, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, per-`CanonicalCommonGitDir` write mutex, `index.lock` retry), plus `worktree`, `parser`, `patch`, `staging`, `commit`, `ops`, `remote`, `branch_worktree`, `conflicts`, `graph`, `blame`, `history`, `files`. |
| `diff/` | `service.rs` (multi-scope diff generation & NUL-delimited parsing), `classifier.rs` (large/minified/binary/symlink/LFS/submodule safe fallback classification). |
| `review/` | `fingerprint.rs` (`diff_sha256` & `snippet_hash` for Viewed auto-stale and annotation outdated tracking), `export.rs` (deterministic AI Markdown export). |
| `edit/save_guard.rs` | Conflict-safe inline edit persistence (`O_NOFOLLOW`, fd stat + SHA-256 baseline check, zero-temp-file in-place write + `ftruncate` + `fsync`). |
| `store/` | `mod.rs`, `migrations.rs`, `review_repo.rs` — SQLite WAL persistence for workspaces, repos, viewed states, annotations, and preferences. |
| `workspace/` | `registry.rs` (scan roots, repo/worktree discovery, transactional relocate), `intake.rs` (Finder pick / drag-and-drop single-repo vs multi-repo parent detection). |
| `watcher/` | `mod.rs` & `debounce.rs` — macOS `FSEvents` monitoring with ignore filtering and per-worktree debounce coalescing. |
| `os/` | `editors.rs` (installed IDE/Terminal/Finder detection & handoff), `trash.rs` (`NSFileManager.trashItem`), `volume.rs` (non-local mount detection for manual-refresh downgrade). |
| `env/mod.rs` | Startup login-shell (`zsh -l`) allowlisted env resolution (`PATH`, `SSH_AUTH_SOCK`, `GNUPGHOME`, etc.). |
| `diagnostics/` | `footprint.rs` (`proc_pid_rusage` macOS `phys_footprint`), `logger.rs` (redacted local logs). |

### Frontend (`src/`)
| Path | Responsibility |
|---|---|
| `App.tsx` | Workspace shell, menu/keyboard shortcut routing, default `all_dirty` inbox landing, `draftOwner` preservation across live rescans, `mode=prototype` switch to `BenchHarness`. |
| `types/ipc.ts`, `types/slots.ts` | Frontend IPC contract mirror and workbench slot/event definitions. |
| `i18n/zhCN.ts` | Centralized Chinese UI copy preserving standard Git terms (`Commit`, `Push`, `Pull`, `Fetch`, `Stash`, `Worktree`, `Branch`, `Blame`, `Diff`, `Amend`, `Revert`, `Stage`, `Unstage`, `Discard`). |
| `features/radar/` | `radarStore.ts`, `RadarSidebar.tsx`, `AllDirtyAggregator.tsx` (default inbox), `OnboardingEmptyState.tsx`, `IntakeConfirmSheet.tsx`, `PreferencesModal.tsx`. |
| `features/diff/` | `diffStore.ts` (lazy payload fetch + LRU eviction + draft guard), `DiffWorkbench.tsx`, `ScopeBar.tsx` (`WorkbenchTopbar`), `DiffFileTree.tsx`, `FallbackCards.tsx`, `FileActions.tsx`. |
| `components/diff/` | `DiffRendererAdapter.tsx` (wraps `@pierre/diffs` + Shiki Web Worker), `DiffVirtualizer.tsx`. |
| `features/review/` | `reviewStore.ts`, `NotesDrawer.tsx` (right-side drawer), `AnnotationThread.tsx`, `ReviewOverlaySlot.tsx`, `ViewedBadge.tsx`. |
| `features/commit-drawer/` | `commitStore.ts`, `CommitDrawer.tsx` (embedded bottom-left inside worktree file tree), `HunkStageControls.tsx`. |
| `features/git-ops/` | `gitActions.ts`, `ConfirmModals.tsx`, `ConflictBanner.tsx`, `BranchWorktreeControls.tsx`, `StashPanel.tsx`, `ExternalOpenMenu.tsx`. |
| `features/graph/` | `CommitGraphView.tsx`, `CommitGraphCanvas.tsx`, `laneLayout.ts`, `GraphFilterBar.tsx`. |
| `features/files-blame/` | `FilesBlameSlot.tsx`, `RepoFilesTree.tsx`, `FileViewerWithBlame.tsx`, `HistoryPanel.tsx`. |
| `features/inline-edit/` | `InlineEditSlot.tsx`, `InlineCodeMirror.tsx` (on-demand CodeMirror 6), `UnsavedDraftGuard.tsx`, `EditConflictModal.tsx`. |
| `features/diagnostics/` | `DiagnosticsDrawer.tsx` (Preferences & `⌘⌥D` only — never exposed in main topbar). |
| `features/prototype/` | `BenchHarness.tsx` (mounted only under `?mode=prototype`, never in production workspace). |

---

## 4. Non-Negotiable Engineering Invariants

1. **Zero Target-Repo Pollution (`BR-005`)**: Never write app metadata, caches, or temporary swap files inside any tracked Git repository or `.git` directory. Inline edits must keep using `O_NOFOLLOW` + baseline fingerprint verification + in-place write (`save_guard.rs`).
2. **Zero Silent Data Loss (`BR-001`–`BR-004`)**:
   - Never execute bare `git push --force`; only `--force-with-lease` behind strong confirmation.
   - Untracked file/directory Discard must move to macOS Trash (`os/trash.rs`); never fall back to permanent unlink on failure.
   - Dirty/unmerged Worktree deletion must be intercepted with explicit strong confirmation; main worktree deletion is prohibited.
   - Never bypass Git hooks (`--no-verify` is forbidden); on hook failure, surface full stderr/stdout and preserve staged hunks and commit message drafts.
   - Never auto-delete `.git/index.lock`; resolve via `git rev-parse --git-path` (works for linked worktrees), retry transiently, then show lock path + manual retry.
3. **Concurrent Read/Write Safety**:
   - All read-only Git queries must pass `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0` through the shared `GitExecutor`.
   - All mutating Git/file operations must acquire the per-`CanonicalCommonGitDir` write mutex.
   - Use `-z` (NUL-delimited) Git output where paths are parsed to handle spaces and Unicode safely.
4. **Canonical Review Semantics**:
   - Both **All Dirty Overview** (inbox) and single-worktree **Uncommitted** share canonical `scope_key = uncommitted` so `Viewed` and annotations stay synchronized.
   - `diff_sha256` for `uncommitted` hashes working-tree vs `HEAD` (plus untracked content), so staging/unstaging a reviewed hunk does **not** falsely mark it `stale`.
   - External edits invalidating an annotation's `snippet_hash` mark it `outdated` while preserving the original comment and snippet.
5. **Security & Path Boundaries (`SEC-002`, `SEC-004`)**:
   - All repo/file operations must stay within registered canonical roots (`realpath`-verified).
   - Keep Tauri CSP strict (`connect-src 'none'`, no external origins/scripts) and never relax `is_navigation_allowed`.
6. **UX & Copy Discipline (UX v2)**:
   - Keep the main topbar to a single clean row with progressive disclosure; never leak internal spec IDs (`FR-*`, `OBS-*`, `DEC-*`) or debug controls (`Bench`) into production UI.
   - Keep all user-facing copy in concise, consistent Chinese (`src/i18n/zhCN.ts`) while retaining standard Git terms.
7. **Performance Guardrails (30-Repo / Multi-Worktree Baseline)**:
   - Cold start ≤ 2 s, external change incremental refresh ≤ 2 s, combined macOS `phys_footprint` (Rust + `WKWebView` helpers) ≤ 300 MB.
   - Keep heavy Diff/Graph/Editor instances virtualized or mounted on demand, and respect LRU diff eviction in `diffStore.ts`.

---

## 5. Standard Verification & Build Commands

Run the relevant checks after any code change before committing:

```bash
# Frontend typecheck, lint, unit/functional tests
bun run typecheck
bun run lint
bun test src/

# Rust tests & check
cargo test --manifest-path src-tauri/Cargo.toml

# Full desktop bundle (macOS arm64)
bun run tauri build

# 30-repo performance benchmark (when touching watcher/executor/diff hot paths)
bash scripts/bench/run_30repo_bench.sh
```

### Commit & Ticket Hygiene
- Commit ticket events (`docs/plans/<id>/ticket-events/*.json`) in the same commit as the changes they describe.
- Machine runtime state (`sessions/`, `assignments/`, `checkpoints/`, `.lock`, `board/`) stays under `<main-worktree>/.codex/tickets/`; never commit `.codex/tickets/`.
- Per-ticket human-readable local artifacts (`reviews/`, `screenshots/`, `evals/`, `backups/`) live under `<main-worktree>/docs/plans/<ticket-id>/local/` (gitignored via `docs/plans/*/local/`; resolve with `tickets.py path <id> [--reviews|--screenshots|--evals|--backups|--json]`); never commit them.
- Keep commits atomic and conventional (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`).

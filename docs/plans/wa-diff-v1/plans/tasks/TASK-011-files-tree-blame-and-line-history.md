# Task Plan: Lightweight Files Tree, On-Demand Git Blame and File/Line History

ID: TASK-011
Status: BLOCKED
Parent: FEAT-008
Requirements: FR-008, FR-024, FR-025, DEC-003
Depends on: GATE-002
Parallel group: PG-004
Parallelization class: Parallel-partitioned
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Independent builder
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-011-files-blame-hist
Worktree: ../wa-diff-wt-011
Expected write set: `src-tauri/src/git/blame.rs`, `src-tauri/src/git/history.rs`, `src-tauri/src/git/files.rs`, `src-tauri/src/commands/blame_history.rs`, `src-tauri/tests/blame_history_integration.rs`, `src/features/files-blame/FilesBlameSlot.tsx`, `src/features/files-blame/RepoFilesTree.tsx`, `src/features/files-blame/FileViewerWithBlame.tsx`, `src/features/files-blame/HistoryPanel.tsx`, `src/features/files-blame/blameHistory.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (revalidated at GATE-002 before promoting to READY FOR AGENT)

## Objective

Implement the lightweight repository `Files` tree tab (browsing tracked working-tree/`HEAD` files including unchanged files per `DEC-003`), on-demand Git Blame (`git blame --porcelain` with clickable originating commit links), and single-file (`git log --follow`) + selected-line-range (`git log -L`) historical evolution inspection accessible from Diff, Commit, and `Files` views via pre-wired `FilesBlameSlot.tsx`.

## Execution Context

- Runs in `PG-004` Lane B in parallel with `TASK-010` (`FEAT-007` Commit Graph) after `GATE-002` passes (reusing pre-wired `src-tauri/src/git/mod.rs` and `src/features/files-blame/FilesBlameSlot.tsx` from `TASK-001`).
- Feeds sequentially into `TASK-012` (`FEAT-009` Inline Diff Editing) so file-viewer and diff-overlay surfaces stay stable.

## Implementation Boundary

- Must change: Build `git/files.rs` (`git ls-files -z` / `git ls-tree -r -z` tree builder + safe bounded file content reader with `SEC-002` root canonicalization), `git/blame.rs` (`git blame --porcelain` parser with author, date, short SHA, summary, uncommitted line marker, and untracked/shallow fallback states), `git/history.rs` (`git log --follow --` file history & `git log -L start,end:file` selected-line evolution using `GIT_OPTIONAL_LOCKS=0`, bounded `-n 50` pagination), and `commands/blame_history.rs`; build `FilesBlameSlot.tsx`, `RepoFilesTree.tsx`, `FileViewerWithBlame.tsx` (syntax-highlighted view + toggleable Blame gutter + line-range selection trigger), and `HistoryPanel.tsx` (clickable commit list opening commit diff inspect).
- May change: Blame gutter and history panel components inside `src/features/files-blame/*`.
- Must not change: `src-tauri/src/git/mod.rs`, `src-tauri/src/git/graph.rs`, `src/features/graph/**` (peer lane `TASK-010`), `DiffWorkbench.tsx`, or frozen manifests/contracts.

## Planned Steps

1. Implement `git/files.rs`, `git/blame.rs`, `git/history.rs`, and `commands/blame_history.rs` handling renamed files (`--follow`), untracked files, shallow clones, and special filenames safely (`--`).
2. Implement `FilesBlameSlot.tsx`, `RepoFilesTree.tsx`, `FileViewerWithBlame.tsx`, and `HistoryPanel.tsx` mounted cleanly through `src/types/slots.ts`.
3. Write integration tests (`blame_history_integration.rs`) on real temp repos (with file rename, multi-commit line edits, untracked file, and shallow clone) and React functional tests (`blameHistory.test.tsx`).
4. Run 2–3 rounds of UI visual screenshot checks (`1440×900` & `1280×800`, light/dark, `Files` tree, Blame gutter, File & Line History drawer) saved under `.codex/tickets/reviews/screenshots/wa-diff-v1-task011-*.png`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/blame_history_integration.rs`, `src/features/files-blame/blameHistory.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration` (real temp Git repos with renames, multi-commit history, untracked files, and shallow clone boundary; React tests use typed IPC stubs)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test blame_history_integration && bun test src/features/files-blame/blameHistory.test.tsx && bun run typecheck && bun run lint` → exit `0`, 0 failures
- Required cases: `Files` tab lists unchanged tracked files and rejects out-of-root traversal; `git blame --porcelain` accurately attributes lines and handles untracked files with clear empty state; `git log --follow` traces renames; `git log -L` returns exact line-range evolution; shallow clone displays clean shallow boundary notice; clicking blame/history commit opens commit diff (`AC-011`)
- Deferred to Verifying (independent-test): End-to-end cross-view `Files`/Diff/Commit Blame & History workflow (`AC-011`)
- Pass thresholds: All Rust/TS tests green, 0 warnings/lint errors, clean visual screenshots

## Completion Evidence

- Passing test logs for `blame_history_integration` and `blameHistory.test.tsx`, plus visual screenshots under `.codex/tickets/reviews/screenshots/wa-diff-v1-task011-*.png`.

## Stop Conditions

- Pause if `git log -L` exhibits slow latency on very long histories without pagination (enforce bounded `-n 50` pagination per page).

## Risks and Escalation

- Risk: `git blame --porcelain` header deduplication edge cases (Git omits author metadata on repeated commit SHAs). Mitigation: Cache commit metadata by SHA in parser and unit-test repeated-commit porcelain output; escalate contract changes to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (second in `PG-004` merge order) before unlocking `TASK-012`.

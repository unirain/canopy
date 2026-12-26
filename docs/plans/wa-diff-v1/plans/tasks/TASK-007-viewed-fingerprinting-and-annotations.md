# Task Plan: Viewed Fingerprinting, Inline Annotations and AI Markdown Export

ID: TASK-007
Status: BLOCKED
Parent: EP-002
Requirements: FR-010, FR-011, FR-012, FR-013, FR-014, DR-001, DR-002, DR-003, DR-005, IR-005, SEC-004, DEC-004
Depends on: TASK-005, TASK-006
Parallel group: PG-003
Parallelization class: Parallel-partitioned
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Independent builder
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-007-viewed-notes
Worktree: ../wa-diff-wt-007
Expected write set: `src-tauri/src/review/mod.rs`, `src-tauri/src/review/fingerprint.rs`, `src-tauri/src/review/export.rs`, `src-tauri/src/commands/review.rs`, `src-tauri/tests/review_workflow_integration.rs`, `src/features/review/ReviewOverlaySlot.tsx`, `src/features/review/ViewedBadge.tsx`, `src/features/review/AnnotationThread.tsx`, `src/features/review/NotesDrawer.tsx`, `src/features/review/reviewStore.ts`, `src/features/review/review.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src-tauri/src/store/review_repo.rs`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (revalidated after PG-002 integrates on main)

## Objective

Implement `Viewed` file progress tracking (`scope_key = uncommitted` shared across All Dirty Overview and single-worktree Uncommitted, working-tree-vs-`HEAD` `diff_sha256` with unborn-`HEAD` fallback and > 2 MB untracked `size + mtime_ns` cap per `spec.md` approval condition #4, automatic `Needs Re-review (Stale)` invalidation) and inline/multi-line Markdown review annotations (`Outdated` snippet-hash retention, XSS-sanitized Markdown rendering via `dompurify`, safe housekeeping UI, and grouped Markdown clipboard export including detached `HEAD` short-SHA fallback).

## Execution Context

- Runs in `PG-003` Lane A in parallel with `TASK-008` (`FEAT-005` Staging/Commit/Diagnostics) after `PG-002` (`TASK-005` + `TASK-006`) integrates on `main`.
- Fills out pre-wired `src/features/review/ReviewOverlaySlot.tsx` and `NotesDrawer.tsx` without touching `DiffWorkbench.tsx` or `App.tsx`.

## Implementation Boundary

- Must change: Build `review/fingerprint.rs` (computing working-tree-vs-`HEAD` `diff_sha256` for `uncommitted` so staging/unstaging hunks does NOT flip `Viewed` to `Stale`, empty-tree fallback for unborn `HEAD`, and `size + mtime_ns` fingerprint cap for untracked files > 2 MB; computing `snippet_hash` and flagging shifted/modified notes `Outdated` without deletion); build `review/export.rs` (deterministic grouped Markdown with `## {repo_name} ({branch_or_short_sha} @ {worktree_name})`, relative path + `Lstart-Lend`, fenced snippet, user note, plus optional mark-resolved); build `commands/review.rs`, `ReviewOverlaySlot.tsx`, `ViewedBadge.tsx`, `AnnotationThread.tsx` (gutter `+`, multi-line drag, `Cmd+Shift+A`, `dompurify` XSS sanitization per `SEC-004`), and `NotesDrawer.tsx` (cross-repo open/outdated/resolved tabs, housekeeping action, Export/Copy button with confirmation toast).
- May change: Review overlay components inside `src/features/review/*`.
- Must not change: Staging/Commit/Diagnostics files owned by `TASK-008` (`src-tauri/src/git/**`, `src/features/commit-drawer/**`, `src/features/diagnostics/**`), `DiffWorkbench.tsx`, or frozen contracts/manifests.

## Planned Steps

1. Implement `src-tauri/src/review/fingerprint.rs`, `export.rs`, and `commands/review.rs` enforcing working-tree-vs-`HEAD` hashing, > 2 MB untracked cap, unborn-`HEAD` fallback, `Outdated` marking, and detached-`HEAD` Markdown formatting.
2. Implement `src/features/review/reviewStore.ts`, `ReviewOverlaySlot.tsx`, `ViewedBadge.tsx`, `AnnotationThread.tsx` (with `dompurify` sanitization), and `NotesDrawer.tsx` with `Cmd+Shift+A` shortcut and clipboard export toast.
3. Write integration tests (`review_workflow_integration.rs`) and React functional tests (`review.test.tsx`) including XSS sanitization tests.
4. Run 2–3 rounds of UI visual screenshot checks (`1440×900` & `1280×800`, light/dark, Viewed progress bar, inline note thread, Outdated badge, Notes drawer) saved under `.codex/tickets/reviews/screenshots/wa-diff-v1-task007-*.png`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/review_workflow_integration.rs`, `src/features/review/review.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration` (real temp Git repos + real SQLite WAL DB; clipboard write tested via trait in unit tests + real pasteboard smoke check)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test review_workflow_integration && bun test src/features/review/review.test.tsx && bun run typecheck && bun run lint` → exit `0`, 0 failures
- Required cases: Marking `Viewed` in All Dirty reflects in single-worktree `Uncommitted` and survives restart; staging a hunk keeps file `Viewed`; external edit flips only edited file to `Needs Re-review (Stale)`; untracked > 2 MB file uses `size + mtime_ns` cap without slow full hash; unborn-`HEAD` repo fingerprints cleanly; external edit invalidating `snippet_hash` marks note `Outdated` while preserving text; housekeeping preserves `open`/`outdated` notes; Markdown export formats multi-repo/detached-`HEAD` cleanly; `dompurify` neutralizes HTML script-tag/`onerror` XSS payloads (`SEC-004`)
- Deferred to Verifying (independent-test): End-to-end live `FSEvents` `Viewed` invalidation (`AC-004`) and clipboard export E2E (`AC-005`, `AC-018`)
- Pass thresholds: All Rust/TS tests green, 0 lint/type errors, clean visual screenshots

## Completion Evidence

- Passing test logs, sample exported Markdown output verified in test, and screenshots under `.codex/tickets/reviews/screenshots/wa-diff-v1-task007-*.png`.

## Stop Conditions

- Pause if `@pierre/diffs` multi-line range selection events behave inconsistently in `WKWebView` (coordinate adapter fix with Coordinating Agent).

## Risks and Escalation

- Risk: XSS in rendered Markdown review notes. Mitigation: Sanitize all Markdown rendering strictly via `dompurify` (`SEC-004`) and test with HTML script-tag / `onerror` payloads; escalate security doubts to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (first in `PG-003` merge order).

# Task Plan: Paginated Commit Graph DAG Backend and Virtualized Canvas/SVG Renderer

ID: TASK-010
Status: BLOCKED
Parent: FEAT-007
Requirements: FR-022, FR-023, DEC-007, NFR-003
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
Branch: feat/task-010-commit-graph
Worktree: ../wa-diff-wt-010
Expected write set: `src-tauri/src/git/graph.rs`, `src-tauri/src/commands/graph.rs`, `src-tauri/tests/commit_graph_integration.rs`, `src/features/graph/laneLayout.ts`, `src/features/graph/CommitGraphCanvas.tsx`, `src/features/graph/GraphFilterBar.tsx`, `src/features/graph/CommitGraphView.tsx`, `src/features/graph/graph.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (revalidated at GATE-002 before promoting to READY FOR AGENT)

## Objective

Implement the paginated Commit Graph DAG service (`git log --parents` with 200 commits/page, worktree scoping, WIP indicator, and branch/author/message/path filtering) and the custom lightweight virtualized Canvas/SVG lane renderer (`DEC-007`) linked directly to Commit Inspect diffs via frozen slot callbacks.

## Execution Context

- Runs in `PG-004` Lane A in parallel with `TASK-011` (`FEAT-008` Files/Blame/History) after `GATE-002` passes (reusing pre-wired `src-tauri/src/git/mod.rs` and `src/features/graph/CommitGraphView.tsx` from `TASK-001`).
- Must remain lightweight inside `WKWebView` so combined `phys_footprint` stays comfortably ≤ 300 MB (`NFR-003`).

## Implementation Boundary

- Must change: Build `git/graph.rs` and `commands/graph.rs` (streaming paginated 200-commit pages via `GIT_OPTIONAL_LOCKS=0`, returning commit SHA, parents, author, timestamp, subject, branch/tag/HEAD/linked-worktree decorations, optional synthetic WIP row for dirty worktree, and filter support for branch, author, message, path, and worktree scope); build `laneLayout.ts` (pure deterministic topological lane assignment algorithm), `CommitGraphCanvas.tsx` (virtualized Canvas/SVG lane renderer), `GraphFilterBar.tsx`, and `CommitGraphView.tsx` (dispatching `onSelectCommit` slot callback to open Commit Inspect diff).
- May change: Graph color palette and row density tokens inside `src/features/graph/*`.
- Must not change: `src-tauri/src/git/mod.rs`, `src-tauri/src/git/{blame,history,files}.rs`, `src/features/files-blame/**` (peer lane `TASK-011`), `DiffWorkbench.tsx`, or frozen manifests/contracts.

## Planned Steps

1. Implement `git/graph.rs` and `commands/graph.rs` with pagination (200/page), decorations (branches, tags, linked worktree pointers), synthetic WIP node, and all 5 filter dimensions.
2. Implement pure `src/features/graph/laneLayout.ts` with thorough unit tests for merges, octopus merges, root commits, and branch forks.
3. Implement virtualized `CommitGraphCanvas.tsx`, `GraphFilterBar.tsx`, and `CommitGraphView.tsx` wired via frozen slot callbacks.
4. Write integration (`commit_graph_integration.rs`) and unit/functional (`graph.test.tsx`) tests covering ≥ 250-commit multi-branch repos with 2 linked worktrees.
5. Run 2–3 rounds of UI visual screenshot checks (`1440×900` & `1280×800`, light/dark, multi-branch lanes, filtered results, commit inspect split) saved under `.codex/tickets/reviews/screenshots/wa-diff-v1-task010-*.png`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/commit_graph_integration.rs`, `src/features/graph/graph.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration` (real temp multi-branch Git repo with ≥ 250 commits & 2 linked worktrees; lane layout & filter UI tested with deterministic DAG fixtures)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test commit_graph_integration && bun test src/features/graph/graph.test.tsx && bun run typecheck && bun run lint` → exit `0`, 0 failures
- Required cases: 250+ commit repo paginates cleanly (200 + 50+); linked worktree pointers and dirty WIP node appear accurately; filtering by branch, author, message, path, and worktree narrows results; lane layout produces zero overlapping active columns across merges/forks; clicking a commit invokes commit diff inspect (`AC-010`)
- Deferred to Verifying (independent-test): End-to-end live graph scroll & memory check (`AC-010`, `AC-015`)
- Pass thresholds: All Rust/TS tests green, 0 warnings/lint errors, clean visual screenshots

## Completion Evidence

- Passing test logs for `commit_graph_integration` and `graph.test.tsx`, plus visual screenshots under `.codex/tickets/reviews/screenshots/wa-diff-v1-task010-*.png`.

## Stop Conditions

- Pause if lane rendering causes dropped frames or `WKWebView` memory spikes on 1,000-commit graphs (optimize virtualization window before proceeding).

## Risks and Escalation

- Risk: Complex merge DAG edge cases causing visual line crossings. Mitigation: Test octopus merges, orphan branches, and detached `HEAD` in `laneLayout.ts` unit suite; escalate persistent layout blockers to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (first in `PG-004` merge order).

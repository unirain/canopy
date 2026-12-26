# Task Plan: Multi-Scope Diff Viewer, File Tree and Safe Fallback Cards

ID: TASK-006
Status: BLOCKED
Parent: FEAT-002
Requirements: FR-005, FR-006, FR-007, BR-006, NFR-004, DEC-005
Depends on: GATE-001
Parallel group: PG-002
Parallelization class: Parallel-coordinated
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Contract-first
Agent execution size: Large
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-006-diff-viewer
Worktree: ../wa-diff-wt-006
Expected write set: `src-tauri/src/diff/mod.rs`, `src-tauri/src/diff/service.rs`, `src-tauri/src/diff/classifier.rs`, `src-tauri/src/commands/diff.rs`, `src-tauri/tests/diff_service_integration.rs`, `src/features/diff/ScopeBar.tsx`, `src/features/diff/DiffFileTree.tsx`, `src/features/diff/DiffWorkbench.tsx`, `src/features/diff/FallbackCards.tsx`, `src/features/diff/diffStore.ts`, `src/features/diff/diff.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src/components/diff/DiffRendererAdapter.tsx`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (paths revalidated at GATE-001 before promoting to READY FOR AGENT)

## Objective

Implement the full review-grade multi-scope Diff backend and UI supporting `Uncommitted`, `Branch vs Base` (merge-base), `Commits` (single/range), and `Compare Refs` (arbitrary two refs), collapsible file tree, continuous virtualized multi-file scroll and single-file focus layouts, Split/Unified toggle, syntax + word-level diff, collapse unchanged, whitespace/wrap toggles, `F7`/`Shift+F7`/`j`/`k` keyboard navigation, LRU diff cache eviction (≤ 5 loaded repos), pre-wired slot composition (`ReviewOverlaySlot`, `HunkStageControls`, `FilesBlameSlot`, `InlineEditSlot` from `src/types/slots.ts`), and safe fallback cards for large, minified, binary, raster image, symlink, Git LFS, and submodule entries.

## Execution Context

- Runs in `PG-002` Lane B in parallel with `TASK-005` (`FEAT-001` Radar) after `GATE-001` passes.
- Consumes verified `DiffRendererAdapter` (`TASK-004`), `GitExecutor` (`TASK-003`), and frozen slot interfaces (`src/types/slots.ts` from `TASK-001`) so `TASK-007`, `TASK-008`, `TASK-011`, and `TASK-012` never need to touch `DiffWorkbench.tsx`.

## Implementation Boundary

- Must change: Build `diff/service.rs` (computing diffs for `Uncommitted` incl. unborn-`HEAD`, `Branch vs Base` via `git merge-base`, `Commits`, `Compare Refs`) and `diff/classifier.rs` (detecting > 10,000 changed lines, > 2 MB files, > 2,000-char minified lines, binary blobs, raster images, symlinks, Git LFS pointers, and dirty/pointer-changed submodules as read-only per `BR-006`); build `ScopeBar.tsx`, `DiffFileTree.tsx`, `DiffWorkbench.tsx` (LRU cache max 5 repos, Split/Unified, collapse unchanged, whitespace, wrap, continuous scroll vs single-file focus, `F7`/`Shift+F7`/`j`/`k`, composing pre-stubbed `ReviewOverlaySlot`, `HunkStageControls`, `FilesBlameSlot`, and `InlineEditSlot` via `src/types/slots.ts`), and `FallbackCards.tsx` (with `Load Anyway`, local image preview, `Open in External Editor`, `Open in Terminal`).
- May change: Diff presentation styles and keyboard handlers inside `src/features/diff/*`.
- Must not change: `src-tauri/src/workspace/**`, `src/features/radar/**` (peer lane `TASK-005`), or frozen shared manifests/contracts (`Cargo.toml`, `package.json`, `lib.rs`, `App.tsx`, `ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`).

## Planned Steps

1. Implement `src-tauri/src/diff/classifier.rs`, `service.rs`, and `commands/diff.rs` supporting all 4 diff scopes and all fallback classifications (`FR-005`, `FR-007`, `BR-006`).
2. Implement `diffStore.ts` (with LRU eviction cap ≤ 5 repos), `ScopeBar.tsx`, `DiffFileTree.tsx`, `DiffWorkbench.tsx` (composing the pre-stubbed feature slots cleanly), and `FallbackCards.tsx` integrating `DiffRendererAdapter.tsx`.
3. Write Rust integration tests (`diff_service_integration.rs`) and frontend functional tests (`diff.test.tsx`) including keyboard navigation and LRU eviction.
4. Run 2–3 rounds of UI visual screenshot verification (`1440×900` & `1280×800`, light/dark, Split/Unified, fallback cards) saving screenshots to `.codex/tickets/reviews/screenshots/wa-diff-v1-task006-*.png`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/diff_service_integration.rs`, `src/features/diff/diff.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration` (real temp Git repos with branches, commits, binary, LFS pointer, > 2 MB file, > 2,000-char minified line, symlink, and submodule entries; React component tests use typed mock payloads)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test diff_service_integration && bun test src/features/diff/diff.test.tsx && bun run typecheck && bun run lint` → exit `0`, 0 failures
- Required cases: All 4 diff scopes (`Uncommitted`, `Branch vs Base`, `Commits`, `Compare Refs`) return exact diffs; large/minified/binary/symlink/LFS/submodule entries classify cleanly without crash or submodule mutation; Split/Unified, collapse unchanged, whitespace/wrap, and `F7`/`Shift+F7`/`j`/`k` work; LRU eviction caps cached repos at 5
- Deferred to Verifying (independent-test): Live 2,000-line scroll smoothness check (`AC-002`, `NFR-004`) and full E2E (`AC-003`)
- Pass thresholds: All Rust/TS tests pass, 0 lint/type errors, and clean 2–3 round visual screenshots

## Completion Evidence

- Passing test logs, clean diff strictly within `Expected write set`, and visual screenshots in `.codex/tickets/reviews/screenshots/wa-diff-v1-task006-*.png`.

## Stop Conditions

- Pause if `@pierre/diffs` lacks a needed Split/Unified or collapse control in `WKWebView` (escalate to Coordinating Agent to evaluate adapter enhancement or `CodeMirror 6` swap).

## Risks and Escalation

- Risk: Submodule or LFS pointer edge formatting differences. Mitigation: Test directly against real Apple Git `2.50.1` temp repos; escalate unexpected Git format incompatibilities to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (second in `PG-002` merge order, followed by combined `cargo test` + `bun test src/`).

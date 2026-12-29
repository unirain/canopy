# Task Plan: Commit Graph Resizable Master-Detail Split Pane & BenchHarness Blame Phase

ID: TASK-004
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-004, FR-005, FR-006, FR-007, BR-003, DR-002, NFR-002, NFR-003, NFR-004, OBS-001, OBS-002, DEC-002, DEC-003, DEC-004
Depends on: TASK-003
Parallel group: PG-002
Parallelization class: Parallel-coordinated
Primary engineer: lim
Agent role/runtime: Frontend Graph & Bench Builder (local Antigravity subagent / Codex)
Agent collaboration pattern: Independent builder
Agent execution size: Medium
Expected agent cycles: 2
Execution location: Local
Repository: `/Users/lim/workspace/code/unirain/wa-diff`
Base revision: `c0b23526e11407a1ba1de74bd376e2c34fe7415a`
Branch: `feat/ux-v3-task-004-commit-graph-split-and-bench`
Worktree: `../wa-diff-ux-v3-wt-004`
Expected write set: `src/features/graph/CommitGraphView.tsx`, `src/features/graph/CommitGraphCanvas.tsx`, `src/features/graph/GraphFilterBar.tsx`, `src/features/graph/CommitDetailPane.tsx`, `src/features/graph/graph.css`, `src/features/graph/graph.test.tsx`, `src/features/prototype/BenchHarness.tsx`
Protected files/surfaces: `docs/plans/wa-diff-ux-v3/intent.md`, `docs/plans/wa-diff-ux-v3/spec.md`, `docs/plans/wa-diff-ux-v3/plan.md`, `docs/plans/wa-diff-ux-v2/**`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `DiffRendererAdapterProps` (Blame props from `TASK-003`), `DiffBundle.commitMeta/oldRef/newRef` (`TASK-001`), `"bench:blame-payload"` event + `run_bench_scan` `"blame_bench"`/`"blame_ready"` handshake signals (`TASK-001`), `CommitGraphViewProps` (backward-compatible optional `onExpandWip?: () => void` until `TASK-005`)
Delegation level: D3
Monitoring level: M1
Supervision units: 1.0
Overnight-safe: Yes
Integration target/owner: `main` / `lim` (via Coordinator)
Human checkpoint: None (standard review on merge)

## Objective

Upgrade `CommitGraphView` into a resizable left-DAG / right-Commit-Detail master-detail split pane supporting read-only inspection of normal commits, merge commits, off-page/filtered-out commits (`commitMeta`), and WIP nodes with default-ON Diff Blame, and extend `BenchHarness.tsx` with the post-cold-start `NFR-002` Blame benchmark phase (`Split` + `wordWrap = true`).

## Execution Context

- Depends on `TASK-003` merged to `main` (which provides `DiffRendererAdapter` Blame props, `BlameDiffRenderer`, `CommitBlamePopover`, and `useBlameStore`), and `TASK-001` (which provides `DiffBundle.commitMeta/oldRef/newRef` and `run_bench_scan` `"blame_bench"` signal).
- Disjoint write set from `TASK-002` (`src/features/radar/*`), so `TASK-004` may overlap with `TASK-002` as soon as `TASK-003` integrates to `main` while staying within max `2` concurrent worktrees.
- Keep `CommitGraphViewProps` backward-compatible with untouched `src/App.tsx` (e.g., optional `onExpandWip?: () => void` wired in `TASK-005`, defaulting cleanly if omitted) so `main` stays `typecheck`-green before `TASK-005`.

## Implementation Boundary

- Must change:
  - `src/features/graph/CommitDetailPane.tsx` & `src/features/graph/graph.css`: Strict read-only right detail pane for `CommitGraphView`:
    - Top header: commit subject, expandable/scrollable multi-line `commitMeta.body` when non-empty, author name/email, timestamp, short SHA + `复制 SHA` (omitted on WIP), clickable parent SHA pills (each triggering in-place commit inspection), `回滚此提交 (Revert)…` (omitted on WIP), 1-click「展开到改动页」(`onExpandCommit` / `onExpandWip`), and detached off-window banner（「此提交不在当前提交图视图中」+「返回当前选中提交」and optional「清空筛选」when filters active) whenever the inspected SHA is outside loaded/filtered DAG `nodes`.
    - Middle scrollable changed-file list (status badge, path, `+ins/−del`, first file auto-selected).
    - Bottom read-only Diff preview toolbar (`Split`/`Unified`, `自动换行`, `显示空白符`, `折叠未改动上下文`, and direct `data-testid="commit-detail-blame-toggle"` defaulting to ON via `uiPrefs.commitDetailBlameEnabled`) + `DiffRendererAdapter` with `controls = false`, rendering partially-staged WIP `MM`/`AM`/`RM` files from `file.patchText`, and wiring `CommitBlamePopover`'s「查看此提交」to inspect that SHA directly in the right pane (including off-page SHAs!).
    - Zero Stage/Unstage, Discard, Commit form, inline CodeMirror editor, or annotation creation controls inside `CommitDetailPane`.
    - Load error state displaying redacted Chinese error via `formatAppErrorSummary` +「重试」without disturbing the left DAG (`OBS-001`).
  - `src/features/graph/CommitGraphView.tsx`, `CommitGraphCanvas.tsx`, `GraphFilterBar.tsx`: Replace single-column + top `graph-selected-summary` layout with horizontal master-detail split + pointer-draggable & keyboard-accessible (`ArrowLeft`/`ArrowRight`) vertical separator clamped by `BR-003` (`≥ 260 px` left / `≥ 360 px` right at `≥ 1280 px`; `≥ 240 px` / `≥ 320 px` at `1024×680`), persisting `graphSplitRatio` (`0.28..0.68`, default `0.45`). Refactor `CommitGraphCanvas.tsx`'s hardcoded `≥ 406 px` non-shrinking inline columns (`L439–505, 585–620`) into container-aware CSS classes in `graph.css` that progressively compact/hide secondary columns (`Date`, `Short SHA`, `Author`) below `440 px` / `340 px` down to `240 px` so lane SVG + commit subject remain readable with zero horizontal clipping (`NFR-003`, `AC-009`), and allow `GraphFilterBar.tsx` controls to wrap cleanly without horizontal overflow in narrow left panes. Single-click / `ArrowUp` / `ArrowDown` / `j` / `k` updates right pane in place with `80–120 ms` debounce + monotonic request token discarding superseded responses (`NFR-004`); double-click / `Enter` on commit or WIP expands to main `改动` workbench (`FR-004`). Preserve left DAG scroll position, 5-axis filter bar, and 200/page load-more pagination.
  - `src/features/graph/graph.test.tsx`: Expand unit & functional tests covering all Commit Graph split, off-page detached commit, parent navigation, WIP read-only boundary, Blame toggle default ON, async race cancellation, divider clamping, narrow-pane `CommitGraphCanvas` compaction, and error retry behaviors (net line delta `≥ 0`).
  - `src/features/prototype/BenchHarness.tsx`: Strictly AFTER `NFR-001` (`Blame OFF`) cold-start, incremental refresh, idle 500-line memory, and 2,000-line scroll finish and are recorded unchanged, listen to `"bench:blame-payload"` and invoke `run_bench_scan(..., signal: 'blame_bench')` to receive `blameFetch500RunsMs`/`blameFetch500P95Ms` + dual-side (`old`/`new`) Blame payloads for `bench_diff_500.ts` & `bench_diff_2000.ts`; mount `BlameDiffRenderer` under **`Split` + `wordWrap = true`** on `bench_diff_500.ts`, measure Rust `get_memory_footprint()` (`blameIdle500MemMb`), then call `run_bench_scan(..., signal: 'blame_ready')` so `run_30repo_bench.sh` independently runs `/usr/bin/footprint` CLI (`WA_DIFF_BENCH_BLAME_READY` / `WA_DIFF_BENCH_BLAME_ACK`); upon ack, mount `BlameDiffRenderer` on `bench_diff_2000.ts`, measure `blameScroll2000MaxFrameMs`, and emit the combined `NFR-001` + `NFR-002` JSON report fields (`OBS-002`).
- May change: Helper types/styles inside `src/features/graph/*`.
- Must not change: `src/App.tsx`, `src/features/radar/*`, `src/features/diff/*`, `src/components/diff/*`, `src-tauri/**`, or any protected file.

## Planned Steps

1. Open worktree `../wa-diff-ux-v3-wt-004` on `feat/ux-v3-task-004-commit-graph-split-and-bench` from `main` (post-`TASK-003`) and record `tickets.py branch`.
2. Implement `CommitDetailPane.tsx`, `graph.css`, and master-detail split wiring in `CommitGraphView.tsx` (including off-page `commitMeta` inspection, parent pills, WIP preview, divider clamping, and debounced monotonic fetches).
3. Extend `BenchHarness.tsx` with the strictly post-`NFR-001` `"blame_bench"` phase (`Split` + `wordWrap = true`).
4. Expand `graph.test.tsx` (net line delta `≥ 0`) and run all verification commands.
5. Record `tickets.py task TASK-004 --status Done`, commit cleanly with ticket events, and merge to `main`.

## Tests and Evals

- Test files to add/update: `src/features/graph/graph.test.tsx` (in Expected write set)
- Test layers & real/mock boundary: Unit + Functional (real React + Zustand + `CommitGraphView` + `CommitDetailPane` + `BlameDiffRenderer` in happy-dom; Tauri `invoke` mocked)
- Commands:
  - `bun test src/features/graph/graph.test.tsx` → 0 failed
  - `bun run typecheck && bun run lint && bun test src/` → 0 errors, 0 failed
- Required cases: Master-detail split mounts with persisted `graphSplitRatio` & keyboard/drag clamping (`BR-003`); single-click & `ArrowUp`/`ArrowDown`/`j`/`k` update right pane in place without losing left filter/scroll; rapid selection discards stale async responses (`NFR-004`); normal commit renders `commitMeta.body`, clickable parent pills, file list, `Revert…`, `复制 SHA`, and `commit-detail-blame-toggle` defaulting ON (`commitDetailBlameEnabled = true`); WIP node renders read-only uncommitted Diff without `Revert…` or `复制 SHA` and zero Stage/Discard/Commit/Edit/Annotation controls; clicking off-page parent SHA or Blame popover「查看此提交」renders detached right pane with off-window banner &「返回当前选中提交」; double-click / `Enter` /「展开到改动页」invokes expand callback for both commits and WIP; Commit Detail load failure shows sanitized Chinese error +「重试」.
- Deferred to Verifying (independent-test): Live macOS `BenchHarness` 5-run benchmark (`TASK-006`/`TASK-007`) and Playwright WebKit multi-resolution split/drag visual E2E (`TASK-005`/`TASK-007`).
- Pass thresholds: 100% tests pass, 0 type/lint errors, 0 leaked 9-family spec IDs, net test line delta `≥ 0`.

## Completion Evidence

Commit SHA on `feat/ux-v3-task-004-commit-graph-split-and-bench`, exact command outputs, `CommitGraphViewProps` handoff summary for `TASK-005`, and `tickets.py task TASK-004 --status Done` event.

## Stop Conditions

Pause and escalate if: `BenchHarness` `"blame_bench"` phase perturbs `NFR-001` cold-start/idle measurements; `CommitDetailPane` fails to align Blame rows on wrapped Split diffs; or `CommitGraphViewProps` breaks `src/App.tsx` compilation.

## Risks and Escalation

- Risk: Divider drag or keyboard resize jitter at `1024×680`. Mitigation: Enforce explicit `BR-003` pixel clamps and CSS `min-width` guards verified in `graph.test.tsx` and `TASK-005` visual checks. Escalate to Coordinator if `TASK-003` props need adjustment.

## Required Handoff

Return the standard agent execution report noting `CommitGraphViewProps` (`onExpandWip`) for `TASK-005` and exact `BenchHarness` Blame JSON keys for `TASK-006`.

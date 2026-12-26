# Task Plan: Workspace Registry, Default Editor Settings, Multi-Repo Radar Sidebar and All-Dirty Overview

ID: TASK-005
Status: BLOCKED
Parent: FEAT-001
Requirements: FR-001, FR-002, FR-003, FR-004, FR-009, FR-021, NFR-001, NFR-002
Depends on: GATE-001
Parallel group: PG-002
Parallelization class: Parallel-coordinated
Primary engineer: lim (delegated execution: Coordinating Agent)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Contract-first
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-005-radar-all-dirty
Worktree: ../wa-diff-wt-005
Expected write set: `src-tauri/src/workspace/mod.rs`, `src-tauri/src/workspace/registry.rs`, `src-tauri/src/commands/workspace.rs`, `src-tauri/tests/workspace_registry_integration.rs`, `src/features/radar/RadarSidebar.tsx`, `src/features/radar/WorkspaceSettingsModal.tsx`, `src/features/radar/AllDirtyAggregator.tsx`, `src/features/radar/radarStore.ts`, `src/features/radar/radar.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`
Delegation level: D3
Monitoring level: M1
Supervision units: 2
Overnight-safe: Yes
Integration target/owner: main / Coordinating Agent
Human checkpoint: None (paths revalidated at GATE-001 before promoting to READY FOR AGENT)

## Objective

Implement Workspace Registry management (`add`, `remove`, `relocate` with SQLite cascade, auto-discovery of repos and linked worktrees), Default External Editor configuration UI (`FR-021`, selecting from auto-detected host editors persisted in `ReviewStore`), live `FSEvents`-backed Radar state synchronization, the Multi-Repo × Worktree Radar Sidebar with filter pills and incremental search, and the **All Dirty Overview** cross-project file-tree aggregator sharing `scope_key = uncommitted`.

## Execution Context

- Runs in `PG-002` Lane A in parallel with `TASK-006` (`FEAT-002` Diff Viewer) after `GATE-001` passes and Coordinating Agent revalidates exact file paths.
- Consumes `ReviewStore` (`TASK-002`), `OsBridge` editor list (`TASK-002`), `GitExecutor` + `FsWatcher` (`TASK-003`), and `DiffRendererAdapter` (`TASK-004`).

## Implementation Boundary

- Must change: Fill out `workspace/registry.rs` and `commands/workspace.rs` (cached SQLite snapshot hydration on cold start + background root scan + live `worktree-changed` event streaming + `Missing on Disk` detection + transactional `Relocate` + non-local volume badge + preferred external editor preference getter/setter); build `RadarSidebar.tsx` grouping `Root -> Repository -> Linked Worktrees` with branch/detached-SHA, dirty count, `+ins/-del`, ahead/behind, notes/conflict/non-local badges, `All` / `Dirty Only` / `Ahead/Behind` / `Has Notes` / `Conflicts` filter chips, and incremental search; build `WorkspaceSettingsModal.tsx` (workspace roots CRUD + Default External Editor selector consuming `OsBridge` detected editors per `FR-021`) and `AllDirtyAggregator.tsx` aggregating dirty files across all (or filtered) repos/worktrees under canonical `scope_key = uncommitted`.
- May change: Normalized radar state slice inside `src/features/radar/*`.
- Must not change: `src-tauri/src/diff/**`, `src/features/diff/**` (peer lane `TASK-006`), or frozen shared manifests/contracts (`Cargo.toml`, `package.json`, `lib.rs`, `App.tsx`, `ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`).

## Planned Steps

1. Implement `src-tauri/src/workspace/registry.rs` and `src-tauri/src/commands/workspace.rs` connecting `ReviewStore`, `GitExecutor`, `OsBridge`, and `FsWatcher`.
2. Implement `src/features/radar/radarStore.ts`, `RadarSidebar.tsx`, `WorkspaceSettingsModal.tsx` (including Default External Editor selector `FR-021`), and `AllDirtyAggregator.tsx` with `@tanstack/react-virtual` list rendering for 30+ repos/worktrees.
3. Write Rust integration tests (`workspace_registry_integration.rs`) and frontend functional tests (`radar.test.tsx`).
4. Run 2–3 rounds of UI visual screenshot verification (`1440×900` and `1280×800`, light/dark, default/empty/dirty/missing/non-local/settings/overflow states) saving screenshots to `.codex/tickets/reviews/screenshots/wa-diff-v1-task005-*.png`.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/workspace_registry_integration.rs`, `src/features/radar/radar.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration` (real temp multi-repo + linked worktree discovery, real SQLite cache, `Relocate` cascade, and default-editor preference persistence; IPC stubbed cleanly only in unit React component tests)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test workspace_registry_integration && bun test src/features/radar/radar.test.tsx && bun run typecheck && bun run lint` → exit `0`, 0 failures
- Required cases: Root scan skips `node_modules`/ignored dirs and discovers linked worktrees; `Dirty Only`/`Ahead-Behind`/`Has Notes`/`Conflicts` filters and search match accurately; `Missing on Disk` supports `Relocate` preserving SQLite records; non-local volume shows manual-refresh badge; Default External Editor selector lists detected editors and persists selection (`FR-021`); All Dirty Overview groups changed files across ≥ 2 repos & ≥ 2 worktrees with `scope_key = uncommitted`
- Deferred to Verifying (independent-test): Full 30-repo cold-start E2E (`AC-001`) and live multi-repo refresh E2E (`AC-004`, `AC-017`)
- Pass thresholds: All Rust/TS tests green, 0 lint/type errors, and clean 2–3 round visual screenshots

## Completion Evidence

- Passing test logs, clean diff within `Expected write set`, and visual screenshots in `.codex/tickets/reviews/screenshots/wa-diff-v1-task005-*.png`.

## Stop Conditions

- Pause if IPC DTO fields require changes (coordinate contract bump with Coordinating Agent) or if All-Dirty rendering causes > 100 ms stalls on the 30-repo fixture.

## Risks and Escalation

- Risk: Excessive React re-renders during rapid external `FSEvents` bursts. Mitigation: Normalize per-worktree selectors in `radarStore.ts` so only the changed worktree row re-renders; escalate persistent perf regressions to Coordinating Agent.

## Required Handoff

Return the agent execution report to the Coordinating Agent for integration into `main` (first in `PG-002` merge order).

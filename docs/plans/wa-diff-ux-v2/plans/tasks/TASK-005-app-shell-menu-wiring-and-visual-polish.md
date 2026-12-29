# Task Plan: Unified 3-Column App Shell, Native Menu & Drag-Drop Wiring, CSS Polish & Multi-Res Visual Loop

ID: TASK-005
Status: BLOCKED
Parent: IMPR-001
Requirements: FR-001, FR-002, FR-003, FR-004, FR-006, FR-007, FR-008, FR-009, IR-002, IR-003, NFR-004, OBS-001, DEC-001, DEC-004, DEC-005
Depends on: TASK-002, TASK-003, TASK-004
Parallel group: None
Parallelization class: Integration-bound
Primary engineer: lim (AI delegate: Coordinating Agent)
Agent role/runtime: Frontend Shell & Visual Systems Builder (local subagent)
Agent collaboration pattern: Builder-verifier
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: ecd820df5d7b8c58b3e0b9d5e6755c5fd38b43bd
Branch: feat/ux-task-005-app-shell-and-polish
Worktree: ../wa-diff-ux-wt-005
Expected write set: `src/App.tsx`, `src/App.test.tsx`, `src/index.css`, `src/main.tsx`
Protected files/surfaces: `docs/plans/wa-diff-ux-v2/intent.md`, `docs/plans/wa-diff-ux-v2/spec.md`, `docs/plans/wa-diff-ux-v2/plan.md`, `docs/plans/wa-diff-v1/**`, `src-tauri/src/store/migrations.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `.agents/**`, `.codex/**`
Shared contracts: `src/types/ipc.ts`, `src/types/slots.ts`, `src/i18n/zhCN.ts`, `src/utils/uiPrefs.ts`
Delegation level: D2
Monitoring level: M1
Supervision units: 3
Overnight-safe: No
Integration target/owner: main / Coordinating Agent (GATE-002)
Human checkpoint: None unless geometry or spec-ID audit exposes a cross-module blocker

## Objective

Assemble all refactored feature components into the calm, native-feeling macOS 3-column `App.tsx` shell (removing the cluttered global topbar, `.app-bottom-dock`, and production `Bench`/`Diagnostics` buttons while keeping `?mode=prototype` intact for `WA_DIFF_BENCH_ROOT`), wire native macOS `app-menu-action`, `workspace-drag-state`, `workspace-drop-intake`, and single-owner keyboard shortcuts, refine `src/index.css` light/dark visual polish, and execute a full 2–3 round visual audit across `1024×680`, `1280×800`, and `1440×900`.

## Execution Context

- Runs sequentially after `TASK-002`, `TASK-003`, and `TASK-004` are all integrated onto `main`.
- Replaces `src/App.tsx`'s legacy 4-row grid (`44px` topbar + `.app-bottom-dock`) with the unified macOS shell: full-window onboarding when 0 repos exist; otherwise Sidebar (`244px`) + Main Column (single-row context-adaptive topbar + in-flow Conflict Banner + Workbench content) + optional docked exclusive Right Notes Drawer (`310px`), plus non-blocking `IntakeConfirmSheet`, `PreferencesModal`, and `GitOpsOverlays` confirmation modal host.

## Implementation Boundary

- Must change:
  - Rewrite `src/App.tsx`:
    - Preserve `?mode=prototype` → `BenchHarness` startup route strictly for `WA_DIFF_BENCH_ROOT` automated benchmarks (`FR-007`), with zero `Bench` or `Diagnostics` buttons anywhere in production UI.
    - When `roots.length === 0 && repoIds.length === 0` (after initial load), render full-window `OnboardingEmptyState` + `IntakeConfirmSheet` + `PreferencesModal` (zero sidebar clutter, zero empty diff toolbar).
    - Default launch view when repos exist: `all_dirty` (`待审改动收件箱`), never duplicated in the topbar.
    - Wire Tauri event listeners: `workspace-drag-state` (full-window translucent drop highlight overlay), `workspace-drop-intake` (auto-focus newly added repo or open `IntakeConfirmSheet`), and `app-menu-action` (`open_intake`, `open_preferences`, `open_diagnostics`, `refresh_workspace`, `focus_inbox`, `browse_repo_files`, `toggle_notes`, `create_annotation` with `!isEditableTarget(document.activeElement)` guard per approval condition #1).
    - Wire non-Tauri (`!isTauriRuntime()`) fallback `keydown` listener for `⌘O`, `⌘,`, `⌘R`, `⌘1`, `⌘P`, `⌘⇧N`, `⌘⌥D` so Playwright/browser sessions work identically without double-firing in Tauri (`FR-008`).
    - Host single-row `WorkbenchTopbar` cleanly at the top of the main column across `diff`/`graph`/`files` modes (passing `hideInternalTopbar` to `DiffWorkbench`) and hoist `ConflictBanner` in-flow directly below the topbar above the active workbench canvas (passing `hideConflictBanner` to `GitOpsOverlays`), removing the legacy `CommitDrawer` dock and `.app-bottom-dock` completely.
    - Render `NotesDrawer` as a docked flex sibling (never overlapping Diff cards).
  - Refine `src/index.css` with calm macOS light & dark surface hierarchy, restrained hairlines, responsive flex/grid rules for `1024×680`, `1280×800`, and `1440×900`, `BR-002` embedded Commit box height constraints, and clean popover/modal animations.
  - Add `src/App.test.tsx` verifying empty-to-loaded transitions, default Inbox launch, single-owner shortcut dispatch (`⌘O`/`⌘,`/`⌘⌥D`/`⌘1`/`⌘P`/`⌘⇧N`/`⌘⇧A` no double-fire), `?mode=prototype` preservation, zero `Bench`/`Diagnostics` topbar entries, and zero 9-family spec-ID leaks.
- May change: `src/main.tsx` only if needed for root Chinese `document.documentElement.lang = 'zh-CN'` or error-boundary wiring.
- Must not change: Any Rust file or protected config/plan file; if a minor prop adjustment inside `src/features/*` is unexpectedly discovered, stop and document before expanding scope.

## Planned Steps

1. Rewrite `src/App.tsx` to assemble the 3-column workbench, full-window onboarding, drag-drop overlay, native `app-menu-action` listener, and non-Tauri shortcut fallback.
2. Update `src/index.css` and `src/main.tsx` for calm macOS light/dark visual polish and strict `1024×680`/`1280×800`/`1440×900` geometry.
3. Author `src/App.test.tsx` and run full frontend checks (`bun run typecheck && bun run lint && bun test src/ && bun run test:functional && bun run build`).
4. Run repository-wide 9-family spec-ID & `scope: uncommitted` grep across `src/**/*.tsx` confirming 0 user-facing leaks.
5. Execute 2–3 round Playwright WebKit visual inspection across all 6 UX states at `1024×680`, `1280×800`, and `1440×900` (light & dark), saving screenshots to `.codex/tickets/reviews/screenshots/wa-diff-ux-v2-task005-*.png` and tuning spacing/overflow until spotless.
6. Commit with `task` event for `GATE-002`.

## Tests and Evals

- Test files to add/update: `src/App.test.tsx`
- Test layers & real/mock boundary: `Functional` + inner-loop `E2E` visual check; real assembled `App` root component with real Zustand stores and mocked typed Tauri IPC/events; never mock away layout routing, menu-action handlers, or `isEditableTarget` guards.
- Commands: `bun run typecheck && bun run lint && bun test src/ && bun run test:functional && bun run build` → exit `0`, 0 errors/failures, clean Vite production bundle, 0 leaked 9-family spec IDs in rendered JSX/tooltips.
- Required cases: Zero-repo renders onboarding without sidebar/diff toolbar; populated workspace launches into Inbox; `app-menu-action` routes all 8 actions cleanly (`⌘⇧A` ignored when input/CodeMirror focused, no double-fire in Tauri); `?mode=prototype` mounts `BenchHarness` while default mode has 0 `Bench`/`Diagnostics` topbar buttons; `workspace-drag-state` toggles drop overlay; `workspace-drop-intake` commits single repo or opens `IntakeConfirmSheet`; zero `.app-bottom-dock` or floating `git-ops-toolbar` mounted; 3-viewport light/dark visual checks confirm zero overlap & `≥ 5` visible file rows above Commit box.
- Deferred to Verifying (independent-test): Full black-box Playwright WebKit `tests/outer-loop/e2e/wa-diff-ac.spec.ts` suite (`TASK-007`).
- Pass thresholds: Full frontend test/lint/typecheck/build suite green, 0 spec-ID leaks, 3-viewport light/dark screenshots verified clean.

## Completion Evidence

Commit SHA on `feat/ux-task-005-app-shell-and-polish`, full test/lint/build/grep outputs, local screenshot gallery paths under `.codex/tickets/reviews/screenshots/`, and structured execution report.

## Stop Conditions

- Horizontal overflow or panel collision at `1024×680` that cannot be resolved cleanly within `App.tsx` & `index.css`.
- Any `src/features/*` component failing integration with `App.tsx` (escalate to Coordinating Agent rather than silently editing files outside write set).

## Risks and Escalation

- **Risk**: `1024×680` with Sidebar (`244px`) + File Pane (`248px`) + Right Notes Drawer (`310px`) open simultaneously leaving only ~`222px` for Diff canvas. **Mitigation**: At narrow viewports (`≤ 1180px`), auto-collapse either Sidebar or File Tree smoothly (with 1-click expand toggle) when the right Notes Drawer opens so the Diff canvas stays readable with zero horizontal clipping (`NFR-004`). **Escalation**: Coordinating Agent.

## Required Handoff

Return the standard agent execution report to Coordinating Agent for `GATE-002` verification and merge to `main`.

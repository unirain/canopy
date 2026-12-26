# Task Plan: Safe Destructive, Remote, Branch/Worktree, Conflict and External Handoff Operations

ID: TASK-009
Status: BLOCKED
Parent: FEAT-006
Requirements: FR-016, FR-017, FR-018, FR-019, FR-020, FR-021, BR-001, BR-002, BR-003, BR-004, IR-001, IR-002, IR-004, IR-005, NFR-005, OBS-003
Depends on: TASK-008
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (delegated execution: Coordinating Agent under Proposed Governance Exception)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Sequential high-risk
Agent execution size: Large
Expected agent cycles: 3-4
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-009-git-ops-safety
Worktree: ../wa-diff-wt-009
Expected write set: `src-tauri/src/git/ops.rs`, `src-tauri/src/git/remote.rs`, `src-tauri/src/git/branch_worktree.rs`, `src-tauri/src/git/conflicts.rs`, `src-tauri/src/git/commit.rs`, `src-tauri/src/commands/git_ops.rs`, `src-tauri/tests/git_ops_safety_integration.rs`, `src/features/commit-drawer/CommitDrawer.tsx`, `src/features/git-ops/GitOpsOverlays.tsx`, `src/features/git-ops/ConfirmModals.tsx`, `src/features/git-ops/ConflictBanner.tsx`, `src/features/git-ops/StashPanel.tsx`, `src/features/git-ops/BranchWorktreeControls.tsx`, `src/features/git-ops/ExternalOpenMenu.tsx`, `src/features/git-ops/gitOps.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src-tauri/src/git/executor.rs`, `src-tauri/src/os/trash.rs`, `src-tauri/src/os/editors.rs`
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: Proposed Governance Exception (delegated to Coordinating Agent M2 verification gate; escalates immediately to lim on any safety/conflict defect, spec drift, or >300 MB regression — explicitly ratified or tightened by lim at Plan Human Approval)

## Objective

Implement and rigorously test all high-risk local Git operations, HIL confirmation modals, `pre-push` hook rejection & `AUTH_REQUIRED`/`INDEX_LOCKED` diagnostic hint UX (`FR-020`, `OBS-003`), conflict state transitions, and external editor handoff: tracked file/hunk Discard (preserving staged index hunks), untracked file/directory Discard to macOS Trash, confirmed `git revert`, Stash save/apply/pop/confirmed-drop, Fetch/Pull/Push + strong-confirmed `--force-with-lease` (strictly banning bare `--force`), Branch CRUD, Worktree CRUD (intercepting dirty/unmerged worktrees with strong-confirmed `--force` and forbidding main worktree deletion), linked-worktree conflict detection/completion/abort (including non-destructive Stash conflict semantics per `spec.md` approval condition #3), and External IDE/Finder/Terminal open at file+line using the configured default editor (`FR-021`, `IR-004`).

## Execution Context

- Sequential high-risk task running after `TASK-008` integrates on `main`; completes `PHASE-002` and feeds `GATE-002` (reusing pre-wired `src-tauri/src/git/mod.rs` and `src/features/git-ops/GitOpsOverlays.tsx` from `TASK-001`).
- Must strictly enforce `BR-001`–`BR-004`, `spec.md` HIL matrix, and `spec.md` approval conditions #1, #3, and #4.

## Implementation Boundary

- Must change: Build `git/ops.rs` (tracked hunk discard via `git apply --reverse --unidiff-zero`, tracked whole-file unstaged discard via `git restore --worktree --`, untracked file/dir discard via `OsBridge::trash`, `git revert`, Stash save/apply/pop/drop); build `git/remote.rs` (Fetch/Pull/Push/cancellable network ops using `EnvResolver`, `--force-with-lease` only, static assertion & runtime guard forbidding bare `--force`, full `pre-push` hook stderr preservation per `FR-020`, and structured `AUTH_REQUIRED` payload carrying `EnvResolver` diagnostic hints per `OBS-003`); build `git/branch_worktree.rs` (Branch create/switch/delete; Worktree create/switch/open/delete classifying dirty/untracked/unpushed/unmerged state, blocking main worktree deletion, intercepting dirty deletion unless strong-confirmation token supplied); build `git/conflicts.rs` (detecting unmerged `u` entries + `git rev-parse --git-path MERGE_HEAD` / `REVERT_HEAD`, distinguishing Merge/Revert conflicts vs Stash apply/pop conflicts where destructive Abort is disabled and resolving unmerged paths returns to normal dirty state with popped stash preserved, while resolved Merge/Revert transitions to `Ready to Complete Merge / Revert` pre-filling `MERGE_MSG`); build `GitOpsOverlays.tsx`, `ConfirmModals.tsx`, `ConflictBanner.tsx`, `StashPanel.tsx`, `BranchWorktreeControls.tsx`, and `ExternalOpenMenu.tsx` (consuming configured default editor from `TASK-005` + `OsBridge`).
- May change: Confirmation dialog components and Git action menus inside `src/features/git-ops/*`.
- Must not change: `src-tauri/src/store/**`, `src-tauri/src/review/**`, `src-tauri/src/git/mod.rs`, or frozen manifests/contracts; never implement built-in `Merge`/`Rebase`/`Cherry-pick` or bare `--force`.

## Planned Steps

1. Implement `git/ops.rs`, `git/remote.rs` (incl. `pre-push` hook & `AUTH_REQUIRED` hints), `git/branch_worktree.rs`, `git/conflicts.rs`, and `commands/git_ops.rs` enforcing every `BR-001`–`BR-004` invariant and per-common-git-dir write locking.
2. Implement `GitOpsOverlays.tsx`, `ConfirmModals.tsx` (normal confirmation vs strong confirmation with impact summary, plus `INDEX_LOCKED` / `AUTH_REQUIRED` inline diagnostic hint panels per `OBS-003`), `ConflictBanner.tsx` (conflict list, External IDE/Terminal handoff, Abort only for Merge/Revert, Complete Merge/Revert action when unmerged clears), `StashPanel.tsx`, `BranchWorktreeControls.tsx`, and `ExternalOpenMenu.tsx`.
3. Write comprehensive real-Git + bare-remote + rejecting `pre-push` hook + linked-worktree integration/regression tests (`git_ops_safety_integration.rs`) and UI HIL modal tests (`gitOps.test.tsx`).
4. Run 2–3 rounds of UI visual screenshot checks (`1440×900` & `1280×800`, light/dark, strong confirmation dialogs, conflict banner, `AUTH_REQUIRED`/`INDEX_LOCKED` hints, Stash & Worktree panels) saved under `.codex/tickets/reviews/screenshots/wa-diff-v1-task009-*.png`.
5. Run 30-repo `phys_footprint` spot-check (`≤ 300 MB`) to verify `GATE-002` readiness.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/git_ops_safety_integration.rs`, `src/features/git-ops/gitOps.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration`, `Regression` (real temp Git repos, linked worktrees, local bare remotes, real rejecting `pre-push` hook, real Apple Git CLI, real Trash guard; external IDE launch argv verified via launcher command builder)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test git_ops_safety_integration && bun test src/features/git-ops/gitOps.test.tsx && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && bun run typecheck` → exit `0`, 0 failures, 0 warnings
- Required cases: Tracked hunk & file discard preserves already-staged hunks; untracked file & directory discard moves to macOS Trash and aborts if Trash fails; `git revert` & Stash save/apply/pop/drop succeed; `--force-with-lease` succeeds against local bare remote while bare `--force` is rejected by code/assertion; rejecting `pre-push` hook returns `HOOK_REJECTED` with full stderr while keeping local commits untouched (`FR-020`); `AUTH_REQUIRED` and `INDEX_LOCKED` return actionable `OBS-003` hints; dirty linked worktree deletion returns `DIRTY_WORKTREE_BLOCKED` without strong confirmation and main worktree delete is always denied; linked-worktree `Pull`/`revert` conflicts resolve via `--git-path MERGE_HEAD`/`REVERT_HEAD` and transition to `Ready to Complete Merge / Revert` after unmerged paths clear; `Stash pop` conflict disables Abort, preserves stash entry, and returns to normal dirty state after unmerged paths clear; `git fsck --no-progress` clean on all repos
- Deferred to Verifying (independent-test): Full black-box `AC-006`, `AC-007`, `AC-008`, `AC-009`, `AC-013`, `AC-019` verification and standalone Finder `.app` SSH/Keychain push check
- Pass thresholds: 100% pass on all safety/conflict/remote tests, 0 clippy warnings, clean visual screenshots, and 30-repo `phys_footprint` ≤ 300 MB

## Completion Evidence

- Passing safety test suite, verified `git fsck` cleanliness across all test repos, 30-repo `phys_footprint` spot-check, and screenshots under `.codex/tickets/reviews/screenshots/wa-diff-v1-task009-*.png`.

## Stop Conditions

- Pause immediately and escalate to `lim` if any destructive operation risks silent data loss, if bare `--force` could ever be invoked, or if `phys_footprint` spot-check breaches 300 MB.

## Risks and Escalation

- Risk: Partial-stage hunk discard or dirty worktree classification edge cases (unpushed commits with no upstream). Mitigation: Treat branches with no upstream and unmerged commits vs default branch as unpushed/unmerged dirty; verify all cases with real temp repos.

## Required Handoff

Return the agent execution report to the Coordinating Agent to integrate onto `main`, clear `GATE-002`, and revalidate `PHASE-003` task write sets.

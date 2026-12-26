# Task Plan: On-Demand CodeMirror 6 Inline Diff Editing and O_NOFOLLOW Save Guard

ID: TASK-012
Status: BLOCKED
Parent: FEAT-009
Requirements: FR-026, FR-027, BR-001, BR-005, SEC-002, DEC-005
Depends on: TASK-011
Parallel group: None
Parallelization class: Sequential
Primary engineer: lim (delegated execution: Coordinating Agent under Proposed Governance Exception)
Agent role/runtime: Builder (Local subagent)
Agent collaboration pattern: Sequential high-risk
Agent execution size: Medium
Expected agent cycles: 2-3
Execution location: Local
Repository: /Users/lim/workspace/code/unirain/wa-diff
Base revision: d068f4ee0120c7e78fe66d4ac4bec57a19c3cbd1
Branch: feat/task-012-inline-edit
Worktree: ../wa-diff-wt-012
Expected write set: `src-tauri/src/edit/mod.rs`, `src-tauri/src/edit/save_guard.rs`, `src-tauri/src/commands/edit.rs`, `src-tauri/tests/inline_edit_safety_integration.rs`, `src/features/inline-edit/InlineEditSlot.tsx`, `src/features/inline-edit/InlineCodeMirror.tsx`, `src/features/inline-edit/EditConflictModal.tsx`, `src/features/inline-edit/UnsavedDraftGuard.tsx`, `src/features/inline-edit/inlineEdit.test.tsx`
Protected files/surfaces: `docs/plans/wa-diff-v1/intent.md`, `docs/plans/wa-diff-v1/spec.md`, `docs/plans/wa-diff-v1/plan.md`, `.agents/**`, `.codex/**`
Shared contracts: `src-tauri/src/ipc/types.rs`, `src/types/ipc.ts`, `src/types/slots.ts`, `src-tauri/src/git/executor.rs`
Delegation level: D2
Monitoring level: M2
Supervision units: 4
Overnight-safe: No
Integration target/owner: main / Coordinating Agent
Human checkpoint: Proposed Governance Exception (delegated to Coordinating Agent M2 verification gate; escalates immediately to lim on any save/race defect, stray temp-file hit, spec drift, or >300 MB regression — explicitly ratified or tightened by lim at Plan Human Approval)

## Objective

Implement safe on-demand `CodeMirror 6` inline code editing inside `Uncommitted` and `All Dirty Overview` Diff views via pre-wired `InlineEditSlot.tsx` (preserving left read-only reference pane in Split view, single-pane with Preview Diff toggle in Unified view, partially-staged working-tree notice, unsaved-draft navigation/quit guard, non-LFS/non-symlink/non-UTF-8 read-only guards, and CRLF preservation per `spec.md` approval condition #4) backed by Rust `O_NOFOLLOW` `(dev, ino, mtime_ns, byte_size, content_sha256)` verified zero-temp-file in-place saves (`BR-005`) and external-edit conflict resolution prompts (`FR-027`).

## Execution Context

- Sequential high-risk task running after `TASK-011` integrates on `main`; completes `PHASE-003` and feeds `GATE-003` (reusing pre-wired `src/features/inline-edit/InlineEditSlot.tsx` and `src-tauri/src/commands/edit.rs` stubs from `TASK-001`).
- Enforces `DEC-005`, `FR-026`, `FR-027`, `BR-001`, `BR-005`, `SEC-002`, and `spec.md` approval condition #4 (non-LFS, non-UTF-8 read-only, CRLF line-ending preservation).

## Implementation Boundary

- Must change: Build `edit/save_guard.rs` and `commands/edit.rs` (eligibility check rejecting symlinks with `SYMLINK_READ_ONLY`, binary, Git LFS pointers, files > 2 MB, and non-UTF-8 files as read-only; detecting original LF vs CRLF line endings; opening with `O_NOFOLLOW` under per-common-git-dir write mutex; reading/verifying `(dev, ino, mtime_ns, byte_size, content_sha256)` on open fd; blocking with `EXTERNAL_EDIT_CONFLICT` if mismatched; performing safe in-place write `seek(0)` + write preserving original CRLF/LF + `ftruncate` + `fsync` creating zero temp files in target repo; supporting explicit strong-confirmed overwrite mode); build `InlineEditSlot.tsx`, `InlineCodeMirror.tsx` (lazy dynamic-import `CodeMirror 6` with Split left-pane reference + right editor vs Unified single-pane + Preview Diff toggle, partially-staged banner, `Cmd+S`/`Esc`), `EditConflictModal.tsx` (`Keep External / Reload Disk`, `Copy My Draft to Clipboard`, `Overwrite Disk (Strong Confirmation)`), and `UnsavedDraftGuard.tsx` (prompting `Save`, `Discard Draft`, `Cancel` on file/scope/repo switch or window close).
- May change: Inline editing UI wrappers inside `src/features/inline-edit/*`.
- Must not change: `src-tauri/src/store/**`, `src-tauri/src/git/ops.rs`, `DiffWorkbench.tsx`, or frozen manifests/contracts; never write temp swap files inside target repositories (`BR-005`).

## Planned Steps

1. Implement `src-tauri/src/edit/save_guard.rs` and `src-tauri/src/commands/edit.rs` with `O_NOFOLLOW`, full `(dev, ino, mtime_ns, byte_size, content_sha256)` fd verification, non-LFS/non-UTF-8/symlink guards, CRLF preservation, and zero-temp-file in-place `ftruncate` + `fsync`.
2. Implement `InlineEditSlot.tsx`, `InlineCodeMirror.tsx` (lazy chunk-split dynamic import), `EditConflictModal.tsx`, and `UnsavedDraftGuard.tsx`.
3. Write thorough safety & regression tests (`inline_edit_safety_integration.rs`, `inlineEdit.test.tsx`) proving conflict blocking, zero stray temp files, symlink rejection, CRLF preservation, non-LFS & non-UTF-8 read-only guards, and unsaved draft prompting.
4. Run 2–3 rounds of UI visual screenshot checks (`1440×900` & `1280×800`, light/dark, Split edit, Unified edit, partially-staged banner, conflict modal, unsaved draft guard) saved under `.codex/tickets/reviews/screenshots/wa-diff-v1-task012-*.png`.
5. Re-run 30-repo benchmark (`scripts/bench/run_30repo_bench.sh --runs 5`) and full test suite to verify `GATE-003` readiness.

## Tests and Evals

- Test files to add/update: `src-tauri/tests/inline_edit_safety_integration.rs`, `src/features/inline-edit/inlineEdit.test.tsx`
- Test layers & real/mock boundary: `Unit`, `Functional`, `Integration`, `Regression` (real temp APFS Git repos, real `O_NOFOLLOW` fd writes, real external concurrent file edits/replacements/symlink swaps, real CRLF & invalid UTF-8 files; React tests verify Split/Unified layout, unsaved guard, and conflict modal flows)
- Commands: `cargo test --manifest-path src-tauri/Cargo.toml --test inline_edit_safety_integration && bun test src/features/inline-edit/inlineEdit.test.tsx && cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && bun run typecheck` → exit `0`, 0 failures, 0 warnings
- Required cases: Clean save updates file, preserves POSIX mode & CRLF endings, refreshes diff, and leaves zero stray/temp files in repo directory (`BR-005`); external content modification or inode replacement blocks save with `EXTERNAL_EDIT_CONFLICT` (`AC-012`); symlink target returns `SYMLINK_READ_ONLY`; LFS pointer and non-UTF-8 files are marked read-only; Split view retains left read-only pane while Unified swaps with Preview Diff toggle; partially-staged file shows working-tree banner; unsaved draft prompts on navigation/quit; `git fsck --no-progress` passes
- Deferred to Verifying (independent-test): Full black-box concurrent external-agent edit E2E (`AC-012`, `AC-014`)
- Pass thresholds: 100% pass on all safety/regression tests, 0 clippy warnings, clean visual screenshots, and `GATE-003` benchmark pass (≤ 2.0 s, ≤ 300 MB `phys_footprint`)

## Completion Evidence

- Passing safety test suite, verified zero stray files in temp repos, updated 30-repo benchmark output, and screenshots under `.codex/tickets/reviews/screenshots/wa-diff-v1-task012-*.png`.

## Stop Conditions

- Pause immediately if `O_NOFOLLOW` save exhibits any race or leaves any temp file inside target repo, or if adding `CodeMirror 6` pushes idle `phys_footprint` > 300 MB (ensure `CodeMirror 6` is dynamically imported/chunk-split and unmounted cleanly when leaving edit mode).

## Risks and Escalation

- Risk: `CodeMirror 6` bundle inflating WebKit idle memory even when no file is being edited. Mitigation: Lazy dynamic `import()` mounted strictly on user click of Edit and disposed on save/cancel; measure idle `phys_footprint` before/after edit toggle.

## Required Handoff

Return the agent execution report to the Coordinating Agent to integrate onto `main`, clear `GATE-003`, and unlock `TASK-013` (release packaging & rollout prep).

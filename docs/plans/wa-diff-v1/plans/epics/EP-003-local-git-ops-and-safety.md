# Epic Plan: Daily Local Git Operations, Conflicts and Hook Safety

ID: EP-003
Status: Draft
Parent phase: PHASE-002
Requirements: FR-015, FR-016, FR-017, FR-018, FR-019, FR-020, FR-021, BR-001, BR-002, BR-003, BR-004, IR-001, IR-002, IR-004, IR-005, OBS-002, OBS-003, DEC-002, DEC-003, DEC-006
Depends on: EP-001
Unlocks: GATE-002, EP-004
Owner: lim (delegated execution: Coordinating Agent)
Parallel group: PG-003

## Outcome

Replace GitHub Desktop's daily Git write loop safely inside a collapsible drawer and guarded confirmation flows—delivering granular staging, Commit/Amend with pushed-`HEAD` warning, Hook rejection draft preservation (`pre-commit`, `commit-msg`, and `pre-push`), Diagnostics Drawer with `OBS-003` lock/env diagnostic hints, Discard/Trash, `git revert`, Stash, Fetch/Pull/Push + strong-confirmed `--force-with-lease`, Branch/Worktree CRUD with dirty-worktree interception, linked-worktree conflict handling (including non-destructive Stash conflict semantics), and external IDE/Finder/Terminal handoff.

## Feature Map

### FEAT-005 — Collapsible Staging/Commit Drawer, Hook Guard and Diagnostics Drawer

- **Requirements**: `FR-015`, `FR-020`, `OBS-002`, `OBS-003`, `IR-001`.
- **Demonstrable outcome**: Collapsible drawer stays hidden during pure review; expands for file/hunk/line Stage & Unstage (`git apply --cached --unidiff-zero` and `git apply --cached --reverse --unidiff-zero`, `git restore --staged --` with unborn-`HEAD` `git rm --cached --` fallback), Commit, and Amend (explicit rewrite warning if `HEAD` is pushed to upstream); Hook rejection displays full stderr/stdout in Diagnostics Drawer while preserving staged hunks and commit draft intact; Diagnostics Drawer shows live Git command log, responsible-PID summed `phys_footprint`, and actionable `OBS-003` diagnostic hints (`index.lock` path + `EnvResolver` `PATH`/`SSH_AUTH_SOCK` status).
- **Task**: `TASK-008`.

### FEAT-006 — Safe Destructive, Remote, Branch/Worktree, Conflict and External Handoff Operations

- **Requirements**: `FR-016`, `FR-017`, `FR-018`, `FR-019`, `FR-020`, `FR-021`, `BR-001`, `BR-002`, `BR-003`, `BR-004`, `IR-002`, `IR-004`, `IR-005`, `OBS-003`.
- **Demonstrable outcome**: Confirmed tracked Discard (hunk via reverse patch / file via `git restore --worktree --` clarifying staged hunks stay intact), confirmed untracked file/directory Discard to macOS Trash (`lstat` + parent `realpath` symlink guard, abort on failure), confirmed `git revert`, Stash save/apply/pop/confirmed-drop, Fetch/Pull/Push (preserving local commits and showing full stderr on `pre-push` hook rejections per `FR-020`, and surfacing actionable `PATH`/`SSH_AUTH_SOCK` hints on `AUTH_REQUIRED` per `OBS-003`) + strong-confirmed `--force-with-lease` (never bare `--force`), Branch CRUD, Worktree CRUD (dirty worktree intercepted by default with strong-confirmed `--force`, main worktree protected), conflict detection via `git rev-parse --git-path MERGE_HEAD/REVERT_HEAD` + external handoff + confirmed Abort (disabled for Stash conflicts per `spec.md` approval condition #3; resolving Stash conflict returns to normal dirty state; resolving Merge/Revert conflicts transitions to `Ready to Complete Merge / Revert`), and one-click external IDE/Finder/Terminal open at file+line (`~/Applications`/`/Applications`/`/System/Applications`/Launch Services).
- **Task**: `TASK-009`.

## Shared Contracts and Sequencing

- `TASK-008` runs in `PG-003` (Lane B, parallel with `TASK-007`); `TASK-009` (high-risk destructive/remote/conflict operations) runs sequentially after `TASK-008` integrates so it builds directly on the verified Commit/Diagnostics/HIL confirmation layer before `GATE-002`.

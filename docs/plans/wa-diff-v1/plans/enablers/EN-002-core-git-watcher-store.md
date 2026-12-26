# Enabler Plan: Core Local Data Store, Env/OS Bridge, Git Executor and FSEvents Watcher

ID: EN-002
Status: Draft
Parent phase: PHASE-001
Requirements: DEC-002, DEC-003, DEC-004, DEC-006, DR-001, DR-002, DR-003, DR-004, DR-005, IR-001, IR-002, IR-003, IR-004, IR-005, SEC-001, SEC-002, SEC-003, SEC-005, FR-009, NFR-005
Depends on: EN-001
Unlocks: EN-003, EP-001, EP-002, EP-003, EP-004
Owner: Coordinating Agent (lim owner)
Parallel group: PG-001

## Outcome

Build and verify the core local Rust backend services behind frozen IPC boundaries: SQLite WAL `ReviewStore`, allowlisted login-shell `EnvResolver`, `OsBridge` (macOS Launch Services/`~/Applications` editor detection, Trash w/ `lstat` symlink parent check, Clipboard), `GitExecutor` (`GIT_OPTIONAL_LOCKS=0` bounded read pool ≤ 8 + per-common-git-dir write mutex + `git rev-parse --git-path` + `-z` parsing + unborn-`HEAD` handling), and local-APFS `FsWatcher` (250 ms debounce, ignore filter, overflow rescan, non-local volume manual-refresh downgrade).

## Current-System Evidence

- Depends on `EN-001` (`TASK-001`) frozen IPC contracts and Cargo workspace.
- Verified host facts (`spec.md` Round 2): `iTerm.app` resides at `/Users/lim/Applications/iTerm.app`, `Terminal.app` at `/System/Applications/Utilities/Terminal.app`, `Finder.app` at `/System/Library/CoreServices/Finder.app`; `/bin/zsh -l -c '/usr/bin/env -0 >/dev/null'` executes cleanly in ~0.01 s; Apple Git `2.50.1` supports `--end-of-options` and `status --porcelain=v2 -z`.

## Produced Contracts and Boundaries

- `ReviewStore` (`src-tauri/src/store/*`): SQLite WAL DB at `~/Library/Application Support/wa-diff/wa-diff.db` (`0600`), pre-migration backups (latest 5), transactional `Relocate` cascade, canonical `scope_key` & `diff_sha256` storage, housekeeping preserving `open`/`outdated` annotations.
- `EnvResolver` (`src-tauri/src/env/*`): 3 s bounded startup probe capturing only allowlisted vars (`PATH`, `SSH_AUTH_SOCK`, `GNUPGHOME`, `GIT_SSH_COMMAND`, `LANG`, `LC_*`, `HOME`, `TMPDIR`).
- `OsBridge` (`src-tauri/src/os/*`): Launch Services + `/Applications` + `~/Applications` + `/System/Applications` editor detection (`spec.md` approval condition #1), Trash with `lstat` + parent `realpath` symlink check (`BR-003`/`SEC-002`), clipboard copy, and APFS locality check (`statfs`).
- `GitExecutor` (`src-tauri/src/git/*`): argv-only `git` CLI invocation (`SEC-005`), `GIT_OPTIONAL_LOCKS=0` read pool (≤ 8), `CanonicalCommonGitDir` write `AsyncMutex`, `git rev-parse --git-path` state/lock lookup, lock retry (300 ms, 700 ms), and structured error mapping.
- `FsWatcher` (`src-tauri/src/watcher/*`): local-APFS `FSEvents`, ignore filter, 250 ms per-worktree debounce, overflow coalesced rescan, and non-local volume manual-refresh downgrade (`IR-003`, `FR-009`).

## Work Packages

- `TASK-002`: Implement `ReviewStore` (SQLite WAL + backups + `Relocate` + housekeeping), `EnvResolver`, and `OsBridge` (`PG-001`, Lane A).
- `TASK-003`: Implement `GitExecutor` (read pool, write mutex, `-z` parser, lock/hook/conflict detectors, unborn-`HEAD`) and `FsWatcher` (`PG-001`, Lane B).

## Sequence and Parallelization

`TASK-002` and `TASK-003` run concurrently in `PG-001` on completely disjoint write sets (`store/env/os` vs `git/watcher`), integrating `TASK-002` then `TASK-003` onto `main` before `EN-003` (`TASK-004`).

## Tests, Evals, and Completion Evidence

- Real SQLite WAL integration tests (`0600` perms, pre-migration backup, `Relocate` cascade, housekeeping preserving `open`/`outdated`).
- Real temp Git repo + linked worktree tests (`GIT_OPTIONAL_LOCKS=0`, `.git/index.lock` contention retry, `-evil.txt` flag-injection safety, `git rev-parse --git-path`, `FSEvents` 250 ms debounce/overflow, non-local volume downgrade, `lstat` symlink Trash validation).

## Downstream Unlocks

Unlocks `EN-003` (`TASK-004`) and all `PHASE-002` / `PHASE-003` epics (`EP-001`–`EP-004`).

## Risks and Human Checkpoints

- Risk: Flaky timing in `FSEvents` integration tests or `zsh -l` dotfiles interference. Mitigate with deterministic test timeouts and isolated test env overrides. Escalate to `lim` only on unresolvable macOS OS permission barriers.

## Exit Gate

- Gate: `GATE-001`
- Required evidence: `TASK-002` and `TASK-003` merged on `main` with full Cargo unit + integration suites passing, feeding directly into `TASK-004` (`GATE-001`).
- Human approval: Not required (escalate only on blocker/failure)

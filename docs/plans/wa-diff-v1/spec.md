# Specification: wa-diff — macOS Multi-Project and Worktree Code Review Workbench

Type: Project
Status: Approved
Version: 0.2
Owner: lim (local macOS developer and sole decision owner)
Intent: [docs/plans/wa-diff-v1/intent.md](intent.md) (Status: Approved, sha256: `21ac74cdb7037e0b13f346d56f0c574b8a7f9a9b285d61b8e2ae4adaffdc322e`)
Parent specification: Not applicable — standalone personal macOS project baseline
Last updated: 2026-12-25

## Intent Traceability

- **Approved problem and outcome**: Build a lightweight, local-only macOS Code Review and Git workbench (`wa-diff`) that provides unified multi-project and multi-worktree diff visibility, deep review context (viewed progress, line annotations exported to AI/peers, arbitrary ref diffing, Commit Graph, Blame/file-line history, inline diff editing), and safe everyday local Git operations, completely replacing GitHub Desktop for daily workflows.
- **In scope (v1 mandatory capabilities)**:
  1. Multi-project and multi-worktree radar with real-time refresh and cross-project dirty diff aggregation.
  2. Review-grade Diff Viewer (Uncommitted, Branch vs Base, Commit(s), Compare Refs; collapsible file tree, combined continuous scroll and single-file focus; Split/Unified; syntax + word-level diff; collapse unchanged; whitespace/wrap; keyboard navigation; large/binary safe fallback; plus lightweight repo file tree for arbitrary unchanged file Blame/history per `DEC-003`).
  3. Viewed progress tracking with local persistence, unified cross-view state, and automatic invalidation upon external diff change.
  4. Inline/multi-line review annotations with external-change outdated marking and structured Markdown export to clipboard.
  5. Daily local Git operations within the pragmatic safety boundary (line/hunk Stage/Unstage, Discard tracked file/hunk with confirmation, Discard untracked file/directory to macOS Trash, `git revert`, Stash save/apply/pop/drop, Commit/Amend with pushed-HEAD warning, Fetch/Pull/Push, strong-confirmed `--force-with-lease`, Branch create/switch/delete, Worktree create/switch/open/safe-or-strong-confirmed delete, conflict detection/completion/abort with external handoff, Hook failure preservation, external IDE/Finder/Terminal handoff).
  6. Visual Commit Graph with multi-branch topology, search/filter, and Worktree scoping (`DEC-007`).
  7. Git Blame and single-file / selected-line historical evolution inspection across Diff, Commit, and `Files` views.
  8. Safe inline code editing in Diff view (Split right-pane + Unified single-pane modes, unsaved-draft guard, symlink read-only protection, and `O_NOFOLLOW` optimistic disk-conflict lock).
- **Non-goals (strictly excluded in v1)**:
  - No embedded AI coding agent runtime, chat UI, model inference, or agent terminal orchestrator.
  - No remote GitHub/GitLab/Bitbucket PR/MR APIs, remote PR comment sync, or CI status checks.
  - No built-in Git `Merge`, `Rebase` (including interactive rebase), `Cherry-pick`, or in-app 3-way merge conflict resolution editor.
  - No full IDE capabilities (LSP autocomplete, symbol refactoring, build runner, debugger).
  - No Windows or Linux support, no Intel Mac (`x86_64`) support (`DEC-003`), no cloud accounts, no cloud sync, and no telemetry.
  - No performance SLA for 50+ repository fleets, multi-gigabyte monorepos, or network-mounted volumes.
- **Must remain unchanged (preservation contract)**:
  - Target repositories' `.git` directories, objects, refs, worktree links, hooks, `.gitignore`, Git config, and SSH/Keychain credentials remain 100% standard and interoperable with `git` CLI, IntelliJ IDEA, OpenIDEA, VS Code, Orca, and external AI coding agents.
  - Zero private metadata or temporary swap files written inside any target repository directory (`BR-005`).
  - Zero silent discarding of uncommitted changes, zero silent overwriting of external disk edits, zero bare `git push --force`, and zero source/credential/telemetry egress outside user-initiated Git remotes.
- **Success contract**: 14-day complete replacement of GitHub Desktop; at the 30-repo upper bound with ≥ 3 active linked worktrees, cold start ≤ 2 s, external change incremental refresh ≤ 2 s, and summed macOS `phys_footprint` across `wa-diff` and all associated `com.apple.WebKit.*` processes ≤ 300 MB; end-to-end AI annotation and re-review loop; safe concurrent Git operations and fault recovery.
- **Intent contradictions discovered**: None. All 5 `IMPORTANT` clarifications recorded in approved `intent.md` (`Human Approval -> Conditions or accepted risks`) and the deferred Split vs Unified inline-edit UX (`intent.md` Scope #8) are explicitly resolved in `DEC-003` through `DEC-007`.

## System Context

- **Observed host baseline (verified read-only 2026-12-25)**:
  - Operating system and architecture: `macOS 26.5.1`, Apple Silicon (`arm64`).
  - Git toolchain: `git version 2.50.1 (Apple Git-155)`.
  - Installed developer toolchains: Apple Swift 6.3.3 via Command Line Tools (`/Library/Developer/CommandLineTools`, no Xcode app), Node.js `v26.13.0`, npm `11.20.0`, Bun `1.3.5`, Homebrew `7.0.22`, Python `3.9.6`; Rust (`rustc`/`cargo`) is not yet installed and must be installed once during environment setup per `DEC-001`.
  - Installed local tools for handoff and baseline comparison: `GitHub Desktop 4.0.1`, `Orca 1.4.311`, `IntelliJ IDEA`, `OpenIDEA 0.1.62`, `Visual Studio Code`, `Antigravity IDE`, `GitX`, `iTerm 2`, macOS `Terminal`, macOS `Finder`.
- **Reported workload baseline**:
  - Owner manages 5–30 local Git repositories with concurrent linked worktrees actively edited by both human developers and parallel AI coding agents.
- **Target system boundary**:
  - `wa-diff` is a standalone, single-user macOS desktop application (`Tauri v2`: Rust backend + macOS system `WKWebView` React/TypeScript frontend).
  - External actors and boundaries: (1) local filesystem and Git repositories on local macOS APFS volumes; (2) system `git` binary invoked as child subprocesses; (3) remote Git origins accessed strictly via user-initiated `git fetch`/`pull`/`push` using existing local SSH/Keychain auth; (4) macOS OS services (`FSEvents`, `NSFileManager` Trash, Pasteboard/Clipboard, Login Shell env resolution, Launch Services for external IDE/Finder/Terminal, `proc_pid_rusage` for `phys_footprint`); (5) concurrent external writers (AI coding agents, IDEs, terminal `git` CLI).

## Actors, Roles, and Permissions

| Actor/role | Context | Allowed | Approval required | Denied |
|---|---|---|---|---|
| Local owner (`lim`) | Interactive macOS desktop session (`wa-diff` GUI) | Configure scan roots and repos; browse all repos/worktrees, diffs, Commit Graph, Blame, history, and repo file tree; mark Viewed; author/export annotations; stage/unstage; commit/amend; stash save/apply/pop; fetch/pull/push; switch/create branch or worktree; inline edit clean-disk non-symlink working files; complete resolved merge/revert commit; open external IDE/Terminal/Finder | Explicit confirmation modal for Discard tracked file/hunk, Discard untracked file/dir (to Trash), `git revert`, Stash Drop, Branch delete, clean Worktree delete, Conflict Abort, and Amend of already-pushed `HEAD`; **strong confirmation with explicit impact summary** for `git push --force-with-lease`, dirty/unmerged Worktree force-delete, and inline-edit disk-conflict overwrite | Bare `git push --force`; built-in `merge`/`rebase`/`cherry-pick`; inline editing of symlinks/binary/LFS files; writing metadata or temp files inside target `.git` or working tree |
| External AI agents / IDEs / CLI `git` | Concurrent local OS processes touching the same repositories | Read and write working-tree files and Git refs independently at any time | Not applicable (external to `wa-diff`) | Cannot be locked out by `wa-diff` read queries (`GIT_OPTIONAL_LOCKS=0`); cannot have uncommitted disk edits silently overwritten by `wa-diff` |
| System `git` CLI subprocess | Invoked by `wa-diff` Rust backend on behalf of `lim` | Execute scoped read commands (`GIT_OPTIONAL_LOCKS=0`) or serialized common-git-dir write/network commands using user's existing local Git/SSH/Keychain credentials | Inherits `wa-diff` UI confirmation gate before any destructive or network-mutating invocation | Never invoked with `--no-verify` in v1; never invoked with bare `--force` on push; never writes credential material to `wa-diff` logs |

## Capabilities and Workflows

`wa-diff` organizes all 8 approved v1 capabilities into 6 cohesive end-to-end workflows (child implementation specs are optional; this baseline is sufficient for planning unless a subsystem later requires an isolated delta):

### Workflow 1: Workspace Discovery, Radar Refresh, and All-Dirty Aggregation
- **Trigger**: App cold start, adding/removing/relocating a workspace scan root or repo, manual refresh (`Cmd+R`), or debounced `FSEvents` notification from any tracked repository/worktree.
- **Preconditions**: At least one local directory or Git repository is registered; `git` binary is reachable via resolved environment `PATH`.
- **Primary path**:
  1. Rust backend restores cached repo/worktree snapshot from SQLite immediately so the sidebar renders prior state without blank flicker, then scans registered roots (excluding ignored/build directories) to discover `.git` roots and linked worktrees (`git worktree list --porcelain`).
  2. Bounded read worker pool (max 8 concurrent subprocesses, `GIT_OPTIONAL_LOCKS=0`) fetches per-worktree branch (or detached short SHA), ahead/behind, staged/unstaged/untracked counts, insertion/deletion stats, conflict/pending-merge flags, and submodule status.
  3. Left Radar Sidebar renders grouped `Root -> Repository -> Linked Worktrees` with filter chips (`All`, `Dirty Only`, `Ahead/Behind`, `Has Notes`, `Conflicts`).
  4. User may focus a single Repo/Worktree OR select **All Dirty Overview** to view all dirty files across all (or filtered) repos and worktrees in one grouped file tree and continuous virtualized diff stream. Both **All Dirty Overview** and single-worktree **Uncommitted** operate on the identical canonical `scope_key = uncommitted`, so `Viewed` states and annotations stay synchronized across both views (`DR-002`, `DR-003`).
- **Alternate paths**:
  - Repo moved or deleted on disk: mark row `Missing on Disk` with one-click **Remove** or **Relocate**; triggering **Relocate** runs a single SQLite transaction updating `repo_common_git_dir` / `worktree_path` across `repos`, `viewed_states`, and `annotations` so zero review history or notes are lost (`DR-002`, `DR-003`).
  - Non-local volume detected (SMB/NFS/iCloud Drive): auto-downgrade that repo to manual-refresh mode with a subtle badge so it never stalls `FSEvents` or breaches refresh latency.
- **Failure and recovery**: Individual repo Git command failure isolates error state to that repo row with retry action; healthy repos continue updating normally.

### Workflow 2: Multi-Scope Diff Review, Viewed Tracking, and Arbitrary File Inspection
- **Trigger**: Selecting All Dirty Overview, a specific Repo/Worktree, a Diff scope (`Uncommitted`, `Branch vs Base`, `Commits`, `Compare Refs`), or the `Files` tab.
- **Preconditions**: Target repo/worktree is accessible on disk.
- **Primary path**:
  1. Top Scope Bar switches cleanly between `Uncommitted` (`scope_key = uncommitted`), `Branch vs Base` (`scope_key = branch_base:{base_ref}`, auto-detecting default base branch with user override), `Commits` (`scope_key = commit:{sha}` or `range:{from_sha}..{to_sha}`), `Compare Refs` (`scope_key = refs:{ref_a}..{ref_b}`), `Commit Graph`, and `Files` (lightweight tree of tracked files at `HEAD`/working tree).
  2. Center Diff surface renders a collapsible file tree alongside `@pierre/diffs` (Shiki Web Worker syntax highlighting, Split/Unified toggle, word-level diff, collapsible unchanged context, whitespace/wrap toggles, `F7`/`Shift+F7` hunk navigation, `j`/`k` file navigation) in either continuous combined scroll or single-file focus mode.
  3. Clicking **Viewed** on a file records `(repo_common_git_dir, worktree_path, scope_key, file_path, diff_sha256, status = viewed, updated_at)` in SQLite and updates global and per-repo progress bars. For `scope_key = uncommitted`, `diff_sha256` is computed over the combined working-tree vs `HEAD` diff (plus full file content hash for untracked files), independent of staged/unstaged index state—so staging or unstaging an already-reviewed hunk does **not** falsely reset `Viewed` to `Stale` (`DR-002`).
  4. On subsequent external or inline file modification, backend recomputes `diff_sha256`; if changed, status transitions automatically from `viewed` to `stale` (`Needs Re-review`) while all unchanged files remain `viewed`.
- **Alternate paths**:
  - Large diff (> 10,000 changed lines or file > 2 MB) or minified single-line file (> 2,000 chars/line): render safe collapsed summary card with explicit `Load Anyway` or `Open in External Editor` action to prevent UI freeze.
  - Binary, image, symlink, or Git LFS pointer file: render metadata card (file type, old/new byte size, symlink target or LFS pointer indicator; optional local raster image preview) with inline editing disabled.
  - Submodule entry: render pointer-change/dirty indicator card with one-click `Open in Terminal` or `Add as Tracked Repo`.

### Workflow 3: Inline Review Annotations and AI Markdown Export
- **Trigger**: Hovering a diff line gutter (`+`), dragging across a multi-line range, or pressing shortcut (`Cmd+Shift+A`) in any diff view.
- **Primary path**:
  1. User authors a Markdown review comment anchored to `(repo_common_git_dir, worktree_path, scope_key, file_path, side, start_line, end_line, snippet_text, snippet_hash)`.
  2. Annotation persists immediately to SQLite (`status = open`) and increments repo/worktree note badges and the cross-repo Notes drawer.
  3. When ready, user clicks **Export / Copy Feedback** (for current file, current worktree, current repo, or all open notes across repos). `wa-diff` formats deterministic grouped Markdown (Repo/Worktree heading with branch or detached short SHA, relative file path + `Lstart-Lend`, fenced code snippet with language tag, and user note) and copies it to the macOS clipboard, optionally marking exported notes as `resolved`.
- **Alternate and failure paths**:
  - External AI agent edits the file after annotation creation: if anchored lines no longer match `snippet_hash`, annotation automatically transitions to `status = outdated` (preserving original snippet and comment text with `View original context` / `Resolve` / `Delete` controls; never silently dropped).

### Workflow 4: Safe Local Git Operations, Conflicts, and Hook Failures
- **Trigger**: Expanding the collapsible Commit/Staging drawer or invoking Stage/Unstage, Discard, `git revert`, Stash, Commit/Amend, Fetch/Pull/Push, `--force-with-lease`, Branch, or Worktree actions.
- **Preconditions**: Target repo acquires the per-common-git-dir write mutex; operations disallowed during unresolved conflicts are gated until conflicts clear.
- **Primary path**:
  1. **Staging and Unstaging**: Line/hunk staging builds a minimal unified patch and executes `git apply --cached --unidiff-zero`; line/hunk unstaging applies the reverse patch via `git apply --cached --reverse --unidiff-zero`; whole-file staging/unstaging uses `git add --` / `git restore --staged --`. UI refreshes only the affected worktree immediately.
  2. **Discard tracked & untracked**: Hunk-level tracked discard applies a minimal reverse patch against unstaged working-tree changes via `git apply --reverse --unidiff-zero`; whole-file unstaged discard executes `git restore --worktree --` (if a file has both staged and unstaged changes, the confirmation modal explicitly states that only unstaged working-tree changes will be discarded while staged index hunks remain intact). Untracked files and untracked directories are moved as a unit to macOS Trash via `NSFileManager.trashItem` (`BR-003`).
  3. **Commit and Amend**: Runs `git commit` or `git commit --amend` via system `git` CLI respecting hooks and signing config; if amending a `HEAD` commit already pushed to its upstream branch, UI shows an explicit rewrite warning before confirming; commit message draft clears only on exit code 0.
  4. **Remote sync, Revert, Stash, Branch, Worktree**: Runs `git fetch`, `git pull`, `git push`, strong-confirmed `git push --force-with-lease`, confirmed `git revert`, Stash save/apply/pop/confirmed-drop, Branch create/switch/confirmed-delete, and Worktree create/switch/open/delete (following `BR-004`) using resolved login-shell environment and OS SSH/Keychain credentials.
- **Failure and recovery**:
  - **Git Hook rejection** (`pre-commit`, `commit-msg`, `pre-push`): command returns non-zero; `wa-diff` surfaces complete stderr/stdout in a non-blocking expandable output panel while **preserving staged hunks and the commit message draft intact**.
  - **`.git/index.lock` contention**: backend resolves active lock paths via `git rev-parse --git-path index.lock` (supporting both main and linked worktrees), retries up to 2 times (300 ms, 700 ms) for transient external commands, and if still locked displays the exact lock file path, concurrent-process guidance, and a safe manual **Retry** button (never auto-deletes `.git/index.lock`).
  - **Merge conflict detection and exit transition**: after `Pull`, `git revert`, or `Stash apply/pop` (or external conflict), backend checks unmerged paths (`git status --porcelain=v2 -z` entries with `u` records) AND resolves pending Git state files via `git rev-parse --git-path MERGE_HEAD` and `git rev-parse --git-path REVERT_HEAD` (compatible with linked worktrees where `.git` is a file).
    - While unmerged paths exist: repo enters `Conflicted` state, lists all conflicted files clearly, blocks unsafe follow-up writes (normal Commit, Push, Branch/Worktree switch), and offers one-click **Open in External IDE / Terminal** plus confirmed **Abort** (`git merge --abort` / `git revert --abort` when active).
    - Once all unmerged paths are resolved and staged externally while `MERGE_HEAD` or `REVERT_HEAD` remains pending: repo transitions cleanly to `Ready to Complete Merge / Revert`, pre-populating Git's prepared `MERGE_MSG` (if present) so the user can either complete the merge/revert commit directly in `wa-diff`'s Commit drawer (`git commit`) or conclude/abort externally.

### Workflow 5: Commit Graph, Git Blame, and File/Line History
- **Trigger**: Opening `Commit Graph` mode or triggering `Toggle Blame` / `File History` / `Selection History` from any Diff hunk, Commit file, or `Files` tree entry.
- **Primary path**:
  1. **Commit Graph**: Streams paginated commits (`git log --parents` topological format, 200 commits per page) for the selected repo (optionally scoped to a specific Worktree's `HEAD` + WIP indicator), renders interactive multi-branch lanes via a custom virtualized Canvas/SVG renderer (`DEC-007`), supports filtering by branch, author, message, path, and worktree, and opens full Commit Inspect diff on click.
  2. **Blame and History**: Runs `git blame --porcelain` (scoped to current ref/working tree) and `git log -L start,end:file` / `git log --follow -- file` on demand; clicking any historical commit or blame gutter entry opens its commit diff without leaving the workbench.
- **Failure and recovery**: Shallow clones or untracked new files display clear informational states (`Untracked file — no Git history yet` / `Shallow history boundary reached`).

### Workflow 6: Safe Inline Code Editing in Diff View
- **Trigger**: Clicking **Edit** on any writable, non-symlink, non-binary, non-LFS working-tree text file (≤ 2 MB) in `Uncommitted` or `All Dirty Overview` view.
- **Preconditions**: File exists in working tree, is a regular writable file (not a symlink), and backend captures baseline `(dev, ino, mtime_ns, byte_size, content_sha256)` when opening edit mode.
- **Primary path**:
  1. **Split vs Unified edit layout**: In **Split** view, the left pane preserves the read-only original/base file for side-by-side reference while the right pane mounts `CodeMirror 6`; in **Unified** view, the card body swaps to a single-pane `CodeMirror 6` editor with a quick **Preview Diff** toggle. If the file has both staged and unstaged changes, an inline banner clarifies that edits save to the working tree without modifying already-staged index hunks.
  2. **Unsaved draft protection**: Navigating to another file/scope/repo or attempting to close/quit `wa-diff` with unsaved inline edits displays an explicit prompt (`Save`, `Discard Draft`, `Cancel`).
  3. **Conflict-safe zero-temp-file save**: On Save (`Cmd+S`), Rust backend acquires the per-common-git-dir write mutex, opens the target path with `O_NOFOLLOW`, verifies `(dev, ino, mtime_ns, byte_size, content_sha256)` on the open file descriptor against the edit session baseline, writes updated UTF-8 bytes via safe in-place write (`seek(0)` + write all + `ftruncate` + `fsync`, preserving POSIX permissions and extended attributes while creating **zero** temporary swap files inside any target repository per `BR-005`), updates the baseline fingerprint, and triggers targeted diff refresh. (Tradeoff: prioritizes strict zero-temp-file repository cleanliness and elimination of concurrent `git add .` temp-file races over mid-write OS power-loss atomicity; tracked changes remain recoverable via Git.)
- **Failure and recovery**:
  - **External concurrent edit or file replacement detected** (fd `(dev, ino, mtime_ns, size, content_sha256)` differs from baseline, or path became a symlink/missing): Save is **blocked**; UI opens an explicit conflict prompt offering **Keep External (Reload Disk)**, **Copy My Draft to Clipboard**, or **Overwrite Disk (Strong Confirmation)** — guaranteeing zero silent clobbering of concurrent AI agent edits.

## Functional and Business Requirements

### Functional Requirements
- `FR-001`: The system shall allow the owner to add, remove, and relocate multiple workspace root directories and individual local Git repository paths, and shall automatically discover all Git repositories and linked Git worktrees under configured roots while skipping `.gitignore`-excluded paths and standard build/dependency directories (`node_modules`, `.git/objects`, `target`, `dist`, `build`, `.venv`).
- `FR-002`: The system shall display a unified Multi-Repo and Multi-Worktree Radar Sidebar grouping linked worktrees under their parent repository and showing, per worktree, current branch (or detached `HEAD` short SHA), dirty file count, total `+insertions/-deletions`, ahead/behind counts relative to upstream, active review-note count, and conflict/pending-merge/missing indicators.
- `FR-003`: The system shall provide one-click sidebar filters for `All`, `Dirty Only`, `Ahead/Behind`, `Has Notes`, and `Conflicts`, plus incremental text search across repository, worktree, and branch names.
- `FR-004`: The system shall provide an **All Dirty Overview** mode that aggregates uncommitted changes across all (or filtered) tracked repositories and worktrees into a single grouped file tree and continuous virtualized diff stream, sharing canonical `scope_key = uncommitted` with single-worktree `Uncommitted` view.
- `FR-005`: The system shall provide a Diff Scope selector supporting `Uncommitted` (staged, unstaged, untracked), `Branch vs Base` (comparing current branch against configurable base ref via merge-base), `Commits` (inspecting single commits or multi-commit ranges), and `Compare Refs` (comparing any two arbitrary branches, tags, or commit SHAs).
- `FR-006`: The system shall render diffs with a collapsible directory tree alongside both continuous multi-file scroll and single-file focus layouts, supporting Split and Unified view modes, syntax highlighting, intra-line word-level diff highlighting, collapsible unchanged context regions, whitespace visibility toggle, word-wrap toggle, and keyboard navigation (`F7`/`Shift+F7` for next/previous hunk, `j`/`k` for next/previous file).
- `FR-007`: The system shall safely degrade rendering for large diffs (> 10,000 changed lines or file > 2 MB), minified lines (> 2,000 chars/line), binary files, symlinks, Git LFS pointers, and Git submodules by showing lightweight summary cards with explicit user actions (`Load Anyway`, `Open in External Editor`, or `Open in Terminal`) and disabling inline editing where unsupported.
- `FR-008`: The system shall provide a lightweight repository `Files` tree tab allowing the owner to browse tracked working-tree/`HEAD` files (including unchanged files) in any selected repository/worktree and inspect their contents, Git Blame, and file/line history (`DEC-003`).
- `FR-009`: The system shall monitor tracked local repositories and linked worktrees for filesystem and Git ref changes using macOS `FSEvents` with debouncing and incremental per-worktree refresh, and shall automatically downgrade repositories on non-local network mounts to manual-refresh mode with a clear indicator (`DEC-006`).
- `FR-010`: The system shall allow marking any file in a diff scope as `Viewed`, persist the state locally across restarts alongside the file's `diff_sha256` fingerprint, and display per-worktree and global review completion progress.
- `FR-011`: When a previously `Viewed` file's `diff_sha256` changes due to external or inline content edits, the system shall automatically transition that file to `Needs Re-review (Stale)` while keeping all unchanged files' `Viewed` states intact; staging or unstaging a reviewed hunk without altering working-tree content vs `HEAD` shall not reset `Viewed` (`DR-002`).
- `FR-012`: The system shall allow creating, editing, resolving, and deleting Markdown review annotations anchored to a single line or multi-line range in any diff view across multiple files, worktrees, and repositories.
- `FR-013`: When external edits invalidate an annotation's anchored snippet hash (`snippet_hash`), the system shall mark the annotation `Outdated` while preserving its original comment text, file path, line range, and code snippet without silent deletion.
- `FR-014`: The system shall export selected or all open annotations (scoped to current file, current worktree, current repo, or all tracked repos) to the macOS clipboard as structured Markdown grouped by repository/worktree and file path with line ranges and fenced code context, with an optional toggle to mark exported notes as `resolved` (`DEC-004`).
- `FR-015`: The system shall provide a collapsible Staging and Commit drawer supporting file-level, hunk-level, and line-level Stage and Unstage operations, Commit, and Commit Amend (with an explicit rewrite warning when amending an already-pushed `HEAD` commit) without permanently occupying the review sidebar when collapsed (`DEC-005`).
- `FR-016`: The system shall support confirmed Discard of tracked unstaged file or hunk changes (clarifying that staged index hunks remain untouched when partially staged), confirmed Discard of untracked files or directories by moving them to macOS Trash (`DEC-003`), confirmed `git revert` of selected commits, and Stash operations (save, apply, pop, and confirmed drop).
- `FR-017`: The system shall support `Fetch`, `Pull`, and `Push` via system `git` CLI using the user's existing local Git/SSH/Keychain credentials, and shall support `git push --force-with-lease` exclusively behind a strong confirmation dialog displaying the target remote branch and overwritten commit delta.
- `FR-018`: The system shall support Branch operations (create, switch, and confirmed delete) and Worktree operations (create new worktree with branch, switch focus, open directory, and delete worktree following the dirty-state interception rule in `BR-004`).
- `FR-019`: When `Pull`, `git revert`, or `Stash apply/pop` produces merge conflicts, the system shall detect unmerged paths and pending `MERGE_HEAD`/`REVERT_HEAD` via `git rev-parse --git-path` (working identically in main and linked worktrees), flag conflicted files, pause unsafe write operations, offer one-click external IDE/Terminal handoff and confirmed Abort, and transition to `Ready to Complete Merge / Revert` once all unmerged paths are resolved externally so the user may commit or abort cleanly.
- `FR-020`: When a Git hook (`pre-commit`, `commit-msg`, `pre-push`, etc.) rejects a commit or push, the system shall display the full hook stderr/stdout output clearly while preserving all staged changes and the user's commit message draft intact.
- `FR-021`: The system shall auto-detect installed local tools (`IntelliJ IDEA`, `OpenIDEA`, `Visual Studio Code`, `Antigravity IDE`, `iTerm 2`, macOS `Terminal`, `Finder`), allow configuring a default external editor, and provide one-click handoff opening the target repo/worktree or exact file and line number (`DEC-006`).
- `FR-022`: The system shall render a paginated, interactive visual Commit Graph (`DEC-007`) displaying local and remote branch lanes, tags, `HEAD`, linked worktree pointers, and a WIP node when dirty changes exist.
- `FR-023`: The system shall support Commit Graph search and filtering by branch, author, commit message, file path, and worktree scope, and shall open full commit file diffs upon selecting any commit node.
- `FR-024`: The system shall display on-demand Git Blame annotations (author, date, short SHA, commit summary) for lines in Diff views, Commit views, and the repository `Files` viewer, linking directly to the originating commit diff.
- `FR-025`: The system shall display single-file commit history (`git log --follow`) and selected-line-range evolution (`git log -L`) for any tracked file opened in Diff, Commit, or `Files` views.
- `FR-026`: The system shall allow switching any writable, non-symlink, non-binary working-tree text file (≤ 2 MB) in `Uncommitted` or `All Dirty Overview` view into an on-demand `CodeMirror 6` inline editor (retaining read-only base pane on the left in Split view, swapping to single-pane with Preview Diff toggle in Unified view, showing a working-tree notice when partially staged, and prompting on navigation/quit when unsaved drafts exist) (`DEC-005`).
- `FR-027`: Before writing an inline edit to disk, the system shall open the target file with `O_NOFOLLOW` under the per-common-git-dir write mutex, verify `(dev, ino, mtime_ns, byte_size, content_sha256)` on the open file descriptor against the edit session's baseline fingerprint, and if changed externally block the write and present an explicit conflict resolution prompt (Reload Disk, Copy Draft, or Strong-Confirmed Overwrite).

### Business Rules
- `BR-001`: **No silent data loss**: No user action or background refresh shall discard uncommitted changes, overwrite concurrent external edits, discard unsaved inline-edit drafts, or rewrite published remote history without an explicit confirmation gate bound to the affected target and impact summary.
- `BR-002`: **Bare force push prohibited**: The system shall never construct or execute `git push --force` (bare force push); only `git push --force-with-lease` is permitted, and only after strong confirmation.
- `BR-003`: **Untracked file/directory discard recoverability**: Discarding an untracked file or directory from `wa-diff` shall move it to the macOS Trash rather than permanently unlinking it (`DEC-003`); if Trash move fails, the operation shall abort with an explicit error rather than silently falling back to permanent deletion.
- `BR-004`: **Dirty worktree deletion guard**: Attempting to remove a linked worktree that has uncommitted changes, untracked files, or unpushed/unmerged commits shall be intercepted by default (`DEC-003`), displaying the exact dirty/unmerged summary and requiring a separate explicit strong confirmation before invoking `git worktree remove --force`. Deleting the main repository working tree is prohibited.
- `BR-005`: **Repository directory cleanliness**: `wa-diff` shall never create, modify, or leave application metadata files or temporary swap files inside any tracked repository or `.git` directory (`DEC-004`). Inline edits shall disallow symlinks and perform `O_NOFOLLOW` verified safe in-place writes (`seek(0)` + write + `ftruncate` + `fsync`) so zero stray temp files ever appear in target working trees.
- `BR-006`: **Submodule write boundary**: For repositories containing Git submodules, `wa-diff` shall display submodule status and pointer diffs as read-only indicators and shall not perform recursive submodule mutations in v1 (`DEC-006`).

## Architecture Overview

`wa-diff` follows a **two-layer local desktop architecture** built on **Tauri v2** (`DEC-001`) with strict separation between a lean, multi-threaded **Rust Core Backend** and a virtualized **React/TypeScript UI** hosted in macOS's native `WKWebView`.

```text
+---------------------------------------------------------------------------------+
|  macOS Desktop Process: wa-diff (Tauri v2, Apple Silicon arm64, Local-Only)     |
|                                                                                 |
|  +---------------------------------------------------------------------------+  |
|  | Presentation Layer (macOS WKWebView: React 19 + TypeScript)               |  |
|  |  - Multi-Repo/Worktree Radar Sidebar   - Collapsible Staging/Commit Drawer|  |
|  |  - All-Dirty Aggregate & Scope Bar     - Commit Graph (Canvas/SVG)        |  |
|  |  - Diff Surface (@pierre/diffs + Shiki Worker) + Inline Notes & Viewed UI |  |
|  |  - On-Demand Inline Editor (CodeMirror 6) + Blame / History / Files Views |  |
|  +---------------------------------------------------------------------------+  |
|                            |  Typed Tauri IPC (Commands + Event Stream)         |
|  +---------------------------------------------------------------------------+  |
|  | Rust Core Backend (Tokio Async Runtime, Zero Cloud Network)               |  |
|  |  - WorkspaceRegistry   - FsWatcher (FSEvents)   - EnvResolver (zsh -l)    |  |
|  |  - GitExecutor: Read Pool (max 8, GIT_OPTIONAL_LOCKS=0) + CommonDir Mutex |  |
|  |  - Diff/Blame/Graph Service + SHA-256 Fingerprinter + O_NOFOLLOW SaveGuard|  |
|  |  - ReviewStore (SQLite WAL)          - OsBridge: Trash/Clipboard/Editors  |  |
|  +---------------------------------------------------------------------------+  |
+---------|---------------------------|----------------------------|--------------+
          v                           v                            v
  System `git` CLI (2.50+)     Local APFS Repos/Worktrees    ~/Library/Application
  (SSH Agent / macOS Keychain  (Standard `.git`, concurrent  Support/wa-diff/
   / Git Hooks / git-lfs)       with AI Agents & IDEs)       wa-diff.db + Logs
```

- **Trust zones**:
  - **UI WebView Zone (unprivileged presentation)**: Runs with strict Tauri CSP (`default-src 'self'`, `connect-src 'none'` / Tauri IPC only, local `worker-src 'self' blob:` for Shiki Web Workers, local `img-src 'self' asset: blob: data:` for raster previews, zero remote scripts/origins per `SEC-004`); has zero direct filesystem or shell access and can only invoke explicitly declared, schema-validated Tauri IPC commands.
  - **Rust Backend Zone (local OS authority)**: Executes validated Git operations against registered repository paths, enforces HIL confirmation tokens and `O_NOFOLLOW` optimistic disk locks, manages SQLite storage, and calls macOS OS APIs.
  - **External Repository Zone (shared mutable local disk)**: Owned by `lim` and concurrently mutated by AI agents, IDEs, and terminal Git; treated as untrusted for freshness at all times (never assumes exclusive ownership).

## Tenancy and Isolation Model

- **Selected model**: **Single-user, local-only single-tenant desktop model** (`DEC-001`, `DEC-004`). No multi-tenant server, no remote users, and no cloud control plane exist in v1.
- **Tenant unit**: Local macOS OS user account (`lim`, scoped to `~/Library/Application Support/wa-diff/`).
- **Runtime isolation**: Dedicated macOS desktop process (`wa-diff` Rust binary + macOS `WKWebView` helper processes); per-common-git-dir async write mutex isolates Git write operations between repositories; read commands use `GIT_OPTIONAL_LOCKS=0` so `wa-diff` never contends with external processes' index locks.
- **Transactional data isolation**: Local SQLite database (`~/Library/Application Support/wa-diff/wa-diff.db`, WAL mode, `0600` file permissions) strictly scoped to `wa-diff` app metadata (`workspaces`, `repos`, `viewed_states`, `annotations`, `preferences`); zero tables or files shared with other apps.
- **Vector/search isolation**: Not applicable — v1 uses local SQLite and in-memory filtering with no vector database or semantic embeddings.
- **Object/file isolation**: `wa-diff` reads/edits only paths inside explicitly registered repository/worktree roots (canonicalized via `realpath` to prevent symlink traversal outside registered roots) and writes zero metadata or temp swap files inside target repositories (`BR-005`).
- **Agent state/memory isolation**: Not applicable — no embedded AI agent runtime or agent memory exists in v1.
- **Model-context isolation**: Not applicable — no LLM inference exists in v1; user-initiated clipboard Markdown export contains only the annotations and code snippets the user explicitly chose to export.
- **Secrets/integration isolation**: `wa-diff` never stores, caches, or logs Git passwords, tokens, SSH passphrases, or private keys; remote Git auth delegates strictly to the OS SSH agent, macOS Keychain credential helper, and existing local Git configuration inherited via login shell environment (`DEC-006`).
- **Logs/telemetry isolation**: Zero external telemetry; local diagnostic logs live strictly in `~/Library/Logs/wa-diff/` with automatic redaction of URLs containing embedded credentials (`https://user:token@...`) and environment variable values.
- **Encryption/network isolation**: Data-at-rest relies on macOS user home permissions (`0600` on SQLite DB) and OS-level FileVault disk encryption; network isolation blocks all WebView network access via CSP and restricts backend network activity exclusively to user-initiated `git fetch`/`pull`/`push`.
- **Provisioning/export/deletion/backup**: Auto-initializes SQLite DB and log directory on first launch; supports exporting annotations as Markdown and backing up/restoring `wa-diff.db` via standard local file copy (plus automatic pre-migration snapshot before schema upgrades); uninstalling/purging removes `~/Library/Application Support/wa-diff/` and `~/Library/Logs/wa-diff/` cleanly without touching any Git repository.
- **Quotas/noisy-neighbor/region**: Local-only (no cloud regions); noisy-neighbor protection across up to 30 active repositories enforces a bounded read concurrency semaphore (max 8 parallel `git` subprocesses), per-worktree 250 ms `FSEvents` debounce window, dirty-event coalescing, and automatic manual-refresh fallback for non-local volumes so one noisy build or AI agent burst never starves other repositories.

## Technology Stack

| Layer | Selected technology | Status | Rationale | Alternatives/tradeoffs | Exit path |
|---|---|---|---|---|---|
| Desktop runtime shell | Tauri v2 (macOS `arm64`, system `WKWebView`) | Approved (`DEC-001`) | Meets `≤ 300 MB` combined `phys_footprint` and `≤ 2 s` cold start guardrails by reusing macOS WebKit instead of bundling Chromium; native Rust concurrency | Pure Swift/AppKit (lower RAM but no Xcode & very high Diff/Graph build cost); Electron (high risk of exceeding 300 MB idle RAM) | Early prototype benchmark gate (`NFR-001`–`NFR-003`): if 30-repo prototype exceeds `phys_footprint`/startup thresholds, trigger architecture re-selection before full build |
| Backend language & runtime | Rust (stable via `rustup`, Tokio async runtime) | Approved (`DEC-001`) | Low memory footprint, zero GC pauses, native `FSEvents` and subprocess orchestration, strong type safety across IPC | Node.js/Bun (higher idle RAM + GC overhead); Swift (no Xcode IDE) | Requires one-time local Rust install; IPC contract isolates UI from backend replacement |
| Frontend UI framework | React 19 + TypeScript + Vite (bundled via Bun/npm) | Approved (`DEC-001`, `DEC-005`) | Mature ecosystem for virtualized lists, Shiki diff rendering, and CodeMirror 6; Node 26 & Bun 1.3.5 already installed on host | Solid/Svelte (smaller ecosystem for `@pierre/diffs` React components) | Frontend cleanly decoupled from Rust backend via typed IPC |
| Diff rendering engine | `@pierre/diffs` (Shiki Web Worker syntax highlighting + virtualization) | Approved (`DEC-005`) | Purpose-built for fast multi-file code review with Split/Unified views, word-level diff, collapsible context, and native line annotation hooks | CodeMirror 6 `MergeView` for all views (weaker out-of-box multi-file review virtualization & Shiki grammar parity) | Adapter boundary wraps diff viewer so renderer can be swapped to `MergeView` if WKWebView perf or Safari edge bugs arise |
| Inline code editor | CodeMirror 6 (mounted on demand per edited file) | Approved (`DEC-005`) | Battle-tested incremental editing, undo/redo, and language modes without loading heavy editor instances for read-only diff cards | `@pierre/diffs` experimental edit mode (less mature for conflict-safe editing); Monaco Editor (too heavy for 300 MB budget) | Isolated behind inline-editor surface component |
| Commit Graph visualization | Custom Canvas/SVG virtualized lane renderer | Approved (`DEC-007`) | Keeps idle `phys_footprint` low and supports worktree scoping, WIP nodes, and macOS styling without heavy charting bundles | Third-party Git graph widget (often unmaintained or Electron-heavy) | Isolated in dedicated graph view component consuming structured commit DAG JSON |
| Git execution engine | System `git` CLI (Apple Git 2.50.1+) with `GIT_OPTIONAL_LOCKS=0` | Approved (`DEC-002`) | 100% native parity with `git worktree`, Git hooks, SSH/Keychain credentials, GPG signing, `.gitconfig`, and `--force-with-lease` | `git2-rs`/`libgit2` hybrid (edge-case divergence on ignore/worktree/hooks/SSH) | Encapsulated behind `GitService` trait; hot read paths can later adopt `gix` (`gitoxide`) selectively if benchmarks ever demand it |
| Local persistence | SQLite (embedded `rusqlite` in WAL mode) | Approved (`DEC-004`) | Zero-daemon transactional ACID storage, instant queries for Viewed fingerprints & annotations, tiny footprint (~1–5 MB) | JSON flat files (poor crash safety & query filtering under concurrent refreshes) | Standard SQLite file with versioned migrations; trivially exportable |
| Filesystem watching | Rust `notify` crate over macOS `FSEvents` | Approved (`DEC-001`, `DEC-006`) | Native macOS kernel event stream with low idle CPU when properly filtered and debounced | Periodic polling only (higher idle CPU or stale UI > 2 s) | Debounce & volume-type guard allows per-repo fallback to manual/low-frequency refresh |
| OS integrations | macOS `trash` (`NSFileManager.trashItem`), Clipboard, Launch Services, Login Shell env (`zsh -l`), `proc_pid_rusage` | Approved (`DEC-003`, `DEC-006`) | Safe recoverable Trash discard, native clipboard copy, accurate GUI `PATH`/`SSH_AUTH_SOCK`, accurate `phys_footprint` readout, zero-friction editor handoff | `rm` permanent delete (violates `BR-003`); hardcoded `/usr/bin` PATH (breaks Homebrew git-lfs/hooks) | Isolated inside `OsBridge` module |

## Application and Service Architecture

- **Frontend State & Rendering Architecture (`WKWebView`)**:
  - **Store separation**: Keep high-frequency Radar metadata (30 repos/worktrees summaries) in normalized client state; fetch heavy Diff hunks, Blame lines, Commit Graph pages, and File contents lazily on demand with LRU eviction (retaining at most last 5 loaded repo diff payloads in JS heap to keep WebKit `phys_footprint` comfortably below 300 MB).
  - **Worker isolation**: Run Shiki syntax tokenization inside a dedicated Web Worker pool so scrolling large diffs never blocks WKWebView main-thread input.
  - **Collapsible Commit Drawer**: Kept collapsed by default in Review workflows; expands smoothly on demand for staging/commit/amend/stash actions.
- **Rust Core Services & Failure Domains**:
  - `WorkspaceRegistry`: Manages configured scan roots, explicit repos, excluded folders, cached repo/worktree graph, and transactional `Relocate` cascades.
  - `EnvResolver`: Runs once at startup (with 3 s timeout and safe fallback to standard macOS + Homebrew paths) to extract allowlisted variables (`PATH`, `SSH_AUTH_SOCK`, `GNUPGHOME`, `GIT_SSH_COMMAND`, `LANG`, `LC_*`, `HOME`, `TMPDIR`) from the user's login shell (`zsh -l`), caching in memory for all `git` subprocesses.
  - `FsWatcher`: Subscribes to macOS `FSEvents` on local-volume roots, ignores `.git/objects`, `.git/logs`, `node_modules`, and `.gitignore` build directories, coalesces bursts over a 250 ms debounce window per worktree, handles watcher overflow by scheduling a single coalesced rescan, and emits targeted `worktree-changed` events to `GitExecutor` and frontend.
  - `GitExecutor`:
    - **Read Pool**: Tokio semaphore-bounded worker pool (max 8 concurrent `git` processes), always setting `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0` (prevents hung stdin prompts), and per-command timeouts (10 s local read, 120 s remote network with cancel support).
    - **Write Queue**: A per-repository map (`CanonicalCommonGitDir` to `AsyncMutex`) serializing all mutating operations sharing the same `.git` common dir (including across linked worktrees of the same repo) while allowing independent repos to run concurrently. Resolves `.git` state/lock files via `git rev-parse --git-path`, detects `index.lock` errors, retries up to 2 times (300 ms, 700 ms), then surfaces actionable lock error without deleting lock files.
  - `DiffAndReviewService`: Parses `git diff` / `git status --porcelain=v2 -z` outputs (using `-z` NUL-delimited paths to handle spaces, Unicode, and special filenames safely), computes canonical `scope_key` and per-file `diff_sha256` fingerprints, evaluates Viewed staleness and Annotation outdatedness, formats grouped Markdown feedback, and enforces `O_NOFOLLOW` optimistic `(dev, ino, mtime_ns, byte_size, content_sha256)` locking on inline edits.
  - `OsBridge`: Wraps macOS Trash move, clipboard write, external editor/Terminal/Finder launch, volume locality detection (`statfs` / macOS volume flags), and `proc_pid_rusage` (`ri_phys_footprint`) aggregation across the `wa-diff` Rust process + associated `com.apple.WebKit.*` helper processes.
- **IPC Contract Principles**:
  - All Tauri IPC commands accept and return strongly typed JSON DTOs with canonical `repo_id` / `worktree_id` keys and structured error codes (`INDEX_LOCKED`, `HOOK_REJECTED`, `MERGE_CONFLICT`, `EXTERNAL_EDIT_CONFLICT`, `SYMLINK_READ_ONLY`, `AUTH_REQUIRED`, `DIRTY_WORKTREE_BLOCKED`, `TRASH_FAILED`, `REPO_MISSING`, `TIMEOUT`).
  - Long-running operations (`fetch`, `pull`, `push`, 30-repo full scan) support progress events and user cancellation.

## Data and Storage Architecture

- `DR-001`: **System of Record split**: Git repositories on disk are the sole system of record for all code, commits, branches, stashes, and worktrees; `~/Library/Application Support/wa-diff/wa-diff.db` (SQLite WAL) is the sole system of record for `wa-diff`-owned workspace registrations, `Viewed` file fingerprints, review annotations, and user preferences (`DEC-004`).
- `DR-002`: **Viewed state schema, canonical `scope_key`, `diff_sha256`, & Relocate cascade**: Each `viewed_states` record shall be uniquely keyed by `(repo_common_git_dir, worktree_path, scope_key, file_path)` and store `diff_sha256`, `status` (`viewed` or `stale`), and `updated_at`. Canonical `scope_key` values shall be: `uncommitted` (shared identically by All Dirty Overview and single-worktree Uncommitted view), `branch_base:{base_ref}`, `commit:{sha}`, `range:{from_sha}..{to_sha}`, and `refs:{ref_a}..{ref_b}`. For `uncommitted`, `diff_sha256` shall hash the combined working-tree vs `HEAD` diff (plus full content hash for untracked files) regardless of staged/unstaged split so staging/unstaging does not falsely trigger `stale`. Triggering `Relocate` on a moved repo/worktree shall transactionally update `repo_common_git_dir` and `worktree_path` in `viewed_states`.
- `DR-003`: **Annotation durability, re-anchoring, & Relocate cascade**: Each `annotations` record shall store `id`, `repo_common_git_dir`, `worktree_path`, `scope_key`, `file_path`, `side` (`old` or `new`), `start_line`, `end_line`, `snippet_text`, `snippet_hash`, `body_markdown`, `status` (`open`, `outdated`, `resolved`), `created_at`, and `updated_at`; external changes invalidating `snippet_hash` shall update `status` to `outdated` and never delete the record. Triggering `Relocate` shall transactionally cascade `repo_common_git_dir` and `worktree_path` in `annotations`.
- `DR-004`: **Schema lifecycle & pre-migration backup**: SQLite schema shall track `schema_version` (`PRAGMA user_version`); before applying any forward schema migration on app startup, `wa-diff` shall create a timestamped backup copy of `wa-diff.db` in `~/Library/Application Support/wa-diff/backups/` (retaining the latest 5 backups).
- `DR-005`: **Retention & cleanup**: `Viewed` records for files no longer present in a scope and `resolved` annotations older than 90 days may be pruned via explicit user housekeeping action; `open` and `outdated` annotations shall never be auto-deleted by housekeeping or refresh routines.

## Identity, Access, and Authorization

- `SEC-001`: **Local OS user boundary**: Access to `wa-diff` and its SQLite database is governed by macOS local user session authentication and POSIX file permissions (`0600` on `wa-diff.db`, `0700` on `~/Library/Application Support/wa-diff/`); no in-app user login or multi-user RBAC is required in v1.
- `SEC-002`: **Path canonicalization & scope enforcement**: Every backend file read, inline edit, Trash move, and Git invocation shall canonicalize target paths and verify they resolve strictly within a registered repository/worktree root (or `wa-diff`'s own app support/log directory), rejecting path-traversal (`..`) or out-of-root symlink escapes.
- `SEC-003`: **Zero credential storage**: `wa-diff` shall never prompt for, store, persist, or log Git passwords, Personal Access Tokens, SSH private keys, or GPG passphrases; remote authentication delegates exclusively to the user's existing macOS Keychain credential helper, SSH agent, and GPG pinentry configured on the host.

## Integrations and Tools

- `IR-001`: **System Git CLI contract**: All Git operations shall execute via the resolved system `git` binary with explicit argument arrays (never shell string interpolation, eliminating command injection), `-z` NUL-delimited machine-parseable output where supported, `git rev-parse --git-path` for state/lock paths across main and linked worktrees, `GIT_OPTIONAL_LOCKS=0` on all reads, `GIT_TERMINAL_PROMPT=0` to prevent hangs, per-command timeouts, and structured stderr parsing for `index.lock`, hook rejections, merge conflicts, and auth errors.
- `IR-002`: **macOS Login Shell Environment contract**: At startup, `wa-diff` shall execute a single read-only, bounded-timeout (3 s) login-shell probe (`$SHELL -l -c 'env -0'`, falling back to `/bin/zsh`) extracting only an allowlisted set of tool/auth routing variables (`PATH`, `SSH_AUTH_SOCK`, `GNUPGHOME`, `GIT_SSH_COMMAND`, `LANG`, `LC_*`, `HOME`, `TMPDIR`) in memory; non-allowlisted variables (such as API keys or cloud tokens) shall be discarded and never logged (`DEC-006`).
- `IR-003`: **macOS Filesystem Events (`FSEvents`) contract**: Watchers shall register on local APFS workspace/repository paths only, filter ignored/build paths before emitting events, debounce per worktree (250 ms), and gracefully handle watcher overflow/drop events by scheduling a single coalesced repository rescan.
- `IR-004`: **External Editor / Terminal / Finder Launcher contract**: On-demand detection shall scan `/Applications` and resolved `PATH` for `IntelliJ IDEA`, `OpenIDEA`, `Visual Studio Code`, `Antigravity IDE`, `iTerm 2`, macOS `Terminal`, and `Finder`; launching a file at line `N` shall invoke the tool's verified CLI/URL handler using argument arrays (never unescaped shell strings) and surface a clear fallback toast if the configured tool is unavailable.
- `IR-005`: **macOS OS Services contract (Trash & Clipboard)**: Untracked file/directory discard shall call macOS Trash via `NSFileManager.trashItem` (or Rust `trash` crate backed by macOS native API) with failure abort (`BR-003`); Markdown feedback export shall write UTF-8 text atomically to the macOS general Pasteboard and confirm copy success with exact repo/file/note counts.

## Agent Architecture

Not applicable — v1 explicitly excludes embedded AI coding agent runtimes, agent terminals, chat interfaces, or autonomous tool execution per approved `intent.md` Non-Goals. `wa-diff` interacts with external AI coding agents strictly through standard local Git repositories on disk and user-initiated Markdown feedback copied to the macOS clipboard.

## Agent Harness and Orchestration

Not applicable — v1 contains no embedded agent harness, autonomous loop, or agent orchestration runtime per approved `intent.md` Non-Goals.

## LLM and Model Strategy

Not applicable — v1 performs zero LLM inference, embedding generation, or remote AI API calls per approved `intent.md` Non-Goals and pure local-only privacy constraints.

## LLM Router

Not applicable — v1 invokes no LLMs or model routers per approved `intent.md` Non-Goals.

## Knowledge, Context, Memory, and Files

- **Authoritative sources & freshness**: Local disk working trees and `.git` object databases are the sole source of code truth; `FSEvents` + targeted Git queries refresh UI state within ≤ 2 s, and `diff_sha256` fingerprints guarantee freshness checks for `Viewed` status and `snippet_hash` checks for annotations.
- **Clipboard context assembly (AI handoff)**: Markdown export deterministically formats only user-selected open annotations using the template:
  - Repository & Worktree heading (`## {repo_name} ({branch_or_short_sha} @ {worktree_name})` — using detached `HEAD` short SHA when not on a named branch)
  - Per-file section (`### path/to/file.ext (L12-L18)`)
  - Fenced code context block from the anchored lines + user's Markdown comment beneath it.
- **File ownership & write rules**: `wa-diff` reads target repository files read-only except for two explicit user-initiated paths: (1) inline code editing (`FR-026`, `FR-027`, restricted to regular non-symlink files and gated by `O_NOFOLLOW` optimistic `(dev, ino, mtime_ns, byte_size, content_sha256)` validation + zero-temp-file in-place write), and (2) Git working-tree mutations executed through system `git` CLI or macOS Trash (`FR-015`–`FR-018`). `wa-diff` never creates auxiliary or temp files inside target repositories (`BR-005`).

## Human-in-the-Loop Controls

| Action | Risk | Autonomy level | Approver | Bound payload/evidence | Expiry/reapproval | Reversal |
|---|---|---|---|---|---|---|
| Read-only scan, Diff, Commit Graph, Blame, History, Viewed toggle, Annotation edit, Clipboard export | Low | Autonomous | Owner (`lim`) | Target repo/worktree/ref | None | Non-destructive / instant toggle |
| Stage / Unstage (file, hunk, line), Normal Commit, Complete resolved Merge/Revert Commit, Stash save/apply/pop, Fetch, Pull, Normal Push, Switch clean branch/worktree, Open external editor | Low–Medium | User-initiated single-click | Owner (`lim`) | Selected files/hunks, commit message, target remote/ref | Per action | Unstage, `git reset --soft`, Stash pop/save, conflict handoff/abort |
| Commit Amend (unpushed `HEAD` vs already-pushed `HEAD`) | Medium–High | Single-click for unpushed `HEAD`; **explicit confirmation with rewrite warning** if `HEAD` is already pushed to upstream | Owner (`lim`) | Current `HEAD` SHA, upstream push status, new commit message | Per action | `git reflog` recovery |
| Inline code edit save (clean disk baseline) | Medium | User-initiated (`Cmd+S`) | Owner (`lim`) | File path + `O_NOFOLLOW` fd `(dev, ino, mtime_ns, size, sha256)` verified identical | Re-verified on every save | Editor undo (`Cmd+Z`) or Git Discard |
| Discard tracked uncommitted changes (hunk or file) | High (loss of uncommitted edits) | Explicit confirmation modal | Owner (`lim`) | Exact repo, worktree, file paths, `+ins/-del` count, and notice when staged hunks remain untouched | Single execution; no "don't ask again" bypass for multi-file discard | Irreversible for unstaged edits (warned explicitly) |
| Discard untracked file(s) / directory | Medium–High | Explicit confirmation modal | Owner (`lim`) | Exact paths + notice: "Move to macOS Trash" | Single execution | Recoverable from macOS Trash (`BR-003`) |
| `git revert` commit / Stash Drop / Branch delete / Clean Worktree delete / Conflict Abort | Medium–High | Explicit confirmation modal | Owner (`lim`) | Commit SHA+subject / stash summary / branch merge status / worktree path | Single execution | New revert commit or `git reflog` recovery |
| `git push --force-with-lease` | High (rewrites remote branch tip) | Strong confirmation dialog | Owner (`lim`) | Exact remote + branch name + local vs remote commit delta + explicit confirmation control | Single execution; re-checks lease at push time | Remote reflog / local reflog |
| Delete dirty or unmerged Worktree (`--force`) | High (permanent loss of dirty worktree state) | Intercepted by default; requires strong confirmation | Owner (`lim`) | List of uncommitted/untracked/unpushed items + explicit force-delete confirmation (`BR-004`) | Single execution | Irreversible for uncommitted files (warned explicitly) |
| Inline edit save when disk changed externally | High (clobbering external AI agent/IDE edit) | Blocked; explicit conflict resolution prompt | Owner (`lim`) | Disk vs buffer timestamp/diff summary; choices: Reload Disk, Copy Draft, or Strong-Confirmed Overwrite | Single save attempt | Reload Disk preserves external work; Overwrite is explicit |
| Bare `git push --force` / Built-in Merge, Rebase, Cherry-pick / Inline edit symlink | High / Out of scope | Prohibited (`BR-002`, `BR-005`) | Not applicable | Blocked by architecture | Never allowed in v1 | Not applicable |

## Security, Privacy, and Compliance

- `SEC-004`: **WebView hardening & CSP**: The Tauri `WKWebView` shall enforce a strict Content Security Policy forbidding remote origins (`default-src 'self'`, `connect-src 'none'` / Tauri IPC only, `worker-src 'self' blob:` for Shiki Web Workers, `img-src 'self' asset: blob: data:` for local raster previews), disable arbitrary external URL navigation inside the app window, and sanitize all rendered repository text, commit messages, file names, and user Markdown annotations against XSS before DOM insertion.
- `SEC-005`: **Zero command injection**: Every subprocess call (`git`, external editor launcher, login shell probe) shall pass arguments strictly as OS argv vectors without invoking `/bin/sh -c` on user- or repo-supplied strings (such as branch names, file paths, or commit messages). Special Git arguments shall use `--` pathspec separators and `--end-of-options` where applicable to prevent flag injection from filenames starting with `-`.
- `SEC-006`: **Zero telemetry & secret redaction**: `wa-diff` shall emit zero telemetry or background network calls; local log writers shall scrub embedded credentials from remote URLs and never log SSH/GPG environment secrets or full source file contents.

## Infrastructure and Deployment

- **Environment & packaging**: Local macOS `.app` bundle built for Apple Silicon (`aarch64-apple-darwin`, targeting macOS 15+ Sequoia / verified on macOS 26.5.1) via Tauri v2 CLI + Cargo + Bun/Vite. Installed directly into `/Applications/wa-diff.app` for personal daily use (no App Store sandbox or paid notarization infrastructure required for v1 personal local use; ad-hoc local signing suffices).
- **One-time developer toolchain prerequisite**: Install Rust toolchain (`rustup` stable with `aarch64-apple-darwin` target) alongside existing Xcode Command Line Tools (`Swift 6.3.3` / `clang`), Node `v26.13.0`, and Bun `1.3.5`.
- **Network & cloud infrastructure**: None (zero servers, zero cloud databases, zero SaaS dependencies).
- **Local storage & backup paths**:
  - Application state DB: `~/Library/Application Support/wa-diff/wa-diff.db`
  - Pre-migration backups: `~/Library/Application Support/wa-diff/backups/`
  - Diagnostic logs: `~/Library/Logs/wa-diff/`

## Scalability, Reliability, Performance, and Cost

- `NFR-001`: **30-Repository Benchmark Fixture & Cold Start**: Against a standardized local 30-repository benchmark fixture (30 conventional local Git repositories on APFS, 100–5,000 tracked files each, with at least 3 active linked worktrees and 10 dirty repositories totaling ~100 modified files), cold start from process launch to interactive Radar Sidebar with live repo statuses shall complete in **≤ 2.0 seconds** (p95 over 5 cold runs).
- `NFR-002`: **Incremental External-Change Refresh Latency**: When an external process writes/modifies files or creates a commit in any tracked repository/worktree within the 30-repository fixture, `wa-diff` shall detect, re-query only the affected worktree, and reflect updated Radar counts, Diff hunks, and `Viewed` staleness in the UI in **≤ 2.0 seconds** (p95).
- `NFR-003`: **Combined Idle `phys_footprint` Ceiling (Stop-Loss Gate)**: Under the 30-repository fixture after initial scan completes and the app rests idle (with a typical 500-line diff open), **summed macOS `phys_footprint` (matching macOS Activity Monitor "Memory", measured via `proc_pid_rusage` / `footprint` CLI) across the `wa-diff` Rust process AND all associated `com.apple.WebKit.*` helper processes (`WebContent`, `Networking`, `GPU`)** shall remain **≤ 300 MB**. **Mandatory architectural stop-loss**: an early Tauri v2 + `@pierre/diffs` + 30-repo benchmark prototype shall verify `NFR-001`–`NFR-003` before full feature implementation; failing any threshold halts buildout and triggers architecture re-selection or owner-approved re-scoping.
- `NFR-004`: **Diff Scrolling & Large-File Degradation**: Scrolling a conventional 2,000-line multi-file diff shall maintain smooth interactive responsiveness without main-thread stalls > 100 ms; files exceeding 2 MB, diffs exceeding 10,000 changed lines, or minified lines > 2,000 chars shall degrade automatically to summary cards (`FR-007`).
- `NFR-005`: **Concurrency & Fault Isolation**: Errors, missing paths, slow hooks, or `.git/index.lock` contention in one repository shall never crash the application, hang the UI, or block refreshes/operations in other repositories.
- `NFR-006`: **Platform Compatibility**: Target macOS 15.0+ on Apple Silicon (`arm64`) with Apple Git 2.39+ (verified on macOS 26.5.1, Apple Git 2.50.1). Intel (`x86_64`) and Windows/Linux are explicitly excluded (`DEC-003`).
- `NFR-007`: **Operating Cost & License Compliance**: Zero recurring monetary cost (no paid APIs, cloud hosting, or subscriptions); all Rust (Cargo) and JS/TS (npm/Bun) dependencies shall use permissive or standard open-source licenses compatible with local personal desktop builds.

## Observability and Operations

- `OBS-001`: **Structured local logging**: Rust backend shall write rotating structured logs (JSON or structured key-value lines, max 10 MB × 3 files) to `~/Library/Logs/wa-diff/` capturing startup timing, scan/refresh durations, Git command latency/exit codes, watcher events, and structured error codes with automatic credential redaction (`SEC-006`).
- `OBS-002`: **In-App Git Activity & Diagnostics Drawer**: `wa-diff` shall include a lightweight collapsible Diagnostics / Git Command Log panel displaying recent Git commands, durations, stderr output (including full Hook failure logs), current watched repo count, and live combined macOS `phys_footprint` readout (`wa-diff` + `com.apple.WebKit.*` helpers) for rapid self-diagnosis and benchmark verification.
- `OBS-003`: **Crash & Lock Diagnostics**: Uncaught frontend render errors shall be caught by an Error Boundary offering one-click reload without losing SQLite-persisted notes/viewed state; persistent `.git/index.lock` or auth failures shall present actionable diagnostic hints (resolved lock file path, `PATH`/`SSH_AUTH_SOCK` status).

## AI Evals and Quality Assurance

- **AI Evals**: Not applicable — v1 contains no LLM, prompt pipeline, or embedded AI agent runtime.
- **Quality Assurance & Verification Strategy**:
  - **Verification levels required** (concrete test implementation files are deferred to `plan.md`):
    - `Unit`: Diff parser (`-z` path parsing, hunk/reverse-patch builder), canonical `scope_key`, `diff_sha256` and `snippet_hash` invalidation logic, Markdown export formatter (incl. detached `HEAD`), path-traversal/argument-injection guards, dirty-worktree state classifier.
    - `Integration`: Real local temp Git repositories and linked worktrees exercising `GitExecutor` (`GIT_OPTIONAL_LOCKS=0`, per-common-git-dir write mutex, `git rev-parse --git-path`, `.git/index.lock` fault injection, failing `pre-commit`/`commit-msg` hooks, `Pull`/`revert`/`Stash pop` merge conflict generation & resolved-conflict commit completion, `git push --force-with-lease` against a local bare remote, macOS Trash move for files/dirs, `O_NOFOLLOW` inline-edit conflict blocking, `FSEvents` debounce/overflow & non-local volume downgrade, and SQLite WAL persistence/`Relocate` cascade/housekeeping/migration backup).
    - `Functional`: End-to-end Tauri IPC and UI component behavior across all 8 capabilities (All-Dirty aggregation sharing `scope_key = uncommitted`, scope switching, Viewed auto-invalidation & stage invariance, Outdated annotation preservation, Commit Graph custom Canvas/SVG filtering, Blame/file-line history incl. `Files` tab, Split vs Unified CodeMirror 6 inline edit & unsaved-draft guard, Error Boundary crash reload, HIL confirmation dialogs).
    - `Smoke` & `E2E`: Packaged macOS `.app` startup, 30-repository fixture benchmark verifying `NFR-001`–`NFR-003` (cold start ≤ 2 s, refresh ≤ 2 s, summed `phys_footprint` ≤ 300 MB), license/zero-paid-endpoint audit (`NFR-007`), and full multi-repo review-to-export-to-commit user flow.
    - `Regression`: Concurrent external-writer stress tests confirming zero `.git` corruption, zero silent overwrites, zero metadata/temp files left in target repos, and zero bare `--force` invocations.
    - `Manual`: 14-day real-world dogfooding by `lim` across personal 5–30 repositories replacing GitHub Desktop.
- **Unchanged-behavior regression boundary**: Automated integration/regression checks shall assert after every test run that target repositories pass `git fsck --no-progress`, contain zero unexpected untracked `wa-diff` or temp swap files, preserve untouched Git hooks/configs, and retain staged state + commit draft after simulated hook rejections.

## Compatibility, Migration, Rollout, and Rollback

- **Existing commitments**: 100% compatibility with standard Git repositories, linked worktrees, user `.gitconfig`, hooks, SSH/Keychain auth, and concurrent usage alongside IntelliJ IDEA, OpenIDEA, VS Code, Orca, and terminal `git`.
- **Data migration**: SQLite `PRAGMA user_version` manages schema upgrades automatically with mandatory pre-migration snapshot backup (`DR-004`).
- **Rollout**: Personal local rollout starting with the 30-repo performance benchmark prototype, followed by dogfooding on real repositories alongside GitHub Desktop, and retiring GitHub Desktop once the 14-day replacement validation passes.
- **Rollback**: Because `wa-diff` stores zero private state inside target repositories and uses standard Git CLI exclusively, rollback is instant and zero-risk: simply close/remove `wa-diff.app` and resume using GitHub Desktop or `git` CLI; SQLite state can be rolled back to any timestamped backup in `~/Library/Application Support/wa-diff/backups/`.

## Acceptance Scenarios

- `AC-001` verifies `FR-001, FR-002, FR-003, NFR-001` (`Smoke`, `E2E`): Given the 30-repository local benchmark fixture (with ≥ 3 active linked worktrees and 10 dirty repos), when `wa-diff` cold starts, the Radar Sidebar becomes interactive with accurate branch/detached-SHA, dirty count, `+ins/-del`, and ahead/behind badges in ≤ 2.0 s, and filtering by `Dirty Only` isolates the 10 dirty repos/worktrees immediately.
- `AC-002` verifies `FR-004, FR-006, NFR-004` (`Functional`, `E2E`): Given uncommitted edits across at least 2 repositories and 2 linked worktrees, when the user selects **All Dirty Overview**, all changed files appear in one grouped tree and continuous virtualized diff stream supporting Split/Unified toggle, syntax + word-level diff, unchanged collapse, whitespace/wrap toggle, and `F7`/`Shift+F7` navigation without main-thread stalls > 100 ms.
- `AC-003` verifies `FR-005, FR-007, BR-006` (`Functional`, `Integration`): Given a repository with multiple branches, commits, a binary/LFS file, a symlink, a > 2 MB file, and a dirty submodule, when the user switches across `Uncommitted`, `Branch vs Base`, `Commits`, and `Compare Refs`, accurate diffs render for code files while oversized/binary/LFS/symlink/submodule entries render safe fallback cards without freezing, inline-editing symlinks, or mutating submodules.
- `AC-004` verifies `FR-004, FR-009, FR-010, FR-011, DR-002, NFR-002` (`Integration`, `E2E`): Given 3 modified files across 2 worktrees where files A and B are marked `Viewed` in All Dirty Overview (verified reflected in single-worktree `Uncommitted` and persisted across restart), staging a hunk of file B leaves file B `Viewed`, while an external process editing file A refreshes within ≤ 2.0 s, resets file A to `Needs Re-review (Stale)`, and keeps file B `Viewed`.
- `AC-005` verifies `FR-012, FR-013, FR-014, DR-003, IR-005` (`Functional`, `Integration`): Given open inline and multi-line review annotations across 2 repositories/worktrees (including one detached `HEAD` worktree), when the user exports feedback to clipboard, the clipboard contains valid grouped Markdown with repo/worktree/branch-or-SHA headers, file paths, line ranges, fenced snippets, and comments; if an external edit alters an annotated snippet before export, that note transitions to `Outdated` while retaining its original snippet and comment text.
- `AC-006` verifies `FR-015, FR-016, BR-003, IR-005` (`Integration`, `Functional`): Given a partially-staged tracked file, another unstaged tracked hunk, an untracked file, and an untracked directory in a worktree, when the user stages/unstages individual hunks, commits, discards the unstaged tracked hunk after confirmation (leaving staged index hunks untouched when partially staged), and discards the untracked file and directory after confirmation, Git history reflects only committed changes and the untracked items are recoverable in macOS Trash.
- `AC-007` verifies `FR-015, FR-016, FR-017, BR-001, BR-002` (`Integration`, `Regression`): Given a local repo connected to a local bare remote, when the user executes Stash save/apply/pop/confirmed-drop, confirmed `git revert`, Commit Amend (triggering a rewrite warning when amending an already-pushed `HEAD`), Fetch/Pull/Push, and strong-confirmed `--force-with-lease`, all operations succeed cleanly; bare `git push --force` is never offered or executed, and canceling any confirmation leaves repository state untouched.
- `AC-008` verifies `FR-018, BR-004` (`Integration`, `Functional`): Given a repository with a clean linked worktree and a dirty linked worktree, when the user creates/switches/deletes branches and deletes the clean worktree after normal confirmation, it succeeds; attempting to delete the dirty worktree is intercepted with an explicit dirty/unmerged impact summary and only proceeds if the user completes strong force-delete confirmation.
- `AC-009` verifies `FR-019, FR-020, IR-001, NFR-005, OBS-002` (`Integration`, `Regression`): Given simulated failure conditions across both a main repo and a linked worktree—(a) a rejecting `pre-commit` hook, (b) a live `index.lock` resolved via `git rev-parse --git-path`, and (c) a `Pull`/`revert`/`Stash pop` merge conflict—`wa-diff` preserves staged changes and commit draft on hook failure while displaying full stderr, retries and reports the exact lock path without deleting `index.lock`, flags conflicted files with external handoff + confirmed abort, and transitions to `Ready to Complete Merge / Revert` once unmerged paths are resolved externally.
- `AC-010` verifies `FR-022, FR-023` (`Functional`, `Integration`): Given a multi-branch repository with ≥ 250 commits and 2 linked worktrees, when the user opens `Commit Graph`, paginated branch lanes and worktree/WIP indicators render accurately via the virtualized Canvas/SVG renderer, filtering by author/message/path/branch/worktree narrows results cleanly, and clicking any commit displays its full diff.
- `AC-011` verifies `FR-008, FR-024, FR-025` (`Functional`, `Integration`): Given both modified files in Diff view and unchanged files in the `Files` tree tab, when the user toggles Git Blame and opens File History or Selected-Line History (`git log -L`), accurate authorship and historical commits render and link directly to their commit diffs.
- `AC-012` verifies `FR-026, FR-027, BR-001, BR-005` (`Integration`, `Regression`): Given a regular working-tree text file opened in on-demand `CodeMirror 6` inline edit mode (verifying Split left-pane reference + right-pane editor, Unified single-pane + Preview Diff toggle, partially-staged working-tree notice, and unsaved-draft navigation guard), saving when disk is unchanged performs an `O_NOFOLLOW` verified in-place write creating zero temp files in the target repo; saving after an external process edits or replaces the file is blocked with an explicit conflict prompt (Reload Disk / Copy Draft / Strong-Confirmed Overwrite).
- `AC-013` verifies `FR-021, IR-002, IR-004` (`Integration`, `Manual`): Given `wa-diff` launched as a standalone macOS `.app` from Finder/Dock (without an interactive terminal parent), `EnvResolver` inherits allowlisted login-shell `PATH` and `SSH_AUTH_SOCK` so remote Fetch/Push and Homebrew hooks succeed without logging secrets, and clicking `Open in External Editor` opens the exact file and line in the user's configured IDE (`IntelliJ IDEA`/`OpenIDEA`/`VS Code`).
- `AC-014` verifies `SEC-001, SEC-002, SEC-003, SEC-004, SEC-005, SEC-006, BR-005, DR-001, DR-004, OBS-001` (`Integration`, `Regression`): Security and isolation checks confirm zero metadata/temp files written inside target repos (`git status` clean and `git fsck` clean), path-traversal and flag-injection filenames (e.g. `-evil.txt`, `spaces & quotes.ts`) handled safely without command injection, `wa-diff.db` created with `0600` permissions + pre-migration backup, CSP blocking remote origins while allowing local Shiki workers/image previews, and logs redacting embedded URL credentials.
- `AC-015` verifies `NFR-003, NFR-006, OBS-002` (`Smoke`, `E2E`): Measuring summed macOS `phys_footprint` (`proc_pid_rusage` / `footprint` CLI, matching Activity Monitor "Memory") across the `wa-diff` Rust binary and all associated `com.apple.WebKit.*` processes on macOS `arm64` under the 30-repository fixture with a 500-line diff open confirms idle total `phys_footprint` ≤ 300 MB.
- `AC-016` verifies `FR-001, FR-004, FR-010, FR-014, FR-015, FR-017` (`Manual`): Over a continuous 14-day real-world dogfooding period across `lim`'s 5–30 personal repositories and AI agent worktrees, all daily multi-project review, annotation export, and local Git operations succeed inside `wa-diff` without needing to open GitHub Desktop.
- `AC-017` verifies `IR-003, FR-009` (`Integration`, `Functional`): Given an active `FSEvents` watcher on local APFS test repos plus a simulated non-local volume flag, rapid burst writes inside `node_modules` and ignored paths emit zero spurious Git rescans, bursts in tracked files coalesce across the 250 ms per-worktree debounce window, simulated watcher overflow triggers a single coalesced rescan, and the non-local repo automatically downgrades to manual-refresh mode with a visible indicator.
- `AC-018` verifies `DR-005, DR-002, DR-003, FR-001` (`Integration`): Given a repository containing `open`, `outdated`, and > 90-day `resolved` annotations plus `Viewed` states, running housekeeping prunes only stale/expired `resolved` entries while preserving 100% of `open` and `outdated` annotations; moving the repository on disk and invoking **Relocate** transactionally updates all `repos`, `viewed_states`, and `annotations` paths with zero orphaned data.
- `AC-019` verifies `OBS-003` (`Functional`, `Integration`): Injecting a synthetic frontend render exception triggers the Error Boundary recovery view and one-click reload without losing SQLite-persisted notes or `Viewed` state; simulating persistent `.git/index.lock` or missing SSH auth displays actionable diagnostic hints (resolved lock path and `PATH`/`SSH_AUTH_SOCK` probe status).
- `AC-020` verifies `NFR-007` (`Smoke`): Automated dependency license audit across Cargo and npm/Bun lockfiles plus static inspection confirms 100% open-source compatible licenses and zero paid external API/cloud endpoints.

## Decision Register

All 7 material architecture and behavioral decisions (`DEC-001`–`DEC-007`) were explicitly selected by `lim` during Spec Workshop Rounds 1–3 (2026-12-25) and are formally ratified on disk upon `lim`'s Human Approval of `spec.md` v0.2:

| ID | Decision | Status | Owner | Recommendation/choice | Evidence |
|---|---|---|---|---|---|
| `DEC-001` | Desktop application framework and UI/backend stack | Approved | `lim` | Tauri v2 (Rust backend + macOS system `WKWebView` + React/TypeScript) | Owner explicitly selected Tauri v2 in Spec Workshop Round 1 (2026-12-25); ratified on disk via Human Approval of `spec.md` v0.2 |
| `DEC-002` | Git engine and concurrent execution strategy | Approved | `lim` | System `git` CLI as single source of truth (`GIT_OPTIONAL_LOCKS=0` bounded read pool + per-common-git-dir serialized write mutex) | Owner explicitly selected System `git` CLI strategy in Spec Workshop Round 1 (2026-12-25); ratified on disk via Human Approval of `spec.md` v0.2 |
| `DEC-003` | Blame file scope, destructive recovery semantics, 30-repo `phys_footprint` perf bar, and platform target | Approved | `lim` | Lightweight `Files` tree for arbitrary file Blame/history; Discard untracked to macOS Trash; Dirty Worktree delete intercepted with strong-confirmed `--force`; 30-repo + summed macOS `phys_footprint` ≤ 300 MB; Apple Silicon (`arm64`, macOS 15+) only | Owner explicitly selected Safe & Flexible preset (Round 1) and `phys_footprint` metric (Round 3) on 2026-12-25; ratified on disk via Human Approval of `spec.md` v0.2 |
| `DEC-004` | Local persistence, Viewed invalidation, Annotation anchoring, and AI Markdown export | Approved | `lim` | SQLite WAL in `~/Library/Application Support/wa-diff/wa-diff.db`; canonical `uncommitted` scope shared across All Dirty & single-worktree views with working-tree-vs-`HEAD` `diff_sha256`; `snippet_hash` Outdated retention; grouped Markdown clipboard export | Owner explicitly approved recommended model (Round 2) and `uncommitted` fingerprint/sharing semantics (Round 3) on 2026-12-25; ratified on disk via Human Approval of `spec.md` v0.2 |
| `DEC-005` | Multi-project/worktree UX layout, Diff/Inline-edit rendering pairing, and zero-temp-file save contract | Approved | `lim` | Multi-repo × Worktree Radar + All-Dirty Aggregate View + Collapsible Commit Drawer; `@pierre/diffs` (review) + on-demand `CodeMirror 6` (Split right-pane / Unified single-pane); symlink read-only + `O_NOFOLLOW` verified in-place write | Owner explicitly approved layout/pairing (Round 2) and Split/Unified edit & `O_NOFOLLOW` zero-temp-file write contract (Round 3) on 2026-12-25; ratified on disk via Human Approval of `spec.md` v0.2 |
| `DEC-006` | macOS GUI env inheritance, external editor handoff, and Git edge features | Approved | `lim` | Startup allowlisted login-shell env probe (`PATH`/`SSH_AUTH_SOCK`/`GNUPGHOME`); auto-detect IDEA/OpenIDEA/VS Code/Antigravity/iTerm2; Submodules read-only indicator, LFS pass-through card, network volumes manual-refresh fallback | Owner explicitly approved recommended boundaries in Spec Workshop Round 2 (2026-12-25); ratified on disk via Human Approval of `spec.md` v0.2 |
| `DEC-007` | Commit Graph visualization renderer | Approved | `lim` | Custom Canvas/SVG virtualized lane renderer consuming paginated DAG JSON from `GitExecutor` | Owner explicitly approved custom Canvas/SVG virtualized lane renderer in Spec Workshop Round 3 (2026-12-25); ratified on disk via Human Approval of `spec.md` v0.2 |

### DEC-001 — Desktop Application Framework and Stack
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: Which desktop framework and UI/backend stack best satisfies the ≤ 2 s cold start, ≤ 2 s refresh, and ≤ 300 MB idle `phys_footprint` guardrails while delivering all 8 v1 capabilities cleanly on macOS?
- **Drivers**: Hard performance guardrails (`NFR-001`–`NFR-003`), absence of Xcode on host (`Swift 6.3.3` CLT only), need for rich Split/Unified word-level Diff + syntax highlighting + inline editing + Commit Graph.
- **Options considered**: (1) Tauri v2 (Rust + macOS `WKWebView` + React/TS); (2) Pure Swift (`SwiftUI` + `AppKit` via SwiftPM); (3) Electron (Node/TS + Chromium + React); (4) Rust GPUI.
- **Recommendation / Choice**: **Tauri v2** (reuses macOS `WKWebView` for low RAM/fast startup, Rust for native FSEvents/concurrency/SQLite, React/TS for rich diff & editing components).
- **Tradeoffs**: Gains 50%+ lower idle memory vs Electron and drastically faster UI engineering vs pure AppKit without Xcode; requires one-time Rust install and careful WKWebView memory discipline (LRU diff cache, virtualized scrolling).
- **Consequences**: Backend/frontend communicate over typed Tauri IPC; memory benchmarks sum `phys_footprint` across Rust + all `com.apple.WebKit.*` processes.
- **Validation/exit trigger**: Early 30-repo prototype benchmark (`NFR-001`–`NFR-003`); failing ≤ 300 MB `phys_footprint` or ≤ 2 s halts full buildout for architecture re-evaluation.
- **Human decision evidence**: Explicitly selected by `lim` in Spec Workshop Round 1 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

### DEC-002 — Git Engine and Concurrency Strategy
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: Should `wa-diff` execute Git operations purely via system `git` CLI or via a `libgit2` + CLI hybrid?
- **Drivers**: 100% compatibility with `git worktree`, Git hooks, SSH/Keychain credentials, GPG signing, and concurrent AI agent safety (`.git/index.lock`).
- **Options considered**: (1) System `git` CLI single source of truth (`GIT_OPTIONAL_LOCKS=0` read pool + per-common-git-dir write mutex); (2) `libgit2`/`git2-rs` for reads + CLI for writes/network.
- **Recommendation / Choice**: **System `git` CLI as single source of truth** with bounded concurrent read pool (≤ 8) and per-common-git-dir serialized write mutex.
- **Tradeoffs**: Eliminates dual-engine divergence bugs on `.gitignore`, worktrees, hooks, and SSH configs; incurs small subprocess spawn latency (5–15 ms per status on Apple Silicon, easily within ≤ 2 s across 30 repos).
- **Consequences**: All read invocations set `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0`; state/lock paths use `git rev-parse --git-path`; paths use `-z` output and `--` separators.
- **Validation/exit trigger**: If 30-repo scan exceeds 2 s despite concurrency tuning, evaluate selective read-only `gitoxide` (`gix`) acceleration behind the same `GitService` trait.
- **Human decision evidence**: Explicitly selected by `lim` in Spec Workshop Round 1 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

### DEC-003 — Blame Entry Scope, Destructive Recovery, `phys_footprint` Bar, and Platform Target
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: Resolve the carried-over behavioral, recovery, memory-accounting, and platform boundaries from approved `intent.md`.
- **Drivers**: Safety against accidental data loss, unambiguous macOS acceptance bars for `NFR-001`–`NFR-003`, and single-machine Apple Silicon focus.
- **Options considered**: (1) Safe & Flexible preset (`Files` tree, untracked Discard to Trash, dirty Worktree intercepted + strong-confirmed force-delete, 30-repo + summed macOS `phys_footprint` ≤ 300 MB, arm64 macOS 15+); (2) Minimal Focused preset (no unchanged file browsing, hard-ban dirty worktree delete) or POSIX RSS metric.
- **Recommendation / Choice**: **Safe & Flexible preset with canonical macOS `phys_footprint` metric**.
- **Tradeoffs**: Slightly more UI surface (`Files` tree + force-delete confirmation dialog) in exchange for complete Blame/history utility and authentic Activity Monitor-aligned memory gating.
- **Consequences**: `FR-008`, `BR-003`, `BR-004`, `NFR-001`–`NFR-003`, and `NFR-006` lock these exact semantics.
- **Validation/exit trigger**: Revisit Intel compatibility only if owner later needs an `x86_64` Mac.
- **Human decision evidence**: Explicitly selected by `lim` in Spec Workshop Round 1 and Round 3 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

### DEC-004 — Local Persistence, Viewed Fingerprinting, Annotation Anchoring, and Export
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: How should `Viewed` progress, review annotations, and AI feedback export persist and react to external edits or staging?
- **Drivers**: Zero target-repo pollution (`BR-005`), unified All-Dirty/Uncommitted state, reliable re-review alerts without false resets on hunk staging, zero lost human review notes.
- **Options considered**: (1) Local SQLite WAL + canonical `uncommitted` `scope_key` + working-tree-vs-`HEAD` `diff_sha256` + `snippet_hash` Outdated retention + transactional `Relocate` cascade + grouped Markdown clipboard export; (2) Flat JSON files, per-view separate keys, or repo-local dotfile storage.
- **Recommendation / Choice**: **Local SQLite WAL with unified `uncommitted` key, working-tree-vs-`HEAD` fingerprinting, and grouped Markdown clipboard export**.
- **Tradeoffs**: ACID crash safety and frictionless cross-view continuity with zero repo clutter; notes remain local-only (not synced across machines).
- **Consequences**: Defines `DR-001`–`DR-005` and `FR-010`–`FR-014`.
- **Validation/exit trigger**: Export template customization can be extended later in settings without breaking SQLite schema.
- **Human decision evidence**: Explicitly approved by `lim` in Spec Workshop Round 2 and Round 3 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

### DEC-005 — Core Workspace Layout, Diff/Inline-Edit Pairing, and Zero-Temp-File Save Contract
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: How should cross-project/worktree diffs be surfaced, which components power Diff vs inline editing (in Split and Unified views), and how should inline saves reconcile safety with `BR-005`?
- **Drivers**: Solving GitHub Desktop's single-repo dropdown bottleneck and permanent commit-box clutter while delivering fast multi-file review, intuitive Split/Unified editing, and zero temp files in target repos.
- **Options considered**: (1) Radar + All-Dirty + Collapsible Commit Drawer + `@pierre/diffs` (review) + on-demand `CodeMirror 6` (Split right-pane / Unified single-pane) + symlink read-only + `O_NOFOLLOW` verified safe in-place write; (2) `CodeMirror 6` (`@codemirror/merge`) everywhere or same-dir `temp + rename` atomic write.
- **Recommendation / Choice**: **Option 1 (`@pierre/diffs` + on-demand `CodeMirror 6` + `O_NOFOLLOW` zero-temp-file in-place write)**.
- **Tradeoffs**: Eliminates concurrent `git add .` temp-file races and preserves POSIX permissions/inodes cleanly; accepts minor power-loss mid-write caveat (recoverable via Git) and brief view transition when toggling Edit mode.
- **Consequences**: Diff viewer and inline editor live behind clean component interfaces; `FR-026`, `FR-027`, and `BR-005` are mutually consistent.
- **Validation/exit trigger**: If `@pierre/diffs` exhibits WKWebView rendering/memory issues during the early prototype benchmark, fall back to `CodeMirror 6` (`@codemirror/merge`) with owner confirmation.
- **Human decision evidence**: Explicitly approved by `lim` in Spec Workshop Round 2 and Round 3 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

### DEC-006 — macOS GUI Environment Inheritance, External Handoff, and Git Edge Features
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: How should standalone GUI launches inherit terminal Git/SSH/GPG environments, detect local editors, and handle Submodules, LFS, and network-mounted volumes?
- **Drivers**: macOS GUI apps launched from Finder/Dock drop login-shell `PATH`/`SSH_AUTH_SOCK`; real repos may contain submodules, LFS pointers, or cloud-synced paths.
- **Options considered**: (1) Allowlisted startup login-shell env probe + auto-detected local IDE/terminal handoff + Submodule read-only indicator / LFS pass-through card / non-local volume manual-refresh downgrade; (2) Require recursive submodule writes or force users to launch from Terminal.
- **Recommendation / Choice**: **Option 1 (allowlisted env probe + clean edge degradation)**.
- **Tradeoffs**: Seamless Finder/Dock launches and safe degradation on edge repos without bloating v1 with recursive submodule state machines.
- **Consequences**: Defines `IR-002`, `IR-004`, `BR-006`, and `FR-007`/`FR-009`/`FR-021`.
- **Validation/exit trigger**: If user's login shell init script is abnormally slow (> 3 s), fall back cleanly to default Homebrew/system paths and warn in Diagnostics (`OBS-002`).
- **Human decision evidence**: Explicitly approved by `lim` in Spec Workshop Round 2 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

### DEC-007 — Commit Graph Visualization Renderer
- **Status**: Approved
- **Decision owner**: `lim`
- **Decision required**: How should the interactive multi-branch Commit Graph (`FR-022`, `FR-023`) be rendered inside `WKWebView` without bloating memory?
- **Drivers**: Keeping combined `phys_footprint` ≤ 300 MB while supporting smooth scrolling over paginated commit histories, worktree pointers, WIP nodes, and custom macOS styling.
- **Options considered**: (1) Custom lightweight Canvas/SVG virtualized lane renderer consuming paginated DAG JSON from `GitExecutor`; (2) Third-party heavyweight charting or Git graph widget library.
- **Recommendation / Choice**: **Custom lightweight Canvas/SVG virtualized lane renderer**.
- **Tradeoffs**: Minimal memory overhead and full control over worktree/WIP indicators; requires focused lane-layout unit tests in `plan.md`.
- **Consequences**: Graph rendering stays decoupled behind a single view component consuming standard commit DAG payloads.
- **Validation/exit trigger**: If lane layout edge cases prove unexpectedly costly during implementation, evaluate a lightweight open-source DAG layout library with permissive license (`NFR-007`).
- **Human decision evidence**: Explicitly approved by `lim` in Spec Workshop Round 3 (2026-12-25); ratified on disk upon Human Approval of `spec.md` v0.2.

## Constraints, Dependencies, Assumptions, and Risks

- **Constraint**: Apple Silicon (`arm64`) macOS 15+ local desktop only; zero cloud backend, zero telemetry, zero credential storage; 30-repo upper-bound performance bar (cold start ≤ 2 s, refresh ≤ 2 s, summed macOS `phys_footprint` across `wa-diff` + `com.apple.WebKit.*` ≤ 300 MB); no bare `git push --force`; zero private metadata or temp swap files inside target repos.
- **Dependency**: One-time local installation of Rust (`rustup` stable, `aarch64-apple-darwin`) owned by `lim`/setup task; host Xcode Command Line Tools (`Swift 6.3.3` / `clang`), Node `v26.13.0`, Bun `1.3.5`, and Apple Git `2.50.1` (all observed present); user's existing macOS SSH agent, Keychain credential helper, and installed editors (`IntelliJ IDEA`, `OpenIDEA`, `VS Code`, `Antigravity IDE`, `iTerm 2`).
- **Assumption**: `A-SPEC-01` — `@pierre/diffs` (including open-source license and React 19 / Shiki Web Worker compatibility) runs cleanly and within the 300 MB combined `phys_footprint` budget inside macOS `WKWebView`. Validation: early benchmark prototype (`NFR-001`–`NFR-003`, `AC-015`, `AC-020`) before full buildout; owner: `lim`; decision point: early Implementation / Prototype gate.
- **Assumption**: `A-SPEC-02` — Owner's login shell startup (`zsh -l -c 'env -0'`) completes well under 3 s without interactive blocking prompts. Validation: integration test and local launch check (`AC-013`); owner: `lim`.
- **Assumption**: `A-SPEC-03` — Typical 5–30 tracked repositories fit within the 30-repo benchmark fixture profile (100–5,000 tracked files per repo on local APFS). Validation: benchmark against real workspace during `plan.md` prototype slice; owner: `lim`.
- **Risk**: **WKWebView `phys_footprint` growth under continuous All-Dirty review** (Medium likelihood / High impact) — rendering dozens of large Shiki-highlighted diffs simultaneously could push `com.apple.WebKit.WebContent` `phys_footprint` over 300 MB. Mitigation: strict virtualization, worker-based Shiki tokenization, LRU cache cap on loaded diff buffers, large-file summary cards (`FR-007`), and mandatory early benchmark stop-loss gate (`NFR-003`). Acceptance owner: `lim`.
- **Risk**: **8-capability v1 scope breadth** (Medium likelihood / Medium impact) — accepted explicitly in approved `intent.md`. Mitigation: `plan.md` shall preserve main-path priority (Benchmark Prototype + Multi-Repo/Worktree Radar + All-Dirty Diff + Viewed + Annotations + Core Git Ops first, followed by Commit Graph + Blame/History + Inline Edit) without shrinking v1 acceptance. Acceptance owner: `lim`.
- **Risk**: **WebKit / Safari CSS or keyboard-event quirks in `@pierre/diffs` or `CodeMirror 6`** (Low–Medium likelihood / Medium impact). Mitigation: verify directly inside Tauri `WKWebView` during early prototype; adapter interface preserves clean fallback to `CodeMirror 6` (`@codemirror/merge`). Acceptance owner: `lim`.
- **Risk**: **Concurrent `.git/index.lock` contention or external disk edits during inline editing** (Medium likelihood / High impact). Mitigation: `GIT_OPTIONAL_LOCKS=0` on all reads, per-common-git-dir write mutex, `git rev-parse --git-path` lock detection + bounded retry, and `O_NOFOLLOW` `(dev, ino, mtime_ns, size, sha256)` pre-save guard (`FR-027`). Acceptance owner: `lim`.
- **Risk**: **In-place inline-edit write power-loss window** (Very Low likelihood / Low impact) — accepted tradeoff of `BR-005` zero-temp-file cleanliness (`DEC-005`). Mitigation: `fsync` immediately after write; tracked code remains recoverable via Git. Acceptance owner: `lim`.
- **Risk**: **macOS `FSEvents` event storms during builds or AI batch writes** (Medium likelihood / Medium impact). Mitigation: ignore-list filtering, 250 ms per-worktree debounce coalescing, bounded read semaphore (≤ 8), overflow coalesced rescan (`IR-003`), and automatic manual-refresh fallback on non-local volumes. Acceptance owner: `lim`.

## Requirement Traceability

| Intent outcome | Requirements and decisions | Acceptance and verification evidence |
|---|---|---|
| Multi-project and multi-worktree panoramic overview & real-time awareness | `FR-001`, `FR-002`, `FR-003`, `FR-004`, `FR-009`, `IR-003`, `NFR-001`, `NFR-002`, `DEC-001`, `DEC-002`, `DEC-005`, `DEC-006` | `AC-001`, `AC-002`, `AC-004`, `AC-016`, `AC-017` |
| Review-grade Diff Viewer & arbitrary Ref/Branch/Commit comparison | `FR-005`, `FR-006`, `FR-007`, `BR-006`, `NFR-004`, `DEC-005`, `DEC-006` | `AC-002`, `AC-003` |
| Viewed progress tracking, cross-view unity & automatic re-review invalidation | `FR-010`, `FR-011`, `DR-001`, `DR-002`, `DEC-004` | `AC-004`, `AC-016`, `AC-018` |
| Inline review annotations, Outdated retention, Relocate cascade & AI Markdown export | `FR-012`, `FR-013`, `FR-014`, `DR-003`, `DR-005`, `IR-005`, `DEC-004` | `AC-005`, `AC-016`, `AC-018` |
| Daily local Git operations, safe destructive guards, conflicts & hook preservation | `FR-015`, `FR-016`, `FR-017`, `FR-018`, `FR-019`, `FR-020`, `FR-021`, `BR-001`, `BR-002`, `BR-003`, `BR-004`, `IR-001`, `IR-002`, `IR-004`, `IR-005`, `DEC-002`, `DEC-003`, `DEC-006` | `AC-006`, `AC-007`, `AC-008`, `AC-009`, `AC-013`, `AC-016` |
| Visual Commit Graph with worktree scoping & search | `FR-022`, `FR-023`, `DEC-002`, `DEC-007` | `AC-010` |
| Git Blame & single-file / selected-line historical evolution (incl. unchanged files) | `FR-008`, `FR-024`, `FR-025`, `DEC-003` | `AC-011` |
| Conflict-safe, zero-temp-file inline code editing in Diff view | `FR-026`, `FR-027`, `BR-001`, `BR-005`, `DEC-005` | `AC-012` |
| Local-only security, zero repo pollution, lightweight `phys_footprint`, license compliance & observability | `BR-005`, `DR-004`, `DR-005`, `SEC-001`, `SEC-002`, `SEC-003`, `SEC-004`, `SEC-005`, `SEC-006`, `NFR-003`, `NFR-005`, `NFR-006`, `NFR-007`, `OBS-001`, `OBS-002`, `OBS-003`, `DEC-001`, `DEC-003`, `DEC-004` | `AC-014`, `AC-015`, `AC-018`, `AC-019`, `AC-020` |

## Open Decisions

- **Blocking decisions**: None. All 7 material architecture, UX, and operational decisions (`DEC-001`–`DEC-007`) are explicitly confirmed by `lim` and ratified upon Human Approval of this exact `spec.md` version (`v0.2`).
- **Non-blocking (deferred to `plan.md`)**: Concrete vertical-slice delivery phasing (ensuring the 30-repo Tauri v2 + `@pierre/diffs` `phys_footprint` benchmark prototype gates full feature buildout, and core Radar + All-Dirty Diff + Viewed + Annotations + Git Ops precede Commit Graph + Blame/History + Inline Edit). Owner: `lim`; target decision point: Implementation Plan (`plan.md`).
- **Non-blocking (deferred to `plan.md` / early UI tuning)**: Exact visual theme tokens (light/dark macOS vibrancy palette), custom keymap preferences beyond core defaults (`Cmd+R`, `F7`/`Shift+F7`, `j`/`k`, `Cmd+Shift+A`, `Cmd+S`), and optional Markdown export template customization UI. Owner: `lim`; target decision point: Implementation Plan / UI iteration.

## Human Approval

- Decision: Approved
- Approver: lim
- Approved version: 0.2
- Approval evidence: Explicit user approval ("批准，并推进plan") on 2026-12-26 for evaluated spec.md v0.2 (sha256: b3fca95c6a0230dcd4494c7e63c84c32ac77e97a39961039edb1549bb874ee49; independent readiness-eval Round 2: 86/100, READY FOR HUMAN REVIEW), formally ratifying DEC-001 through DEC-007 on disk.
- Conditions and accepted risks: Carry into plan.md as mandatory implementation requirements: (1) IR-004 external tool discovery shall scan /Applications, ~/Applications, /System/Applications (or query macOS Launch Services by bundle ID) plus .app CLI paths so host iTerm 2, Terminal, and Finder are detected; (2) NFR-003/OBS-002/AC-015 macOS WebKit memory accounting shall attribute com.apple.WebKit.* helpers specifically to wa-diff via responsibility_get_pid_responsible_for_pid (not naive PPID traversal or user-wide summation); (3) FR-019 Stash apply/pop conflicts shall disable destructive Abort (preventing unsafe git reset --merge) and transition back to normal dirty state (preserving the stash entry on pop) once unmerged paths are resolved externally; (4) enforce the 5 Round-2 Nit defensive checks (non-LFS predicate in FR-026, >2 MB untracked size+mtime fingerprint cap in DR-002, unborn-HEAD fallback in Workflow 4/DR-002, CRLF preservation & non-UTF-8 read-only guard in FR-026, and lstat+parent realpath check for untracked symlink Trash in SEC-002/BR-003). Accepted risks: v1 8-capability scope breadth (mitigated via prototype benchmark gate + main-path priority in plan.md), O_NOFOLLOW in-place write power-loss window (recoverable via Git), and early 30-repo benchmark stop-loss trigger.

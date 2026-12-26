# wa-diff v1 Release & Rollout Checklist (macOS Apple Silicon)

- **Ticket**: `wa-diff-v1` (`TASK-013` / `EN-004`)
- **Target Host**: macOS 15.0+ Apple Silicon (`aarch64-apple-darwin`; verified on macOS 26.5.1, Apple Git 2.50.1)
- **Owner**: `lim`
- **Status**: Ready for `TASK-014` (`Verifying`) — **DO NOT install into `/Applications/wa-diff.app` until `GATE-004` is explicitly approved by `lim`.**

---

## 1. Built Release Artifact & Pre-Release Verification Summary

- **Bundle Path**: `/Users/lim/workspace/code/unirain/wa-diff/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app`
- **Version / Bundle ID**: `0.1.0` / `local.lim.wa-diff` (`LSMinimumSystemVersion = 15.0`, `CFBundleExecutable = wa-diff`)
- **Architecture**: Native Apple Silicon thin Mach-O (`file`: `Mach-O 64-bit executable arm64`, `lipo -archs`: `arm64`)
- **Bundle Size**: `18.89 MiB` (`19M` on disk; executable `19,695,968` bytes)
- **Executable SHA-256**: `e44e94b7ef70a45e46886c62b86e7df680b791b00ad33cc3db526cc4e818ecd7`
- **Code Signature Status**: Clean ad-hoc bundle signature (`codesign --verify --deep --strict` passed: `valid on disk`, `satisfies its Designated Requirement`, `Identifier=local.lim.wa-diff`, `Info.plist entries=14`, `Sealed Resources version=2 rules=13 files=1`).
  - *Build & Sign Note*: Running bare `bun run tauri build --target aarch64-apple-darwin` without a signing identity leaves only an unbound linker signature (`Info.plist=not bound`). Always seal the bundle with ad-hoc signing immediately after building so Finder launches and macOS TCC Folder Access permissions bind cleanly to `local.lim.wa-diff`:
    ```bash
    export PATH="$HOME/.cargo/bin:$PATH"
    bun run tauri build --target aarch64-apple-darwin
    codesign --force --deep --sign - \
      src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app
    codesign --verify --deep --strict --verbose=2 \
      src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app
    ```

### License & Local-Only Privacy Audit (`AC-020`, `NFR-007`, `SEC-004`, `SEC-006`)
- Command: `scripts/audit/check_licenses.sh` → **Exit 0 (`AUDIT PASSED`)**
- **Cargo crates (`aarch64-apple-darwin`, `Cargo.lock`)**: `268` crates audited — 100% open-source compatible, `0` violations.
- **npm/Bun packages (`bun.lock` + `node_modules`)**: `288` packages audited (all direct `package.json` `dependencies` + `devDependencies` cross-checked) — 100% open-source compatible, `0` violations; `@pierre/diffs@1.7.3` verified `apache-2.0`.
- **Static URL & CSP audit**: `99` production source files scanned — `0` remote paid API or telemetry endpoints; strict CSP (`default-src 'self'`, `connect-src 'none'`) verified in `src-tauri/tauri.conf.json`.

### Release 30-Repository Benchmark Summary (`AC-015`, `NFR-001`–`NFR-004`)
Measured against the standardized 30-repo APFS fixture (30 repos, 34 worktrees including 4 linked worktrees, 10 dirty repos / 100 dirty files, 16,400 tracked files):

| Check | Requirement | Target | Release Result | Status |
|---|---|---:|---:|---|
| Embedded `.app` Direct Smoke (`wa-diff.app/Contents/MacOS/wa-diff`) | `NFR-001`–`NFR-004`, `A-SPEC-01` | ≤ 2,000 ms / ≤ 300 MB / ≤ 100 ms | Cold `1,380 ms`, Refresh `348 ms`, Rust `151.07 MB` (CLI `214.78 MB`), Scroll `1.00 ms`, Shiki Worker `1/1 ready` | **PASS** |
| Release 5-Run Cold Start (`--runs 5`) | `NFR-001` | ≤ 2,000 ms (p95) | p50 `779 ms` \| p95 **`1,367 ms`** \| max `1,367 ms` | **PASS** |
| Release 5-Run External Edit Refresh | `NFR-002` | ≤ 2,000 ms (p95) | p50 `333 ms` \| p95 **`339 ms`** \| max `339 ms` | **PASS** |
| Release 5-Run Idle 500-Line `phys_footprint` (Rust, 4 PIDs) | `NFR-003`, `AC-015` | ≤ 300.0 MB | p50 `151.91 MB` \| p95 `153.38 MB` \| max **`153.38 MB`** | **PASS** |
| Release 5-Run `/usr/bin/footprint` CLI Cross-Check (4 PIDs) | `NFR-003`, `AC-015` | ≤ 300.0 MB | p50 `213.10 MB` \| p95 `219.47 MB` \| max **`219.47 MB`** | **PASS** |
| Release 5-Run 2,000-Line Scroll Max Frame | `NFR-004` | ≤ 100.0 ms | p50 `1.0 ms` \| p95 `1.0 ms` \| max **`1.0 ms`** | **PASS** |

---

## 2. `AC-013` Standalone Finder / Dock Launch Verification Checklist

Run this manual verification directly from **Finder** (double-click the `.app` bundle — **do NOT** launch from an interactive terminal session so login-shell inheritance is genuinely tested):

- [ ] **1. Standalone Launch**: Open Finder, navigate to `wa-diff.app` (from `target/.../bundle/macos/` before `GATE-004`, or `/Applications/wa-diff.app` after `GATE-004`), and double-click to launch.
  - *If macOS blocks an ad-hoc locally built bundle on first launch*: right-click `wa-diff.app` → **Open** → confirm **Open** (or clear quarantine if ever transferred: `xattr -dr com.apple.quarantine /Applications/wa-diff.app`).
- [ ] **2. macOS TCC Folder Access Prompts**: Add a real workspace scan root (e.g. `~/workspace` or a folder under `~/Documents` / `~/Desktop`). When macOS displays *"wa-diff would like to access files in your ... folder"*, click **Allow**.
  - *If accidentally denied*: open **System Settings → Privacy & Security → Files and Folders → wa-diff** and toggle the folder back ON, then press `Cmd+R` in `wa-diff`.
- [ ] **3. Login-Shell Environment Probe (`IR-002`, `SEC-003`, `OBS-002`)**: Open the in-app **Diagnostics Drawer** and confirm:
  - `shell` matches your login shell (e.g. `/bin/zsh`), `probe_timed_out = false`, `probe_duration_ms < 3000`.
  - `PATH` present = `true` (includes `/opt/homebrew/bin` if installed) and `SSH_AUTH_SOCK` present = `true` (when `ssh-agent` is active).
  - Live `phys_footprint` shows `wa-diff` plus `com.apple.WebKit.{WebContent,Networking,GPU}` helpers totaling ≤ 300 MB.
  - Check `~/Library/Logs/wa-diff/wa-diff.log` contains zero environment secrets or raw credential tokens (`SEC-006`).
- [ ] **4. Real Git Auth & Hook Execution**: On a real local repository with a configured remote (SSH or macOS Keychain HTTPS):
  - Click **Fetch** and confirm remote refs update cleanly with exit code `0` in the Diagnostics Drawer.
  - Run a real commit (on a test/feature branch) in a repo with a Homebrew-backed hook or standard Git hook, and confirm **Push** succeeds using your existing SSH agent / macOS Keychain credentials (zero password prompts stored by `wa-diff`).
- [ ] **5. External Editor / Terminal / Finder Handoff (`FR-021`, `IR-004`)**:
  - Open **Workspace Settings → Default External Editor** and confirm installed host tools are auto-detected (`IntelliJ IDEA`, `OpenIDEA`, `Visual Studio Code`, `Antigravity IDE`, `iTerm 2`, `Terminal`, `Finder`).
  - Select your preferred default editor and click **Open in External Editor** on a specific diff line → verify the IDE opens the exact file at that line number.
  - Test **Open in Terminal** (`iTerm 2` / `Terminal`) and **Reveal in Finder** → verify the exact worktree directory / file opens cleanly.

---

## 3. Gated Installation into `/Applications/wa-diff.app` (`GATE-004`)

> **GATE-004 Prerequisite**: Execute the installation commands below **ONLY AFTER** `TASK-014` (`Verifying`: `independent-test` + read-only `implementation-check --expect-fingerprint`) passes and `lim` explicitly approves `GATE-004`.

`/Applications/GitHub Desktop.app` remains untouched side-by-side during rollout and dogfooding.

```bash
# 1. Verify the built bundle is intact and strictly signed before copying
APP_SRC="/Users/lim/workspace/code/unirain/wa-diff/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/wa-diff.app"
codesign --verify --deep --strict --verbose=2 "$APP_SRC"

# 2. Cleanly replace any prior /Applications/wa-diff.app while preserving macOS bundle metadata
rm -rf "/Applications/wa-diff.app"
ditto "$APP_SRC" "/Applications/wa-diff.app"

# 3. Re-verify signature and architecture at the installed location
codesign --verify --deep --strict --verbose=2 "/Applications/wa-diff.app"
lipo -archs "/Applications/wa-diff.app/Contents/MacOS/wa-diff"
```

Optional: Drag `/Applications/wa-diff.app` to the macOS Dock for one-click daily launch, then run the `AC-013` Finder/Dock Launch checklist above against `/Applications/wa-diff.app`.

---

## 4. Instant Zero-Risk Rollback Procedure

Because `wa-diff` uses standard system `git` CLI exclusively (`DEC-002`) and writes **zero** metadata or temporary swap files inside any tracked repository (`BR-005`), rollback back to GitHub Desktop is immediate and non-destructive:

1. **Quit `wa-diff`**: Press `Cmd+Q` (or `pkill -x wa-diff` if unresponsive).
2. **Remove Installed Bundle**:
   ```bash
   rm -rf "/Applications/wa-diff.app"
   ```
3. **Resume GitHub Desktop / `git` CLI**:
   ```bash
   open -a "/Applications/GitHub Desktop.app"
   ```
4. **Verify Target Repository Cleanliness (`BR-005`)**: Run in any tracked repository/worktree you reviewed with `wa-diff`:
   ```bash
   git status --ignored --short
   git fsck --no-progress
   ```
   Confirm zero unexpected `wa-diff` metadata files, zero stray temp swap files, and zero Git object/ref errors.
5. **Optional Complete Local Data Purge** *(skip if keeping notes/viewed history for a future upgrade)*:
   ```bash
   rm -rf "$HOME/Library/Application Support/wa-diff" "$HOME/Library/Logs/wa-diff"
   ```

---

## 5. Data Storage, Permissions & SQLite WAL Backup / Restore (`DR-001`, `DR-004`, `SEC-001`, `OBS-001`)

### Local File Paths & Security Permissions
| Artifact | Exact Path | Expected Permissions / Retention |
|---|---|---|
| App Support Directory | `~/Library/Application Support/wa-diff/` | `0700` (`drwx------`) |
| SQLite WAL Database | `~/Library/Application Support/wa-diff/wa-diff.db` (+ `-wal`, `-shm` while active) | `0600` (`-rw-------`); `PRAGMA user_version = 1` |
| Automatic Pre-Migration Backups | `~/Library/Application Support/wa-diff/backups/wa-diff-v<ver>-<ts>-<seq>.db` | Dir `0700`, files `0600`; auto-created with WAL checkpoint before any forward schema migration, retains latest 5 backups (`DR-004`) |
| Rotating Redacted Logs | `~/Library/Logs/wa-diff/wa-diff.log` (`.1`, `.2`) | Rotating JSON lines, max 10 MB × 3 files, automatic URL/token redaction (`OBS-001`, `SEC-006`) |

#### Verify Permissions
```bash
stat -f "%Lp %N" \
  "$HOME/Library/Application Support/wa-diff" \
  "$HOME/Library/Application Support/wa-diff/wa-diff.db"
# Expected:
# 700 /Users/lim/Library/Application Support/wa-diff
# 600 /Users/lim/Library/Application Support/wa-diff/wa-diff.db
```

#### Manual Snapshot Backup (Anytime)
```bash
mkdir -p "$HOME/Library/Application Support/wa-diff/backups"
chmod 700 "$HOME/Library/Application Support/wa-diff/backups"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
sqlite3 "$HOME/Library/Application Support/wa-diff/wa-diff.db" \
  ".backup '$HOME/Library/Application Support/wa-diff/backups/wa-diff-manual-${TS}.db'"
chmod 600 "$HOME/Library/Application Support/wa-diff/backups/wa-diff-manual-${TS}.db"
```

#### Step-by-Step Restore from Backup
```bash
# 1. Quit wa-diff completely so no active WAL writer holds open file descriptors
pgrep -x wa-diff && echo "STOP: Quit wa-diff (Cmd+Q) before restoring!" || echo "OK: wa-diff is stopped"

# 2. List available backups (oldest to newest)
ls -lh "$HOME/Library/Application Support/wa-diff/backups/"

# 3. Pick the backup file to restore (replace <BACKUP_FILE> with the chosen filename)
BACKUP="$HOME/Library/Application Support/wa-diff/backups/<BACKUP_FILE>"
DB="$HOME/Library/Application Support/wa-diff/wa-diff.db"

# 4. Preserve current DB before overwriting, remove stale WAL/SHM sidecars, and restore
cp -p "$DB" "${DB}.pre-restore.$(date -u +%Y%m%dT%H%M%SZ)"
rm -f "${DB}-wal" "${DB}-shm"
cp "$BACKUP" "$DB"
chmod 600 "$DB"

# 5. Verify SQLite integrity and schema version before relaunching wa-diff
sqlite3 "$DB" "PRAGMA integrity_check; PRAGMA user_version;"
# Expected: ok  and  1 (or matching schema version)
```

---

## 6. `AC-016` 14-Day Personal Dogfooding Tracker (GitHub Desktop Replacement)

### Core Daily Workflow Verification Checklist (Complete Across Real 5–30 Repos & AI Agent Worktrees)
- [ ] **Workspace Radar & All Dirty Overview** (`FR-001`–`FR-004`, `FR-009`): All personal repos and active linked worktrees update live via `FSEvents` (≤ 2 s) with accurate branch/detached-SHA, dirty counts, `+ins/-del`, ahead/behind, and conflict badges.
- [ ] **Multi-Scope Diff Review & Fallbacks** (`FR-005`–`FR-007`, `BR-006`): `Uncommitted`, `Branch vs Base`, `Commits`, and `Compare Refs` work smoothly in Split/Unified modes; large/binary/LFS/symlink/submodule entries degrade cleanly without UI stalls.
- [ ] **Viewed Tracking & Auto-Stale** (`FR-010`, `FR-011`, `DR-002`): Marking files `Viewed` stays synced between **All Dirty Overview** and single-worktree **Uncommitted**, survives restarts, stays `Viewed` across hunk staging/unstaging, and transitions to `Stale` automatically when an external AI agent modifies the file.
- [ ] **Inline Annotations & AI Feedback Export** (`FR-012`–`FR-014`, `DR-003`): Multi-line notes persist across restarts, mark `Outdated` (never lost) after external edits, and export clean grouped Markdown to clipboard for pasting directly back to AI coding agents.
- [ ] **Everyday Git Ops & Safety Guards** (`FR-015`–`FR-021`, `BR-001`–`BR-004`): Line/hunk Stage & Unstage, Commit/Amend (with pushed-HEAD warning), Hook failure stderr + draft preservation, confirmed Tracked Discard & Untracked Discard-to-Trash, Stash save/apply/pop/drop, `git revert`, Fetch/Pull/Push, strong-confirmed `--force-with-lease`, Branch & Worktree CRUD (dirty worktree guard), Conflict detection/external handoff/completion, and IDE handoff.
- [ ] **Deep Context & Safe Inline Editing** (`FR-008`, `FR-022`–`FR-027`, `BR-005`): Commit Graph filtering & commit inspection, `Files` tree + Blame + File/Line history (`git log -L`), and `CodeMirror 6` inline edits (Split & Unified) with `O_NOFOLLOW` disk-conflict blocking and zero stray temp files.

### 14-Day Dogfooding Log

| Day | Date | Tracked Repos / Linked WTs | Used GitHub Desktop? (`No` required) | Diagnostics `phys_footprint` (MB) | Key Workflows Exercised / Issues Observed |
|---:|---|---:|---|---:|---|
| 1 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 2 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 3 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 4 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 5 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 6 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 7 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 8 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 9 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 10 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 11 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 12 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 13 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |
| 14 | `____-__-__` | ___ / ___ | `[ ] No` / `[ ] Yes` | ___ MB | |

### `AC-016` Exit Criteria (Confirming GitHub Desktop Replacement)
1. **14 consecutive working days** completed using `/Applications/wa-diff.app` for daily multi-project review, AI annotation export, and local Git operations without needing to open GitHub Desktop.
2. **Zero data-loss or repo-corruption incidents**: zero silent overwrites, zero lost review notes or commit drafts on hook failures, and `git fsck --no-progress` clean across daily repositories.
3. **Sustained responsiveness & footprint**: cold start and external-edit refresh feel instant (≤ 2 s) and idle `phys_footprint` in Diagnostics Drawer remains ≤ 300 MB.
4. **Sign-off**: Once all criteria pass, `lim` signs off `AC-016` and retires `/Applications/GitHub Desktop.app` at personal discretion.

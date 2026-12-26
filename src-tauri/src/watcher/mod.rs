pub mod debounce;

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tokio::sync::broadcast;

use crate::diagnostics::DiagnosticsService;
use crate::ipc::types::{AppError, AppErrorCode, AppResult};

pub use debounce::{
    should_ignore_path, DebounceScheduler, WorktreeWatchEvent, DEFAULT_DEBOUNCE_WINDOW,
};

/// Predicate returning `true` when a path resides on a local filesystem volume (e.g. local APFS)
/// and `false` for non-local/network/cloud mounts (SMB, NFS, AFP, WebDAV, iCloud Drive).
pub type VolumeLocalityChecker = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

/// Registration outcome and watch state for a single worktree (`FR-009`, `AC-017`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchedWorktreeStatus {
    pub worktree_path: PathBuf,
    pub is_local_volume: bool,
    pub manual_refresh_only: bool,
    pub watching: bool,
}

#[derive(Debug, Clone)]
struct RegisteredWorktree {
    status: WatchedWorktreeStatus,
    linked_gitdir: Option<PathBuf>,
}

struct WatcherRouting {
    scheduler: Arc<DebounceScheduler>,
    registry: StdMutex<HashMap<PathBuf, RegisteredWorktree>>,
    diagnostics: Option<Arc<DiagnosticsService>>,
}

impl WatcherRouting {
    fn handle_raw_event(&self, event_res: notify::Result<Event>) {
        match event_res {
            Err(err) => {
                if let Some(ref diag) = self.diagnostics {
                    diag.log_warn("fswatcher_error", &format!("Watcher stream error: {err}"));
                }
                self.scheduler
                    .record_overflow(format!("watcher error: {err}"));
            }
            Ok(event) => {
                // Handle watcher rescan/overflow events BEFORE any path or event-kind filtering (`IR-003`).
                if event.need_rescan() || matches!(event.kind, EventKind::Other) {
                    let reason = event
                        .info()
                        .unwrap_or("watcher rescan/overflow")
                        .to_string();
                    if let Some(ref diag) = self.diagnostics {
                        diag.log_warn(
                            "fswatcher_rescan",
                            &format!("Scheduling coalesced rescan: {reason}"),
                        );
                    }
                    if event.paths.is_empty() {
                        self.scheduler.record_overflow(reason);
                    } else {
                        let matched = self.match_worktrees_for_paths(&event.paths);
                        if matched.len() == 1 {
                            self.scheduler
                                .record_worktree_rescan(matched[0].clone(), reason);
                        } else {
                            self.scheduler.record_overflow(reason);
                        }
                    }
                    return;
                }

                // Ignore read-only access notifications so background Git reads never trigger refresh loops.
                if matches!(event.kind, EventKind::Access(_)) {
                    return;
                }

                for path in &event.paths {
                    if should_ignore_path(path) {
                        continue;
                    }
                    if let Some(wt_path) = self.match_worktree_for_path(path) {
                        self.scheduler.record_change(wt_path, path.clone());
                    }
                }
            }
        }
    }

    fn match_worktrees_for_paths(&self, paths: &[PathBuf]) -> Vec<PathBuf> {
        let mut matched = Vec::new();
        for p in paths {
            if let Some(wt) = self.match_worktree_for_path(p) {
                if !matched.contains(&wt) {
                    matched.push(wt);
                }
            }
        }
        matched
    }

    fn match_worktree_for_path(&self, raw_path: &Path) -> Option<PathBuf> {
        let reg = self
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Some(wt) = find_longest_matching_worktree(&reg, raw_path) {
            return Some(wt);
        }

        // Handle macOS symlinked temp paths (e.g. `/var/...` vs `/private/var/...`) in synthetic events.
        let canon = canonicalize_with_existing_ancestor(raw_path);
        if canon != raw_path {
            return find_longest_matching_worktree(&reg, &canon);
        }

        None
    }
}

fn find_longest_matching_worktree(
    reg: &HashMap<PathBuf, RegisteredWorktree>,
    candidate: &Path,
) -> Option<PathBuf> {
    let mut best: Option<(usize, PathBuf)> = None;

    for (wt_path, entry) in reg {
        if !entry.status.watching || entry.status.manual_refresh_only {
            continue;
        }
        if candidate.starts_with(wt_path) {
            let depth = wt_path.as_os_str().len();
            if best.as_ref().map(|(d, _)| depth > *d).unwrap_or(true) {
                best = Some((depth, wt_path.clone()));
            }
        }
        if let Some(ref gitdir) = entry.linked_gitdir {
            if candidate.starts_with(gitdir) {
                let depth = gitdir.as_os_str().len();
                if best.as_ref().map(|(d, _)| depth > *d).unwrap_or(true) {
                    best = Some((depth, wt_path.clone()));
                }
            }
        }
    }

    best.map(|(_, wt)| wt)
}

/// Local macOS `FSEvents` filesystem watcher with ignore-path filtering,
/// 250 ms per-worktree debounce coalescing, overflow rescan handling (`IR-003`),
/// and automatic manual-refresh downgrade for non-local volumes (`FR-009`, `AC-017`).
pub struct FsWatcher {
    routing: Arc<WatcherRouting>,
    watcher: StdMutex<RecommendedWatcher>,
    watched_roots_refcount: StdMutex<HashMap<PathBuf, usize>>,
    volume_checker: VolumeLocalityChecker,
}

impl FsWatcher {
    /// Creates an `FsWatcher` using the default 250 ms debounce window and native macOS
    /// `statfs` local-volume detection.
    pub fn new(diagnostics: Option<Arc<DiagnosticsService>>) -> AppResult<Self> {
        Self::with_config(
            DEFAULT_DEBOUNCE_WINDOW,
            Arc::new(default_is_local_volume),
            diagnostics,
        )
    }

    /// Creates an `FsWatcher` with a custom debounce window and injectable volume-locality predicate
    /// (allowing integration tests and `OsBridge` callers to supply custom locality checks).
    pub fn with_config(
        debounce_window: Duration,
        volume_checker: VolumeLocalityChecker,
        diagnostics: Option<Arc<DiagnosticsService>>,
    ) -> AppResult<Self> {
        let scheduler = Arc::new(DebounceScheduler::new(debounce_window));
        let routing = Arc::new(WatcherRouting {
            scheduler,
            registry: StdMutex::new(HashMap::new()),
            diagnostics,
        });

        let cb_routing = Arc::clone(&routing);
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            cb_routing.handle_raw_event(res);
        })
        .map_err(|e| {
            AppError::new(
                AppErrorCode::IoError,
                format!("Failed to initialize FSEvents watcher: {e}"),
            )
        })?;

        Ok(Self {
            routing,
            watcher: StdMutex::new(watcher),
            watched_roots_refcount: StdMutex::new(HashMap::new()),
            volume_checker,
        })
    }

    /// Subscribes to coalesced [`WorktreeWatchEvent`] notifications.
    pub fn subscribe(&self) -> broadcast::Receiver<WorktreeWatchEvent> {
        self.routing.scheduler.subscribe()
    }

    /// Registers a worktree path with `FsWatcher`.
    ///
    /// - If the volume checker classifies `worktree_path` as non-local, the worktree is recorded
    ///   with `manual_refresh_only = true` and `watching = false`, WITHOUT attaching an OS watcher (`FR-009`).
    /// - If local, attaches `notify::RecommendedWatcher` recursively on the canonicalized worktree path
    ///   (plus its linked `.git/worktrees/<name>` metadata directory when `.git` is a pointer file).
    pub fn register_worktree(&self, worktree_path: &Path) -> AppResult<WatchedWorktreeStatus> {
        if !worktree_path.exists() {
            return Err(AppError::new(
                AppErrorCode::RepoMissing,
                format!("Cannot watch missing worktree: {}", worktree_path.display()),
            ));
        }

        let canonical = fs::canonicalize(worktree_path).unwrap_or_else(|_| worktree_path.to_path_buf());

        // Idempotent registration if already tracked.
        {
            let reg = self
                .routing
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(existing) = reg.get(&canonical) {
                return Ok(existing.status.clone());
            }
        }

        let is_local = (self.volume_checker)(&canonical);
        if !is_local {
            let status = WatchedWorktreeStatus {
                worktree_path: canonical.clone(),
                is_local_volume: false,
                manual_refresh_only: true,
                watching: false,
            };
            if let Some(ref diag) = self.routing.diagnostics {
                diag.log_info(
                    "fswatcher_non_local",
                    &format!(
                        "Downgraded non-local worktree to manual-refresh mode: {}",
                        canonical.display()
                    ),
                );
            }
            let mut reg = self
                .routing
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            reg.insert(
                canonical,
                RegisteredWorktree {
                    status: status.clone(),
                    linked_gitdir: None,
                },
            );
            return Ok(status);
        }

        let linked_gitdir = resolve_linked_gitdir(&canonical)
            .filter(|gd| gd.exists() && (self.volume_checker)(gd));

        self.attach_watch_root(&canonical)?;
        if let Some(ref gitdir) = linked_gitdir {
            if !gitdir.starts_with(&canonical) {
                if let Err(err) = self.attach_watch_root(gitdir) {
                    let _ = self.detach_watch_root(&canonical);
                    return Err(err);
                }
            }
        }

        let status = WatchedWorktreeStatus {
            worktree_path: canonical.clone(),
            is_local_volume: true,
            manual_refresh_only: false,
            watching: true,
        };

        let mut reg = self
            .routing
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        reg.insert(
            canonical,
            RegisteredWorktree {
                status: status.clone(),
                linked_gitdir,
            },
        );

        Ok(status)
    }

    /// Unregisters and detaches watching for `worktree_path`.
    pub fn unregister_worktree(&self, worktree_path: &Path) -> AppResult<()> {
        let canonical = fs::canonicalize(worktree_path).unwrap_or_else(|_| worktree_path.to_path_buf());
        let removed = {
            let mut reg = self
                .routing
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            reg.remove(&canonical)
                .or_else(|| reg.remove(worktree_path))
        };

        if let Some(entry) = removed {
            if entry.status.watching {
                let _ = self.detach_watch_root(&entry.status.worktree_path);
                if let Some(ref gitdir) = entry.linked_gitdir {
                    if !gitdir.starts_with(&entry.status.worktree_path) {
                        let _ = self.detach_watch_root(gitdir);
                    }
                }
            }
        }

        Ok(())
    }

    /// Returns the registration status for `worktree_path`, if registered.
    pub fn status_for(&self, worktree_path: &Path) -> Option<WatchedWorktreeStatus> {
        let canonical = fs::canonicalize(worktree_path).unwrap_or_else(|_| worktree_path.to_path_buf());
        let reg = self
            .routing
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        reg.get(&canonical)
            .or_else(|| reg.get(worktree_path))
            .map(|e| e.status.clone())
    }

    /// Returns the number of actively watched local worktrees (excluding manual-refresh non-local repos).
    pub fn watched_count(&self) -> usize {
        let reg = self
            .routing
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        reg.values().filter(|e| e.status.watching).count()
    }

    /// Returns statuses for all registered worktrees (both watched local and manual-refresh non-local).
    pub fn all_statuses(&self) -> Vec<WatchedWorktreeStatus> {
        let reg = self
            .routing
            .registry
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut out: Vec<WatchedWorktreeStatus> = reg.values().map(|e| e.status.clone()).collect();
        out.sort_by(|a, b| a.worktree_path.cmp(&b.worktree_path));
        out
    }

    /// Routes a raw `notify` event through the exact production filtering, overflow handling,
    /// and debouncing pipeline (enabling deterministic synthetic overflow fault tests).
    pub fn handle_raw_event(&self, event: notify::Result<Event>) {
        self.routing.handle_raw_event(event);
    }

    fn attach_watch_root(&self, root: &Path) -> AppResult<()> {
        let mut counts = self
            .watched_roots_refcount
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let count = counts.entry(root.to_path_buf()).or_insert(0);
        if *count == 0 {
            let mut watcher = self
                .watcher
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            watcher
                .watch(root, RecursiveMode::Recursive)
                .map_err(|e| {
                    AppError::new(
                        AppErrorCode::IoError,
                        format!("Failed to attach FSEvents watcher on {}: {e}", root.display()),
                    )
                })?;
        }
        *count += 1;
        Ok(())
    }

    fn detach_watch_root(&self, root: &Path) -> AppResult<()> {
        let mut counts = self
            .watched_roots_refcount
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(count) = counts.get_mut(root) {
            if *count <= 1 {
                counts.remove(root);
                let mut watcher = self
                    .watcher
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let _ = watcher.unwatch(root);
            } else {
                *count -= 1;
            }
        }
        Ok(())
    }
}

/// Default macOS volume locality detector checking `statfs` `MNT_LOCAL`, filesystem type,
/// and iCloud Drive paths (`FR-009`, `DEC-006`).
pub fn default_is_local_volume(path: &Path) -> bool {
    let path_str = path.to_string_lossy();
    if path_str.contains("/Library/Mobile Documents/") || path_str.ends_with("/Library/Mobile Documents") {
        return false;
    }

    #[cfg(target_os = "macos")]
    {
        use std::ffi::{CStr, CString};
        use std::os::unix::ffi::OsStrExt;

        let probe = existing_ancestor(path);
        let Ok(c_path) = CString::new(probe.as_os_str().as_bytes()) else {
            return true;
        };

        let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::statfs(c_path.as_ptr(), &mut stat) };
        if rc != 0 {
            return true;
        }

        let is_mnt_local = (stat.f_flags & (libc::MNT_LOCAL as u32)) != 0;
        if !is_mnt_local {
            return false;
        }

        let fs_type = unsafe { CStr::from_ptr(stat.f_fstypename.as_ptr()) }
            .to_string_lossy()
            .to_ascii_lowercase();
        !matches!(
            fs_type.as_str(),
            "smbfs" | "nfs" | "afpfs" | "webdav" | "ftpfs" | "macfuse" | "osxfuse" | "fusefs"
        )
    }

    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

#[cfg(target_os = "macos")]
fn existing_ancestor(path: &Path) -> PathBuf {
    let mut cur = path.to_path_buf();
    while !cur.exists() {
        if !cur.pop() {
            return PathBuf::from("/");
        }
    }
    cur
}

fn resolve_linked_gitdir(worktree_path: &Path) -> Option<PathBuf> {
    let dot_git = worktree_path.join(".git");
    let meta = fs::symlink_metadata(&dot_git).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut file = fs::File::open(&dot_git).ok()?;
    let mut content = String::new();
    file.read_to_string(&mut content).ok()?;
    let raw_target = content
        .lines()
        .next()?
        .trim()
        .strip_prefix("gitdir:")?
        .trim();
    if raw_target.is_empty() {
        return None;
    }
    let target_path = PathBuf::from(raw_target);
    let abs = if target_path.is_absolute() {
        target_path
    } else {
        worktree_path.join(target_path)
    };
    Some(fs::canonicalize(&abs).unwrap_or(abs))
}

fn canonicalize_with_existing_ancestor(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    let mut tail = Vec::new();
    let mut cur = path.to_path_buf();
    while !cur.exists() {
        match cur.file_name() {
            Some(name) => {
                tail.push(name.to_os_string());
                if !cur.pop() {
                    return path.to_path_buf();
                }
            }
            None => return path.to_path_buf(),
        }
    }
    let mut base = fs::canonicalize(&cur).unwrap_or(cur);
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    base
}

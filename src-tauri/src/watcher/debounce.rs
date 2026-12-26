use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use tokio::sync::broadcast;

/// Default per-worktree debounce window (`IR-003`, `DEC-006`).
pub const DEFAULT_DEBOUNCE_WINDOW: Duration = Duration::from_millis(250);

/// Maximum sample changed paths retained per worktree debounce batch to bound memory.
const MAX_SAMPLE_PATHS_PER_BATCH: usize = 64;

/// Coalesced notification emitted by [`DebounceScheduler`] / [`crate::watcher::FsWatcher`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeWatchEvent {
    /// One or more non-ignored paths changed inside `worktree_path`.
    Changed {
        worktree_path: PathBuf,
        changed_paths: Vec<PathBuf>,
    },
    /// Watcher overflow/rescan affected a specific registered worktree.
    RescanWorktree {
        worktree_path: PathBuf,
        reason: String,
    },
    /// Watcher overflow/rescan requires a single coalesced rescan of all watched worktrees (`IR-003`).
    RescanAll { reason: String },
}

/// Returns `true` if `path` belongs to an ignored directory or OS metadata file
/// that must never trigger a Git refresh (`IR-003`, `FR-001`, `AC-017`).
///
/// Explicitly skips:
/// - `.git/objects` and `.git/logs` (plus `.git/worktrees/<name>/logs`)
/// - `node_modules`, `target`, `dist`, `build`, `.venv`
/// - `.DS_Store`
///
/// Preserves Git state files like `.git/HEAD`, `.git/index`, `.git/refs/...`,
/// `.git/MERGE_HEAD`, and `.git/REVERT_HEAD` so external Git operations trigger refresh.
pub fn should_ignore_path(path: &Path) -> bool {
    let comps: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();

    for (idx, comp) in comps.iter().enumerate() {
        if matches!(
            comp.as_str(),
            "node_modules" | "target" | "dist" | "build" | ".venv" | ".DS_Store"
        ) {
            return true;
        }

        if comp == ".git" {
            if let Some(next) = comps.get(idx + 1) {
                if matches!(next.as_str(), "objects" | "logs") {
                    return true;
                }
                if next == "worktrees" {
                    if let Some(wt_sub) = comps.get(idx + 3) {
                        if wt_sub == "logs" {
                            return true;
                        }
                    }
                }
            }
        }
    }

    false
}

#[derive(Debug)]
struct PendingChangeBatch {
    changed_paths: Vec<PathBuf>,
    first_at: Instant,
    flush_at: Instant,
}

#[derive(Debug)]
struct PendingRescan {
    reason: String,
    first_at: Instant,
    flush_at: Instant,
}

/// Pure time-driven per-worktree debounce state machine (deterministic & unit-testable).
#[derive(Debug)]
pub struct DebounceState {
    window: Duration,
    max_wait: Duration,
    pending_changes: HashMap<PathBuf, PendingChangeBatch>,
    pending_worktree_rescans: HashMap<PathBuf, PendingRescan>,
    pending_global_rescan: Option<PendingRescan>,
}

impl DebounceState {
    pub fn new(window: Duration) -> Self {
        let max_wait = window.saturating_mul(3).max(window);
        Self {
            window,
            max_wait,
            pending_changes: HashMap::new(),
            pending_worktree_rescans: HashMap::new(),
            pending_global_rescan: None,
        }
    }

    pub fn window(&self) -> Duration {
        self.window
    }

    pub fn record_change(&mut self, worktree_path: PathBuf, changed_path: PathBuf, now: Instant) {
        if self.pending_global_rescan.is_some()
            || self.pending_worktree_rescans.contains_key(&worktree_path)
        {
            return;
        }

        match self.pending_changes.get_mut(&worktree_path) {
            Some(batch) => {
                if batch.changed_paths.len() < MAX_SAMPLE_PATHS_PER_BATCH
                    && !batch.changed_paths.iter().any(|p| p == &changed_path)
                {
                    batch.changed_paths.push(changed_path);
                }
                batch.flush_at = (now + self.window).min(batch.first_at + self.max_wait);
            }
            None => {
                self.pending_changes.insert(
                    worktree_path,
                    PendingChangeBatch {
                        changed_paths: vec![changed_path],
                        first_at: now,
                        flush_at: now + self.window,
                    },
                );
            }
        }
    }

    pub fn record_worktree_rescan(
        &mut self,
        worktree_path: PathBuf,
        reason: String,
        now: Instant,
    ) {
        if self.pending_global_rescan.is_some() {
            return;
        }
        self.pending_changes.remove(&worktree_path);

        match self.pending_worktree_rescans.get_mut(&worktree_path) {
            Some(existing) => {
                existing.reason = reason;
                existing.flush_at = (now + self.window).min(existing.first_at + self.max_wait);
            }
            None => {
                self.pending_worktree_rescans.insert(
                    worktree_path,
                    PendingRescan {
                        reason,
                        first_at: now,
                        flush_at: now + self.window,
                    },
                );
            }
        }
    }

    pub fn record_overflow(&mut self, reason: String, now: Instant) {
        // A global rescan supersedes individual path bursts and per-worktree rescans.
        self.pending_changes.clear();
        self.pending_worktree_rescans.clear();

        match self.pending_global_rescan {
            Some(ref mut existing) => {
                existing.reason = reason;
                existing.flush_at = (now + self.window).min(existing.first_at + self.max_wait);
            }
            None => {
                self.pending_global_rescan = Some(PendingRescan {
                    reason,
                    first_at: now,
                    flush_at: now + self.window,
                });
            }
        }
    }

    /// Returns the earliest pending flush deadline, if any events are queued.
    pub fn next_deadline(&self) -> Option<Instant> {
        let mut earliest: Option<Instant> = self.pending_global_rescan.as_ref().map(|r| r.flush_at);
        for rescan in self.pending_worktree_rescans.values() {
            earliest = Some(match earliest {
                Some(cur) => cur.min(rescan.flush_at),
                None => rescan.flush_at,
            });
        }
        for batch in self.pending_changes.values() {
            earliest = Some(match earliest {
                Some(cur) => cur.min(batch.flush_at),
                None => batch.flush_at,
            });
        }
        earliest
    }

    /// Drains all events whose debounce deadline has elapsed at `now`.
    pub fn drain_ready(&mut self, now: Instant) -> Vec<WorktreeWatchEvent> {
        let mut ready = Vec::new();

        if let Some(ref rescan) = self.pending_global_rescan {
            if rescan.flush_at <= now {
                if let Some(taken) = self.pending_global_rescan.take() {
                    ready.push(WorktreeWatchEvent::RescanAll {
                        reason: taken.reason,
                    });
                }
            }
        }

        let ready_rescans: Vec<PathBuf> = self
            .pending_worktree_rescans
            .iter()
            .filter(|(_, r)| r.flush_at <= now)
            .map(|(wt, _)| wt.clone())
            .collect();
        for wt in ready_rescans {
            if let Some(taken) = self.pending_worktree_rescans.remove(&wt) {
                ready.push(WorktreeWatchEvent::RescanWorktree {
                    worktree_path: wt,
                    reason: taken.reason,
                });
            }
        }

        let ready_changes: Vec<PathBuf> = self
            .pending_changes
            .iter()
            .filter(|(_, b)| b.flush_at <= now)
            .map(|(wt, _)| wt.clone())
            .collect();
        for wt in ready_changes {
            if let Some(batch) = self.pending_changes.remove(&wt) {
                ready.push(WorktreeWatchEvent::Changed {
                    worktree_path: wt,
                    changed_paths: batch.changed_paths,
                });
            }
        }

        ready
    }
}

enum DebounceInput {
    Change {
        worktree_path: PathBuf,
        changed_path: PathBuf,
    },
    WorktreeRescan {
        worktree_path: PathBuf,
        reason: String,
    },
    Overflow {
        reason: String,
    },
    Shutdown,
}

/// Asynchronous per-worktree debounce coalescer emitting deduplicated [`WorktreeWatchEvent`]s.
///
/// Uses a dedicated sleeping timer thread backed by `mpsc::Receiver::recv_timeout` and a
/// runtime-agnostic `tokio::sync::broadcast` channel so it works identically from sync
/// `notify` callbacks, Tauri setup hooks, and async Tokio tasks with zero idle CPU usage.
pub struct DebounceScheduler {
    window: Duration,
    input_tx: Sender<DebounceInput>,
    event_tx: broadcast::Sender<WorktreeWatchEvent>,
    worker: Option<JoinHandle<()>>,
}

impl DebounceScheduler {
    pub fn new(window: Duration) -> Self {
        let (input_tx, input_rx) = mpsc::channel::<DebounceInput>();
        let (event_tx, _) = broadcast::channel::<WorktreeWatchEvent>(256);
        let worker_tx = event_tx.clone();

        let worker = thread::Builder::new()
            .name("wa-diff-debounce".to_string())
            .spawn(move || {
                let mut state = DebounceState::new(window);
                loop {
                    let recv_result = match state.next_deadline() {
                        Some(deadline) => {
                            let wait = deadline.saturating_duration_since(Instant::now());
                            input_rx.recv_timeout(wait)
                        }
                        None => input_rx
                            .recv()
                            .map_err(|_| RecvTimeoutError::Disconnected),
                    };

                    match recv_result {
                        Ok(DebounceInput::Change {
                            worktree_path,
                            changed_path,
                        }) => {
                            state.record_change(worktree_path, changed_path, Instant::now());
                        }
                        Ok(DebounceInput::WorktreeRescan {
                            worktree_path,
                            reason,
                        }) => {
                            state.record_worktree_rescan(worktree_path, reason, Instant::now());
                        }
                        Ok(DebounceInput::Overflow { reason }) => {
                            state.record_overflow(reason, Instant::now());
                        }
                        Ok(DebounceInput::Shutdown) | Err(RecvTimeoutError::Disconnected) => {
                            break;
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                    }

                    // Drain any immediately queued messages before emitting ready batches.
                    while let Ok(msg) = input_rx.try_recv() {
                        match msg {
                            DebounceInput::Change {
                                worktree_path,
                                changed_path,
                            } => {
                                state.record_change(worktree_path, changed_path, Instant::now());
                            }
                            DebounceInput::WorktreeRescan {
                                worktree_path,
                                reason,
                            } => {
                                state.record_worktree_rescan(worktree_path, reason, Instant::now());
                            }
                            DebounceInput::Overflow { reason } => {
                                state.record_overflow(reason, Instant::now());
                            }
                            DebounceInput::Shutdown => return,
                        }
                    }

                    for ev in state.drain_ready(Instant::now()) {
                        let _ = worker_tx.send(ev);
                    }
                }
            })
            .expect("failed to spawn wa-diff debounce thread");

        Self {
            window,
            input_tx,
            event_tx,
            worker: Some(worker),
        }
    }

    pub fn window(&self) -> Duration {
        self.window
    }

    pub fn subscribe(&self) -> broadcast::Receiver<WorktreeWatchEvent> {
        self.event_tx.subscribe()
    }

    pub fn record_change(&self, worktree_path: PathBuf, changed_path: PathBuf) {
        let _ = self.input_tx.send(DebounceInput::Change {
            worktree_path,
            changed_path,
        });
    }

    pub fn record_worktree_rescan(&self, worktree_path: PathBuf, reason: impl Into<String>) {
        let _ = self.input_tx.send(DebounceInput::WorktreeRescan {
            worktree_path,
            reason: reason.into(),
        });
    }

    pub fn record_overflow(&self, reason: impl Into<String>) {
        let _ = self.input_tx.send(DebounceInput::Overflow {
            reason: reason.into(),
        });
    }
}

impl Drop for DebounceScheduler {
    fn drop(&mut self) {
        let _ = self.input_tx.send(DebounceInput::Shutdown);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_build_dependency_and_git_object_log_paths_but_keeps_tracked_and_git_refs() {
        assert!(should_ignore_path(Path::new("/repo/.git/objects/ab/1234")));
        assert!(should_ignore_path(Path::new("/repo/.git/logs/HEAD")));
        assert!(should_ignore_path(Path::new(
            "/repo/.git/worktrees/wt1/logs/HEAD"
        )));
        assert!(should_ignore_path(Path::new(
            "/repo/node_modules/react/index.js"
        )));
        assert!(should_ignore_path(Path::new("/repo/target/debug/wa-diff")));
        assert!(should_ignore_path(Path::new("/repo/dist/bundle.js")));
        assert!(should_ignore_path(Path::new("/repo/build/output.o")));
        assert!(should_ignore_path(Path::new("/repo/.venv/bin/python")));
        assert!(should_ignore_path(Path::new("/repo/src/.DS_Store")));

        assert!(!should_ignore_path(Path::new("/repo/src/main.rs")));
        assert!(!should_ignore_path(Path::new("/repo/src/logs/logger.rs")));
        assert!(!should_ignore_path(Path::new("/repo/src/objects/model.ts")));
        assert!(!should_ignore_path(Path::new("/repo/src/build.rs")));
        assert!(!should_ignore_path(Path::new("/repo/.git/HEAD")));
        assert!(!should_ignore_path(Path::new("/repo/.git/index")));
        assert!(!should_ignore_path(Path::new(
            "/repo/.git/refs/heads/main"
        )));
        assert!(!should_ignore_path(Path::new("/repo/.git/MERGE_HEAD")));
    }

    #[test]
    fn coalesces_per_worktree_bursts_and_overflow_rescans() {
        let mut state = DebounceState::new(DEFAULT_DEBOUNCE_WINDOW);
        let t0 = Instant::now();
        let wt_a = PathBuf::from("/repos/a");
        let wt_b = PathBuf::from("/repos/b");

        state.record_change(wt_a.clone(), PathBuf::from("/repos/a/f1.rs"), t0);
        state.record_change(
            wt_a.clone(),
            PathBuf::from("/repos/a/f2.rs"),
            t0 + Duration::from_millis(50),
        );
        state.record_change(
            wt_a.clone(),
            PathBuf::from("/repos/a/f1.rs"),
            t0 + Duration::from_millis(80),
        );
        state.record_change(
            wt_b.clone(),
            PathBuf::from("/repos/b/main.ts"),
            t0 + Duration::from_millis(10),
        );

        // Before 250 ms after wt_b (t0 + 260ms), nothing is ready at t0 + 200ms.
        assert!(state.drain_ready(t0 + Duration::from_millis(200)).is_empty());

        // At t0 + 260ms, wt_b is ready while wt_a's trailing deadline is t0 + 330ms.
        let batch1 = state.drain_ready(t0 + Duration::from_millis(260));
        assert_eq!(batch1.len(), 1);
        assert_eq!(
            batch1[0],
            WorktreeWatchEvent::Changed {
                worktree_path: wt_b.clone(),
                changed_paths: vec![PathBuf::from("/repos/b/main.ts")],
            }
        );

        // At t0 + 330ms, wt_a emits ONE deduplicated event containing f1.rs and f2.rs.
        let batch2 = state.drain_ready(t0 + Duration::from_millis(330));
        assert_eq!(batch2.len(), 1);
        assert_eq!(
            batch2[0],
            WorktreeWatchEvent::Changed {
                worktree_path: wt_a.clone(),
                changed_paths: vec![
                    PathBuf::from("/repos/a/f1.rs"),
                    PathBuf::from("/repos/a/f2.rs"),
                ],
            }
        );

        // Multiple rapid overflow events coalesce into a single RescanAll superseding path changes.
        let t1 = t0 + Duration::from_secs(1);
        state.record_change(wt_a.clone(), PathBuf::from("/repos/a/f3.rs"), t1);
        state.record_overflow("overflow 1".into(), t1 + Duration::from_millis(10));
        state.record_overflow("overflow 2".into(), t1 + Duration::from_millis(20));

        let rescan = state.drain_ready(t1 + Duration::from_millis(300));
        assert_eq!(
            rescan,
            vec![WorktreeWatchEvent::RescanAll {
                reason: "overflow 2".into(),
            }]
        );
    }
}

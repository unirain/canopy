use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use tauri::State;

use crate::edit::save_guard;
use crate::env::EnvResolver;
use crate::git::executor::GitExecutor;
use crate::ipc::types::{AppResult, InlineEditSaveRequest, InlineEditSession};
use crate::AppState;

static EDIT_EXECUTOR: OnceLock<GitExecutor> = OnceLock::new();
static SESSION_MTIME_BRIDGE: OnceLock<Mutex<SessionMtimeBridge>> = OnceLock::new();

const MAX_TRACKED_SESSIONS: usize = 64;

/// Preserves exact `i128` nanosecond mtimes across the JSON/JavaScript `number` (`f64`) IPC
/// boundary without weakening `save_guard.rs`'s strict nanosecond conflict verification.
///
/// Modern Unix `mtime_ns` (~1.8e18) exceeds `Number.MAX_SAFE_INTEGER` (9.007e15), so JS `JSON.parse`
/// / `JSON.stringify` rounds the lowest ~8 bits (~256 ns) when round-tripping `mtimeNs` back to Rust.
/// Recording the exact `mtime_ns` captured on `open_inline_edit` / `save_inline_edit` keyed by
/// `(dev, ino, content_sha256)` lets us restore exact nanosecond precision ONLY when the client's
/// `expected_mtime_ns` matches the exact IEEE-754 `f64` roundtrip of the opened session—while
/// `save_guard.rs` continues to enforce 100% strict `i128` equality against the real disk fd.
#[derive(Default)]
struct SessionMtimeBridge {
    order: VecDeque<(u64, u64, String)>,
    mtimes: HashMap<(u64, u64, String), i128>,
}

impl SessionMtimeBridge {
    fn record(&mut self, dev: u64, ino: u64, sha256: &str, exact_mtime_ns: i128) {
        let key = (dev, ino, sha256.to_string());
        if self.mtimes.contains_key(&key) {
            self.order.retain(|existing| existing != &key);
        }
        self.order.push_back(key.clone());
        self.mtimes.insert(key, exact_mtime_ns);
        while self.order.len() > MAX_TRACKED_SESSIONS {
            if let Some(evicted) = self.order.pop_front() {
                self.mtimes.remove(&evicted);
            }
        }
    }

    fn resolve_exact_mtime(
        &self,
        dev: u64,
        ino: u64,
        sha256: &str,
        client_mtime_ns: i128,
    ) -> i128 {
        let key = (dev, ino, sha256.to_string());
        if let Some(&exact_mtime_ns) = self.mtimes.get(&key) {
            if exact_mtime_ns != client_mtime_ns
                && (exact_mtime_ns as f64) == (client_mtime_ns as f64)
            {
                return exact_mtime_ns;
            }
        }
        client_mtime_ns
    }
}

fn mtime_bridge() -> &'static Mutex<SessionMtimeBridge> {
    SESSION_MTIME_BRIDGE.get_or_init(|| Mutex::new(SessionMtimeBridge::default()))
}

fn shared_edit_executor(state: &AppState) -> GitExecutor {
    let env = EnvResolver::global();
    state.set_env_hints(env.hints().clone());

    EDIT_EXECUTOR
        .get_or_init(|| {
            let env_map: HashMap<String, String> = env
                .vars()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            GitExecutor::new()
                .with_diagnostics(state.diagnostics.clone())
                .with_env(env_map)
        })
        .clone()
}

#[tauri::command]
pub async fn open_inline_edit(
    state: State<'_, AppState>,
    worktree_path: String,
    file_path: String,
) -> AppResult<InlineEditSession> {
    let executor = shared_edit_executor(&state);
    let session =
        save_guard::open_inline_edit(&executor, Path::new(&worktree_path), &file_path).await?;
    if let Ok(mut bridge) = mtime_bridge().lock() {
        bridge.record(
            session.dev,
            session.ino,
            &session.content_sha256,
            session.mtime_ns,
        );
    }
    Ok(session)
}

#[tauri::command]
pub async fn save_inline_edit(
    state: State<'_, AppState>,
    mut request: InlineEditSaveRequest,
) -> AppResult<InlineEditSession> {
    let executor = shared_edit_executor(&state);
    if !request.force_overwrite {
        if let Ok(bridge) = mtime_bridge().lock() {
            request.expected_mtime_ns = bridge.resolve_exact_mtime(
                request.expected_dev,
                request.expected_ino,
                &request.expected_content_sha256,
                request.expected_mtime_ns,
            );
        }
    }
    let refreshed = save_guard::save_inline_edit(&executor, request).await?;
    if let Ok(mut bridge) = mtime_bridge().lock() {
        bridge.record(
            refreshed.dev,
            refreshed.ino,
            &refreshed.content_sha256,
            refreshed.mtime_ns,
        );
    }
    Ok(refreshed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_exact_mtime_only_for_ieee754_json_roundtrip() {
        let mut bridge = SessionMtimeBridge::default();
        let exact: i128 = 1_798_276_000_123_456_789;
        let js_rounded: i128 = 1_798_276_000_123_456_800;
        let stale: i128 = 1_798_276_000_123_450_000;

        assert_eq!(exact as f64, js_rounded as f64);
        assert_ne!(exact as f64, stale as f64);

        bridge.record(10, 42, "abc123", exact);

        // JS JSON roundtrip restores exact nanosecond value.
        assert_eq!(bridge.resolve_exact_mtime(10, 42, "abc123", js_rounded), exact);
        // Stale or tampered mtime is NOT restored.
        assert_eq!(bridge.resolve_exact_mtime(10, 42, "abc123", stale), stale);
        // Mismatched sha256 or inode is NOT restored.
        assert_eq!(
            bridge.resolve_exact_mtime(10, 99, "abc123", js_rounded),
            js_rounded
        );
        assert_eq!(
            bridge.resolve_exact_mtime(10, 42, "other", js_rounded),
            js_rounded
        );
    }
}

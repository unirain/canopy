pub mod footprint;
pub mod logger;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::ipc::types::{DiagnosticsSnapshot, EnvDiagnosticHints, GitCommandLogEntry};

pub struct DiagnosticsService {
    logger: Arc<logger::RotatingRedactedLogger>,
    recent_commands: Mutex<Vec<GitCommandLogEntry>>,
    max_recent: usize,
    log_dir: PathBuf,
    db_path: PathBuf,
}

impl DiagnosticsService {
    pub fn new(log_dir: PathBuf, db_path: PathBuf) -> Self {
        let logger = Arc::new(logger::RotatingRedactedLogger::new(
            log_dir.clone(),
            "wa-diff.log",
            10 * 1024 * 1024,
            3,
        ));
        Self {
            logger,
            recent_commands: Mutex::new(Vec::new()),
            max_recent: 200,
            log_dir,
            db_path,
        }
    }

    pub fn log_info(&self, event: &str, message: &str) {
        self.logger.log("INFO", event, message);
    }

    pub fn log_warn(&self, event: &str, message: &str) {
        self.logger.log("WARN", event, message);
    }

    pub fn log_error(&self, event: &str, message: &str) {
        self.logger.log("ERROR", event, message);
    }

    pub fn record_git_command(&self, mut entry: GitCommandLogEntry) {
        if let Some(ref preview) = entry.stderr_preview {
            entry.stderr_preview = Some(logger::redact_sensitive(preview));
        }
        entry.args = entry
            .args
            .into_iter()
            .map(|a| logger::redact_sensitive(&a))
            .collect();
        self.logger.log(
            if entry.exit_code == 0 { "INFO" } else { "WARN" },
            "git_cmd",
            &format!(
                "repo={} exit={} dur={}ms args={:?}",
                entry.repo_path, entry.exit_code, entry.duration_ms, entry.args
            ),
        );
        if let Ok(mut guard) = self.recent_commands.lock() {
            guard.push(entry);
            let len = guard.len();
            if len > self.max_recent {
                guard.drain(0..(len - self.max_recent));
            }
        }
    }

    pub fn recent_commands(&self) -> Vec<GitCommandLogEntry> {
        self.recent_commands
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn snapshot(
        &self,
        watched_repo_count: usize,
        env_hints: EnvDiagnosticHints,
    ) -> DiagnosticsSnapshot {
        DiagnosticsSnapshot {
            recent_commands: self.recent_commands(),
            watched_repo_count,
            memory: footprint::measure_wa_diff_footprint(),
            env_hints,
            log_dir: self.log_dir.display().to_string(),
            db_path: self.db_path.display().to_string(),
        }
    }
}

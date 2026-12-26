use chrono::Utc;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

pub struct RotatingRedactedLogger {
    dir: PathBuf,
    base_name: String,
    max_bytes: u64,
    max_files: usize,
    write_lock: Mutex<()>,
}

impl RotatingRedactedLogger {
    pub fn new(dir: PathBuf, base_name: &str, max_bytes: u64, max_files: usize) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            dir,
            base_name: base_name.to_string(),
            max_bytes: max_bytes.max(1024),
            max_files: max_files.max(1),
            write_lock: Mutex::new(()),
        }
    }

    pub fn active_log_path(&self) -> PathBuf {
        self.dir.join(&self.base_name)
    }

    pub fn log(&self, level: &str, event: &str, message: &str) {
        let _guard = match self.write_lock.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let _ = fs::create_dir_all(&self.dir);
        let active = self.active_log_path();
        if let Ok(meta) = fs::metadata(&active) {
            if meta.len() >= self.max_bytes {
                self.rotate_locked();
            }
        }
        let redacted = redact_sensitive(message);
        let line = serde_json::json!({
            "ts": Utc::now().to_rfc3339(),
            "level": level,
            "event": event,
            "msg": redacted,
        });
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&active) {
            let _ = writeln!(file, "{line}");
        }
    }

    fn rotate_locked(&self) {
        let active = self.active_log_path();
        if self.max_files <= 1 {
            let _ = fs::remove_file(&active);
            return;
        }
        for idx in (1..self.max_files).rev() {
            let src = if idx == 1 {
                active.clone()
            } else {
                self.dir.join(format!("{}.{}", self.base_name, idx - 1))
            };
            let dst = self.dir.join(format!("{}.{}", self.base_name, idx));
            if src.exists() {
                let _ = fs::rename(&src, &dst);
            }
        }
    }
}

/// Scrubs embedded URL credentials (`scheme://user:secret@host`) and known token/key assignments (`SEC-006`).
pub fn redact_sensitive(input: &str) -> String {
    let mut out = redact_url_credentials(input);
    for marker in [
        "GITHUB_TOKEN=",
        "GH_TOKEN=",
        "GITLAB_TOKEN=",
        "OPENAI_API_KEY=",
        "ANTHROPIC_API_KEY=",
        "AWS_SECRET_ACCESS_KEY=",
        "AUTHORIZATION:",
        "Authorization:",
        "Bearer ",
    ] {
        out = redact_after_marker(&out, marker);
    }
    out
}

fn redact_url_credentials(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(scheme_pos) = rest.find("://") {
        let after_scheme = scheme_pos + 3;
        result.push_str(&rest[..after_scheme]);
        let tail = &rest[after_scheme..];
        let token_end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, '\'' | '"' | ')' | ']' | '>'))
            .unwrap_or(tail.len());
        let url_body = &tail[..token_end];
        let authority_end = url_body.find('/').unwrap_or(url_body.len());
        let authority = &url_body[..authority_end];
        if let Some(at_idx) = authority.rfind('@') {
            result.push_str("[REDACTED]@");
            result.push_str(&url_body[at_idx + 1..]);
        } else {
            result.push_str(url_body);
        }
        rest = &tail[token_end..];
    }
    result.push_str(rest);
    result
}

fn redact_after_marker(input: &str, marker: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(marker) {
        let after = pos + marker.len();
        result.push_str(&rest[..after]);
        let tail = &rest[after..];
        let end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '\'' | '"'))
            .unwrap_or(tail.len());
        if end > 0 {
            result.push_str("[REDACTED]");
        }
        rest = &tail[end..];
    }
    result.push_str(rest);
    result
}

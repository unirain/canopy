use std::fs;
use tempfile::tempdir;
use wa_diff_lib::diagnostics::footprint::measure_wa_diff_footprint;
use wa_diff_lib::diagnostics::logger::{redact_sensitive, RotatingRedactedLogger};
use wa_diff_lib::ipc::types::AttributionMethod;
use wa_diff_lib::is_navigation_allowed;

#[test]
fn redacts_embedded_url_credentials_and_tokens() {
    let raw = "fatal: failed https://alice:ghp_SuperSecret123@github.com/org/repo.git with GITHUB_TOKEN=abc123 Bearer eyJhbGciOi";
    let cleaned = redact_sensitive(raw);
    assert!(!cleaned.contains("ghp_SuperSecret123"));
    assert!(!cleaned.contains("abc123"));
    assert!(!cleaned.contains("eyJhbGciOi"));
    assert!(cleaned.contains("https://[REDACTED]@github.com/org/repo.git"));
}

#[test]
fn rotates_log_files_within_max_bytes_and_count() {
    let dir = tempdir().expect("tempdir");
    let logger = RotatingRedactedLogger::new(dir.path().to_path_buf(), "wa-diff.log", 1024, 3);
    for idx in 0..40 {
        logger.log(
            "INFO",
            "test_event",
            &format!("entry-{idx} https://user:topsecret@example.com/path payload-padding-0123456789abcdef0123456789"),
        );
    }
    let active = dir.path().join("wa-diff.log");
    let rot1 = dir.path().join("wa-diff.log.1");
    assert!(active.exists());
    assert!(rot1.exists());
    let contents = fs::read_to_string(&active).expect("read active");
    assert!(!contents.contains("topsecret"));
    assert!(contents.contains("[REDACTED]@example.com"));
}

#[test]
fn enforces_sec004_csp_and_navigation_policy() {
    let conf_text = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json"))
        .expect("read tauri.conf.json");
    let conf: serde_json::Value = serde_json::from_str(&conf_text).expect("parse tauri.conf.json");
    let csp = conf["app"]["security"]["csp"].as_str().expect("csp string");
    assert!(csp.contains("default-src 'self'"));
    assert!(csp.contains("connect-src 'none'"));
    assert!(csp.contains("worker-src 'self' blob:"));
    assert!(csp.contains("img-src 'self' asset: blob: data:"));

    assert!(is_navigation_allowed("tauri://localhost/index.html"));
    assert!(is_navigation_allowed("https://tauri.localhost/"));
    assert!(!is_navigation_allowed("https://evil.example.com/phish"));
    assert!(!is_navigation_allowed("http://example.com"));
    assert!(!is_navigation_allowed("file:///etc/passwd"));
}

#[test]
fn measures_live_macos_phys_footprint_with_responsible_pid() {
    let report = measure_wa_diff_footprint();
    assert!(
        report.total_phys_footprint_bytes > 0,
        "expected non-zero phys_footprint for self process"
    );
    assert!(!report.processes.is_empty());
    #[cfg(target_os = "macos")]
    assert_eq!(
        report.attribution_method,
        AttributionMethod::ResponsiblePid,
        "expected macOS responsibility_get_pid_responsible_for_pid symbol to resolve"
    );
}

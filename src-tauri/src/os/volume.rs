use std::ffi::{CStr, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeInfo {
    pub is_local: bool,
    pub is_cloud_synced: bool,
    pub fs_type: String,
}

/// Detects macOS cloud-synced virtual storage paths (iCloud Drive / FileProvider CloudStorage)
/// that sit on local APFS but should still downgrade to manual-refresh mode (`FR-009`).
pub fn is_cloud_synced_path(path: &Path) -> bool {
    let components: Vec<&str> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => s.to_str(),
            _ => None,
        })
        .collect();

    for window in components.windows(2) {
        if window[0] == "Library"
            && (window[1] == "Mobile Documents" || window[1] == "CloudStorage")
        {
            return true;
        }
    }
    false
}

/// Probes macOS `statfs` (`MNT_LOCAL`) and cloud-sync path heuristics for `path` (`FR-009`).
pub fn probe_volume(path: &Path) -> VolumeInfo {
    let cloud = is_cloud_synced_path(path);
    let existing = nearest_existing_ancestor(path);

    let Some(probe_path) = existing else {
        return VolumeInfo {
            is_local: false,
            is_cloud_synced: cloud,
            fs_type: "unknown".to_string(),
        };
    };

    let c_path = match CString::new(probe_path.as_os_str().as_bytes()) {
        Ok(c) => c,
        Err(_) => {
            return VolumeInfo {
                is_local: false,
                is_cloud_synced: cloud,
                fs_type: "unknown".to_string(),
            };
        }
    };

    #[cfg(target_os = "macos")]
    {
        let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::statfs(c_path.as_ptr(), &mut stat) };
        if rc != 0 {
            return VolumeInfo {
                is_local: false,
                is_cloud_synced: cloud,
                fs_type: "unknown".to_string(),
            };
        }

        let fs_type = unsafe {
            CStr::from_ptr(stat.f_fstypename.as_ptr())
                .to_string_lossy()
                .into_owned()
        };
        let lower_fs = fs_type.to_ascii_lowercase();
        let is_network_fs = matches!(
            lower_fs.as_str(),
            "smbfs" | "nfs" | "afpfs" | "webdav" | "cifs" | "ftp" | "acfs"
        );
        let mnt_local = (stat.f_flags & (libc::MNT_LOCAL as u32)) != 0;

        VolumeInfo {
            is_local: mnt_local && !is_network_fs && !cloud,
            is_cloud_synced: cloud,
            fs_type,
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = c_path;
        VolumeInfo {
            is_local: !cloud,
            is_cloud_synced: cloud,
            fs_type: "unknown".to_string(),
        }
    }
}

/// Returns `true` when `path` resides on a local volume suitable for macOS `FSEvents` watching (`FR-009`).
/// Network mounts (SMB/NFS/AFP/WebDAV) and cloud-synced directories (iCloud Drive / CloudStorage) return `false`.
pub fn is_local_volume(path: &Path) -> bool {
    probe_volume(path).is_local
}

fn nearest_existing_ancestor(path: &Path) -> Option<&Path> {
    let mut current = Some(path);
    while let Some(p) = current {
        if p.exists() {
            return Some(p);
        }
        current = p.parent();
    }
    None
}

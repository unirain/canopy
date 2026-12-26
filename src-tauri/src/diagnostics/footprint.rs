use chrono::Utc;
use std::ffi::CStr;

use crate::ipc::types::{AttributionMethod, MemoryFootprintReport, ProcessFootprintEntry, ProcessRole};

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use std::ffi::c_void;
    use std::mem::MaybeUninit;

    const RUSAGE_INFO_V4: i32 = 4;
    const PROC_PIDPATHINFO_MAXSIZE: usize = 4096;

    #[repr(C)]
    struct RusageInfoV4 {
        ri_uuid: [u8; 16],
        ri_user_time: u64,
        ri_system_time: u64,
        ri_pkg_idle_wkups: u64,
        ri_interrupt_wkups: u64,
        ri_pageins: u64,
        ri_wired_size: u64,
        ri_resident_size: u64,
        ri_phys_footprint: u64,
        ri_proc_start_abstime: u64,
        ri_proc_exit_abstime: u64,
        ri_child_user_time: u64,
        ri_child_system_time: u64,
        ri_child_pkg_idle_wkups: u64,
        ri_child_interrupt_wkups: u64,
        ri_child_pageins: u64,
        ri_child_elapsed_abstime: u64,
        ri_diskio_bytesread: u64,
        ri_diskio_byteswritten: u64,
        ri_cpu_time_qos_default: u64,
        ri_cpu_time_qos_maintenance: u64,
        ri_cpu_time_qos_background: u64,
        ri_cpu_time_qos_utility: u64,
        ri_cpu_time_qos_legacy: u64,
        ri_cpu_time_qos_user_initiated: u64,
        ri_cpu_time_qos_user_interactive: u64,
        ri_billed_system_time: u64,
        ri_serviced_system_time: u64,
        ri_logical_writes: u64,
        ri_lifetime_max_phys_footprint: u64,
        ri_instructions: u64,
        ri_cycles: u64,
        ri_billed_energy: u64,
        ri_serviced_energy: u64,
        ri_interval_max_phys_footprint: u64,
        ri_runnable_time: u64,
    }

    extern "C" {
        fn proc_pid_rusage(pid: libc::c_int, flavor: libc::c_int, buffer: *mut c_void) -> libc::c_int;
        fn proc_listallpids(buffer: *mut c_void, buffersize: libc::c_int) -> libc::c_int;
        fn proc_pidpath(pid: libc::c_int, buffer: *mut c_void, buffersize: u32) -> libc::c_int;
    }

    type ResponsibilityFn = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;

    fn resolve_responsibility_fn() -> Option<ResponsibilityFn> {
        let sym = b"responsibility_get_pid_responsible_for_pid\0";
        unsafe {
            let ptr = libc::dlsym(libc::RTLD_DEFAULT, sym.as_ptr() as *const libc::c_char);
            if ptr.is_null() {
                None
            } else {
                Some(std::mem::transmute::<*mut c_void, ResponsibilityFn>(ptr))
            }
        }
    }

    pub fn pid_phys_footprint(pid: i32) -> Option<u64> {
        let mut info = MaybeUninit::<RusageInfoV4>::zeroed();
        let rc = unsafe {
            proc_pid_rusage(
                pid,
                RUSAGE_INFO_V4,
                info.as_mut_ptr() as *mut c_void,
            )
        };
        if rc == 0 {
            let info = unsafe { info.assume_init() };
            Some(info.ri_phys_footprint)
        } else {
            None
        }
    }

    fn pid_path(pid: i32) -> Option<String> {
        let mut buf = vec![0u8; PROC_PIDPATHINFO_MAXSIZE];
        let rc = unsafe {
            proc_pidpath(
                pid,
                buf.as_mut_ptr() as *mut c_void,
                buf.len() as u32,
            )
        };
        if rc > 0 {
            let cstr = CStr::from_bytes_until_nul(&buf).ok()?;
            Some(cstr.to_string_lossy().into_owned())
        } else {
            None
        }
    }

    fn classify_role(pid: i32, self_pid: i32, name: &str) -> ProcessRole {
        if pid == self_pid {
            ProcessRole::Main
        } else if name.contains("WebContent") {
            ProcessRole::WebkitWebcontent
        } else if name.contains("Networking") {
            ProcessRole::WebkitNetworking
        } else if name.contains("GPU") {
            ProcessRole::WebkitGpu
        } else {
            ProcessRole::Other
        }
    }

    pub fn measure_for_pid(target_pid: i32) -> MemoryFootprintReport {
        let mut processes = Vec::new();
        let resp_fn = resolve_responsibility_fn();

        if let Some(self_bytes) = pid_phys_footprint(target_pid) {
            let name = pid_path(target_pid)
                .and_then(|p| p.rsplit('/').next().map(|s| s.to_string()))
                .unwrap_or_else(|| "wa-diff".to_string());
            processes.push(ProcessFootprintEntry {
                pid: target_pid,
                name,
                role: ProcessRole::Main,
                phys_footprint_bytes: self_bytes,
            });
        }

        let method = if let Some(get_responsible) = resp_fn {
            let count_hint = unsafe { proc_listallpids(std::ptr::null_mut(), 0) };
            let cap = (count_hint.max(256) as usize) + 128;
            let mut pids = vec![0i32; cap];
            let bytes = (pids.len() * std::mem::size_of::<i32>()) as libc::c_int;
            let actual = unsafe { proc_listallpids(pids.as_mut_ptr() as *mut c_void, bytes) };
            let count = if actual > 0 {
                (actual as usize).min(pids.len())
            } else {
                0
            };

            for &pid in &pids[..count] {
                if pid <= 0 || pid == target_pid {
                    continue;
                }
                let responsible = unsafe { get_responsible(pid) };
                if responsible != target_pid {
                    continue;
                }
                let path = pid_path(pid).unwrap_or_default();
                let name = path
                    .rsplit('/')
                    .next()
                    .unwrap_or("helper")
                    .to_string();
                let is_webkit = path.contains("WebKit") || name.contains("WebKit");
                let is_child_helper = name.contains("wa-diff") || is_webkit;
                if !is_child_helper {
                    continue;
                }
                if let Some(fp) = pid_phys_footprint(pid) {
                    processes.push(ProcessFootprintEntry {
                        pid,
                        role: classify_role(pid, target_pid, &name),
                        name,
                        phys_footprint_bytes: fp,
                    });
                }
            }
            AttributionMethod::ResponsiblePid
        } else {
            AttributionMethod::SelfOnly
        };

        let total_bytes: u64 = processes.iter().map(|p| p.phys_footprint_bytes).sum();
        let total_mb = (total_bytes as f64) / (1024.0 * 1024.0);
        MemoryFootprintReport {
            total_phys_footprint_bytes: total_bytes,
            total_mb: (total_mb * 100.0).round() / 100.0,
            attribution_method: method,
            processes,
            captured_at: Utc::now().to_rfc3339(),
        }
    }
}

pub fn measure_wa_diff_footprint() -> MemoryFootprintReport {
    let self_pid = std::process::id() as i32;
    measure_footprint_for_pid(self_pid)
}

pub fn measure_footprint_for_pid(pid: i32) -> MemoryFootprintReport {
    #[cfg(target_os = "macos")]
    {
        macos::measure_for_pid(pid)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = pid;
        MemoryFootprintReport {
            total_phys_footprint_bytes: 0,
            total_mb: 0.0,
            attribution_method: AttributionMethod::SelfOnly,
            processes: Vec::new(),
            captured_at: Utc::now().to_rfc3339(),
        }
    }
}

//! Memory readings for one process, and a sampler that keeps the highest.
//!
//! On macOS a reading has resident memory and the memory footprint that
//! Activity Monitor shows (which counts GPU buffers and leaves out model files
//! that are only mapped). Elsewhere it has resident memory only.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use serde::Serialize;

const MB: f64 = 1024.0 * 1024.0;
const SAMPLE_EVERY: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct Reading {
    pub resident_mb: f64,
    pub footprint_mb: Option<f64>,
}

impl Reading {
    fn max(self, other: Reading) -> Reading {
        Reading {
            resident_mb: self.resident_mb.max(other.resident_mb),
            footprint_mb: match (self.footprint_mb, other.footprint_mb) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            },
        }
    }

    /// This reading less `base`, for the memory a step added.
    pub fn minus(self, base: Reading) -> Reading {
        Reading {
            resident_mb: self.resident_mb - base.resident_mb,
            footprint_mb: self.footprint_mb.zip(base.footprint_mb).map(|(a, b)| a - b),
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    /// `struct rusage_info_v4` from <sys/resource.h>: a 16-byte UUID then 35
    /// 64-bit counters (296 bytes).
    #[repr(C)]
    pub struct RusageInfoV4 {
        pub uuid: [u8; 16],
        pub counters: [u64; 35],
    }

    pub const RUSAGE_INFO_V4: i32 = 4;
    pub const RESIDENT: usize = 6; // ri_resident_size
    pub const FOOTPRINT: usize = 7; // ri_phys_footprint
    pub const LIFETIME_MAX_FOOTPRINT: usize = 28; // ri_lifetime_max_phys_footprint

    extern "C" {
        pub fn proc_pid_rusage(pid: i32, flavor: i32, buffer: *mut RusageInfoV4) -> i32;
    }

    pub fn read(pid: u32) -> Option<[u64; 35]> {
        let mut info = RusageInfoV4 {
            uuid: [0; 16],
            counters: [0; 35],
        };
        // SAFETY: `info` has the layout of rusage_info_v4, the flavor asked for.
        let status = unsafe { proc_pid_rusage(pid as i32, RUSAGE_INFO_V4, &mut info) };
        (status == 0).then_some(info.counters)
    }
}

/// Current memory of a process, or `None` if it has exited.
#[cfg(target_os = "macos")]
pub fn read(pid: u32) -> Option<Reading> {
    let c = mac::read(pid)?;
    Some(Reading {
        resident_mb: c[mac::RESIDENT] as f64 / MB,
        footprint_mb: Some(c[mac::FOOTPRINT] as f64 / MB),
    })
}

#[cfg(not(target_os = "macos"))]
pub fn read(pid: u32) -> Option<Reading> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new();
    let pid = Pid::from_u32(pid);
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::new().with_memory(),
    );
    sys.process(pid).map(|p| Reading {
        resident_mb: p.memory() as f64 / MB,
        footprint_mb: None,
    })
}

/// The processes' readings added up; `None` if none is running.
fn total(pids: &[u32]) -> Option<Reading> {
    let readings: Vec<Reading> = pids.iter().filter_map(|pid| read(*pid)).collect();
    (!readings.is_empty()).then(|| Reading {
        resident_mb: readings.iter().map(|r| r.resident_mb).sum(),
        footprint_mb: readings.iter().map(|r| r.footprint_mb).sum(),
    })
}

/// The highest footprint the process has had since it started, as the kernel
/// records it, so it includes peaks shorter than the sampling interval.
#[cfg(target_os = "macos")]
pub fn lifetime_peak_footprint_mb(pid: u32) -> Option<f64> {
    mac::read(pid).map(|c| c[mac::LIFETIME_MAX_FOOTPRINT] as f64 / MB)
}

#[cfg(not(target_os = "macos"))]
pub fn lifetime_peak_footprint_mb(_pid: u32) -> Option<f64> {
    None
}

/// Reads processes every 100 ms on its own thread and keeps the highest
/// total (the processes' readings added up at the same moment).
pub struct Sampler {
    stop: Arc<AtomicBool>,
    handle: JoinHandle<Reading>,
}

impl Sampler {
    pub fn start(pids: Vec<u32>) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let handle = std::thread::spawn(move || {
            let mut peak = Reading::default();
            loop {
                let done = flag.load(Ordering::Relaxed);
                if let Some(total) = total(&pids) {
                    peak = peak.max(total);
                }
                if done {
                    return peak;
                }
                std::thread::sleep(SAMPLE_EVERY);
            }
        });
        Sampler { stop, handle }
    }

    pub fn stop(self) -> Reading {
        self.stop.store(true, Ordering::Relaxed);
        self.handle.join().unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_this_process() {
        let reading = read(std::process::id()).expect("own process");
        assert!(reading.resident_mb > 1.0);
        if cfg!(target_os = "macos") {
            let footprint = reading.footprint_mb.expect("footprint on macOS");
            assert!(footprint > 0.1);
            let peak = lifetime_peak_footprint_mb(std::process::id()).unwrap();
            assert!(peak >= footprint);
        }
    }

    #[test]
    fn sampler_sees_a_new_allocation() {
        let sampler = Sampler::start(vec![std::process::id()]);
        std::thread::sleep(Duration::from_millis(150));
        let before = read(std::process::id()).unwrap();
        let block = vec![1u8; 300 * 1024 * 1024];
        std::thread::sleep(Duration::from_millis(350));
        let peak = sampler.stop();
        assert!(block.iter().step_by(4096).all(|b| *b == 1));
        assert!(peak.resident_mb - before.resident_mb > 250.0, "{peak:?} vs {before:?}");
    }
}

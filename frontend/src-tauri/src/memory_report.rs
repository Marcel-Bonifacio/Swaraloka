//! Memory log: the most memory Swaraloka used during each recording, each
//! transcription of an imported or re-transcribed meeting, and each built-in
//! summary. One JSON line per phase goes to `memory-log.jsonl` in the log
//! folder, so the memory tiers can be checked on real machines
//! (see docs/memory-benchmarks.md).
//!
//! A line holds the phase, how long it ran, the memory before it and at its
//! peak, the tier and its target, the app version and the machine's RAM and
//! platform. Nothing about the meeting itself. The models in use are not
//! recorded: Settings can replace the tier's defaults. The file stays on the computer.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use log::{info, warn};
use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);
const LOG_FILE: &str = "memory-log.jsonl";
const OLD_LOG_FILE: &str = "memory-log.1.jsonl";
/// The log moves to `OLD_LOG_FILE` past this size, so at most two are kept.
const MAX_LOG_BYTES: u64 = 256 * 1024;
const MB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Recording,
    Transcription,
    Summary,
}

/// Memory of the app and its summary helper together, in MB.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Usage {
    pub resident_mb: u64,
    /// What Activity Monitor shows; macOS only. It counts GPU memory, which
    /// resident memory can miss, and leaves out model files that are only
    /// mapped.
    pub footprint_mb: Option<u64>,
}

/// A phase being measured.
#[derive(Debug, Clone, Copy)]
struct Open {
    phase: Phase,
    started: Instant,
    before: Usage,
    peak: Usage,
}

/// What a finished phase used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Finished {
    pub phase: Phase,
    pub seconds: u64,
    pub before: Usage,
    pub peak: Usage,
}

/// Follows the current phase from one reading to the next.
#[derive(Debug, Default)]
pub struct Tracker {
    open: Option<Open>,
}

fn higher(a: Usage, b: Usage) -> Usage {
    Usage {
        resident_mb: a.resident_mb.max(b.resident_mb),
        footprint_mb: match (a.footprint_mb, b.footprint_mb) {
            (Some(x), Some(y)) => Some(x.max(y)),
            (x, y) => x.or(y),
        },
    }
}

impl Tracker {
    /// Whether a reading is needed: a phase is running or one just ended.
    pub fn wants_reading(&self, phase: Option<Phase>) -> bool {
        phase.is_some() || self.open.is_some()
    }

    /// Takes the phase now running and a reading, and returns the phase that
    /// just finished, if one did. A change of phase finishes the old one and
    /// starts the new one with this reading as its "before".
    pub fn update(&mut self, phase: Option<Phase>, usage: Usage, now: Instant) -> Option<Finished> {
        let mut finished = None;
        if let Some(open) = self.open.as_mut() {
            if Some(open.phase) == phase {
                open.peak = higher(open.peak, usage);
                return None;
            }
            finished = Some(Finished {
                phase: open.phase,
                seconds: now.duration_since(open.started).as_secs(),
                before: open.before,
                peak: higher(open.peak, usage),
            });
        }
        self.open = phase.map(|phase| Open {
            phase,
            started: now,
            before: usage,
            peak: usage,
        });
        finished
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    finished_at: String,
    phase: Phase,
    seconds: u64,
    before_resident_mb: u64,
    peak_resident_mb: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_footprint_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    peak_footprint_mb: Option<u64>,
    tier: crate::memory_tier::MemoryTier,
    target_mb: u32,
    ram_gb: f64,
    os: &'static str,
    arch: &'static str,
    app_version: &'static str,
}

async fn current_phase() -> Option<Phase> {
    if crate::audio::recording_commands::is_recording().await {
        Some(Phase::Recording)
    } else if crate::audio::import::is_import_in_progress()
        || crate::audio::retranscription::is_retranscription_in_progress()
    {
        Some(Phase::Transcription)
    } else if crate::summary::summary_engine::client::summary_in_progress() {
        Some(Phase::Summary)
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn footprint_bytes(pid: u32) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v4>::zeroed();
    // SAFETY: `info` is a rusage_info_v4, the flavor requested.
    let status = unsafe {
        libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V4,
            info.as_mut_ptr() as *mut libc::rusage_info_t,
        )
    };
    // SAFETY: the call filled the struct when it returned 0.
    (status == 0).then(|| unsafe { info.assume_init() }.ri_phys_footprint)
}

#[cfg(not(target_os = "macos"))]
fn footprint_bytes(_pid: u32) -> Option<u64> {
    None
}

async fn read_usage(sys: &mut System, own_pid: Option<Pid>) -> Usage {
    let mut pids: Vec<Pid> = own_pid.into_iter().collect();
    if let Some(helper) = crate::summary::summary_engine::client::summary_helper_pid().await {
        pids.push(Pid::from_u32(helper));
    }
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::new().with_memory(),
    );
    let resident: u64 = pids
        .iter()
        .filter_map(|pid| sys.process(*pid))
        .map(|p| p.memory())
        .sum();
    let footprints: Vec<Option<u64>> = pids.iter().map(|pid| footprint_bytes(pid.as_u32())).collect();
    // A helper that exited between the two reads adds nothing to either.
    let footprint = footprints.iter().any(Option::is_some).then(|| {
        footprints.iter().flatten().sum::<u64>() / MB
    });
    Usage {
        resident_mb: resident / MB,
        footprint_mb: footprint,
    }
}

fn entry(done: Finished) -> Entry {
    let profile = crate::memory_tier::active_profile();
    Entry {
        finished_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        phase: done.phase,
        seconds: done.seconds,
        before_resident_mb: done.before.resident_mb,
        peak_resident_mb: done.peak.resident_mb,
        before_footprint_mb: done.before.footprint_mb,
        peak_footprint_mb: done.peak.footprint_mb,
        tier: profile.tier,
        target_mb: profile.ceiling_mb,
        ram_gb: (crate::memory_tier::system_info().total_ram_gb * 10.0).round() / 10.0,
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        app_version: env!("CARGO_PKG_VERSION"),
    }
}

/// Appends one line, first moving a full log aside.
fn append(dir: &Path, line: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(LOG_FILE);
    if std::fs::metadata(&path).map(|m| m.len() > MAX_LOG_BYTES).unwrap_or(false) {
        std::fs::rename(&path, dir.join(OLD_LOG_FILE))?;
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "{line}")
}

/// Starts the memory log. `log_dir` is the app's log folder; without one the
/// peaks only go to the app log.
pub fn start(log_dir: Option<PathBuf>) {
    tauri::async_runtime::spawn(async move {
        let mut sys = System::new();
        let own_pid = sysinfo::get_current_pid().ok();
        let mut tracker = Tracker::default();
        let mut interval = tokio::time::interval(SAMPLE_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            interval.tick().await;
            let phase = current_phase().await;
            if !tracker.wants_reading(phase) {
                continue;
            }
            let usage = read_usage(&mut sys, own_pid).await;
            let Some(done) = tracker.update(phase, usage, Instant::now()) else {
                continue;
            };
            let entry = entry(done);
            info!(
                "Memory during {:?}: {} MB at most ({} MB before), {} s, {:?} tier target {} MB",
                entry.phase,
                entry.peak_footprint_mb.unwrap_or(entry.peak_resident_mb),
                entry.before_footprint_mb.unwrap_or(entry.before_resident_mb),
                entry.seconds,
                entry.tier,
                entry.target_mb
            );
            let Some(dir) = log_dir.as_deref() else {
                continue;
            };
            match serde_json::to_string(&entry) {
                Ok(line) => {
                    if let Err(e) = append(dir, &line) {
                        warn!("Could not write the memory log: {}", e);
                    }
                }
                Err(e) => warn!("Could not write the memory log: {}", e),
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage(resident_mb: u64, footprint_mb: u64) -> Usage {
        Usage {
            resident_mb,
            footprint_mb: Some(footprint_mb),
        }
    }

    #[test]
    fn keeps_the_peak_of_a_phase_and_reports_it_when_it_ends() {
        let mut t = Tracker::default();
        let t0 = Instant::now();
        assert!(!t.wants_reading(None));
        assert_eq!(t.update(Some(Phase::Recording), usage(300, 200), t0), None);
        assert_eq!(t.update(Some(Phase::Recording), usage(900, 1_200), t0 + Duration::from_secs(5)), None);
        assert_eq!(t.update(Some(Phase::Recording), usage(800, 1_100), t0 + Duration::from_secs(9)), None);
        assert!(t.wants_reading(None), "the end of the phase needs one more reading");
        let done = t.update(None, usage(350, 250), t0 + Duration::from_secs(10)).unwrap();
        assert_eq!(done.phase, Phase::Recording);
        assert_eq!(done.seconds, 10);
        assert_eq!(done.before, usage(300, 200));
        assert_eq!(done.peak, usage(900, 1_200));
        assert!(!t.wants_reading(None));
    }

    #[test]
    fn a_new_phase_ends_the_old_one_and_starts_from_the_same_reading() {
        let mut t = Tracker::default();
        let t0 = Instant::now();
        t.update(Some(Phase::Transcription), usage(400, 300), t0);
        let done = t
            .update(Some(Phase::Summary), usage(500, 450), t0 + Duration::from_secs(3))
            .unwrap();
        assert_eq!(done.phase, Phase::Transcription);
        assert_eq!(done.peak, usage(500, 450));
        let done = t
            .update(None, usage(2_000, 2_500), t0 + Duration::from_secs(60))
            .unwrap();
        assert_eq!(done.phase, Phase::Summary);
        assert_eq!(done.before, usage(500, 450));
        assert_eq!(done.peak, usage(2_000, 2_500));
    }

    #[test]
    fn peaks_combine_without_a_footprint() {
        let a = Usage { resident_mb: 10, footprint_mb: None };
        let b = usage(5, 7);
        assert_eq!(higher(a, b), usage(10, 7));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_the_footprint_of_a_process() {
        assert!(footprint_bytes(std::process::id()).unwrap() > MB);
        assert_eq!(footprint_bytes(0x7fff_fff0), None);
    }

    #[tokio::test]
    async fn reads_the_app_without_a_helper() {
        let mut sys = System::new();
        let usage = read_usage(&mut sys, sysinfo::get_current_pid().ok()).await;
        assert!(usage.resident_mb > 0);
        assert_eq!(usage.footprint_mb.is_some(), cfg!(target_os = "macos"));
    }

    #[test]
    fn the_log_moves_aside_when_full() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(LOG_FILE), vec![b'x'; MAX_LOG_BYTES as usize + 1]).unwrap();
        append(dir.path(), "{\"phase\":\"summary\"}").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join(LOG_FILE)).unwrap(),
            "{\"phase\":\"summary\"}\n"
        );
        assert!(dir.path().join(OLD_LOG_FILE).exists());
        append(dir.path(), "{}").unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join(LOG_FILE)).unwrap().lines().count(), 2);
    }
}

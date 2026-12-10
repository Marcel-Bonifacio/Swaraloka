//! Memory watchdog: every few seconds, checks how much memory the computer has
//! free and how much Swaraloka itself uses.
//!
//! When free memory runs low it releases the summary model if no summary is
//! using it and the speech model if no recording or import is, and tells the
//! UI once (`memory-pressure`), which asks the user to
//! close other apps. It does not stop a recording or a summary.
//!
//! It also logs, once per episode, when Swaraloka and its summary helper use
//! more than the memory tier's target, so tiers can be checked on real
//! machines.

use std::time::Duration;

use log::{info, warn};
use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter, Runtime};

const CHECK_INTERVAL: Duration = Duration::from_secs(5);

/// Shortest time between two low-memory notices.
const NOTICE_INTERVAL: Duration = Duration::from_secs(10 * 60);

/// Usage this far above the tier's target counts as over it, so normal
/// variation does not log.
const OVER_TARGET_FACTOR: f64 = 1.25;

const MB: u64 = 1024 * 1024;

/// Free memory, in MB, below which the computer counts as low on memory:
/// about 8% of RAM, at least 512 MB and at most 1.5 GB.
pub fn low_memory_threshold_mb(total_mb: u64) -> u64 {
    (total_mb / 12).clamp(512, 1_536)
}

/// Tracks a reading against a limit with a gap between entering and leaving,
/// so a value that hovers near the limit does not flip back and forth.
#[derive(Debug, Default)]
struct Episode {
    active: bool,
}

impl Episode {
    /// Returns true when this reading starts a new episode.
    fn update(&mut self, starts: bool, ends: bool) -> bool {
        if !self.active && starts {
            self.active = true;
            return true;
        }
        if self.active && ends {
            self.active = false;
        }
        false
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryPressure {
    pub available_mb: u64,
    pub recording: bool,
}

/// Log note for the models released on low memory.
fn released_note(summary: bool, speech: bool) -> &'static str {
    match (summary, speech) {
        (true, true) => "; released the idle summary and speech models",
        (true, false) => "; released the idle summary model",
        (false, true) => "; released the idle speech model",
        (false, false) => "",
    }
}

pub fn start<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let mut sys = System::new();
        let own_pid = sysinfo::get_current_pid().ok();
        let mut low = Episode::default();
        let mut over_target = Episode::default();
        let mut last_notice: Option<std::time::Instant> = None;
        let mut interval = tokio::time::interval(CHECK_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            interval.tick().await;

            sys.refresh_memory();
            let total_mb = sys.total_memory() / MB;
            let available_mb = sys.available_memory() / MB;
            if total_mb == 0 {
                continue;
            }

            let threshold = low_memory_threshold_mb(total_mb);
            if low.update(available_mb < threshold, available_mb > threshold * 3 / 2) {
                let summary_released =
                    crate::summary::summary_engine::client::release_idle_summary_model().await;
                let speech_released = crate::speech_idle::release_idle_speech_model().await;
                let recording = crate::audio::recording_commands::is_recording().await;
                warn!(
                    "Low memory: {} MB of {} MB free{}",
                    available_mb,
                    total_mb,
                    released_note(summary_released, speech_released)
                );
                if last_notice.map_or(true, |at| at.elapsed() >= NOTICE_INTERVAL) {
                    last_notice = Some(std::time::Instant::now());
                    let payload = MemoryPressure {
                        available_mb,
                        recording,
                    };
                    if let Err(e) = app.emit("memory-pressure", payload) {
                        warn!("Could not send the low-memory notice: {}", e);
                    }
                }
            }

            // Swaraloka's own use: the app and the summary helper.
            let mut pids: Vec<Pid> = own_pid.into_iter().collect();
            if let Some(helper) = crate::summary::summary_engine::client::summary_helper_pid().await
            {
                pids.push(Pid::from_u32(helper));
            }
            sys.refresh_processes_specifics(
                ProcessesToUpdate::Some(&pids),
                true,
                ProcessRefreshKind::new().with_memory(),
            );
            let used_mb: u64 = pids
                .iter()
                .filter_map(|pid| sys.process(*pid))
                .map(|p| p.memory() / MB)
                .sum();
            let profile = crate::memory_tier::active_profile();
            let target_mb = u64::from(profile.ceiling_mb);
            let limit_mb = (target_mb as f64 * OVER_TARGET_FACTOR) as u64;
            if over_target.update(used_mb > limit_mb, used_mb <= target_mb) {
                info!(
                    "Swaraloka is using {} MB, above the {:?} tier's target of {} MB",
                    used_mb, profile.tier, target_mb
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threshold_scales_with_ram_within_bounds() {
        assert_eq!(low_memory_threshold_mb(4 * 1024), 512);
        assert_eq!(low_memory_threshold_mb(8 * 1024), 682);
        assert_eq!(low_memory_threshold_mb(16 * 1024), 1_365);
        assert_eq!(low_memory_threshold_mb(64 * 1024), 1_536);
    }

    #[test]
    fn episode_starts_once_and_ends_only_past_the_gap() {
        let mut e = Episode::default();
        assert!(e.update(true, false)); // drops below the limit
        assert!(!e.update(true, false)); // still low: no second start
        assert!(!e.update(false, false)); // between limit and gap: still active
        assert!(!e.update(true, false)); // dips again: same episode
        assert!(!e.update(false, true)); // recovers past the gap
        assert!(e.update(true, false)); // a new episode
    }
}

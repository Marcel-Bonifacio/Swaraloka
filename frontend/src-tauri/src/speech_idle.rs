//! Unloads the speech model once nothing has used it for a while.
//!
//! Recording, import and re-transcription each unload the speech model when
//! they finish. A model can still stay loaded with nothing using it: a
//! recording that failed to start after loading it, a model check, or a stop
//! that unloaded the other engine after the provider changed. Every 30 seconds
//! this checks for such a model and unloads it once it has been idle for the
//! memory tier's `speech_model_idle_secs`. The memory watchdog also calls
//! [`release_idle_speech_model`] when the computer runs low on memory.

use std::time::Duration;

use log::info;
use tokio::time::Instant;

const CHECK_INTERVAL: Duration = Duration::from_secs(30);

/// True while a recording (until its stop has finished), an import or a
/// re-transcription may use the speech model. Each sets its flag before it
/// loads the model.
///
/// Recording relies on both start paths in `recording_commands` setting
/// `IS_RECORDING` before they release the engine lifecycle lock, and on the
/// stop path clearing it only after it has unloaded the model itself. A live
/// recording's worker drops every chunk while the model is unloaded, so keep
/// that order if those paths change.
async fn speech_model_in_use() -> bool {
    crate::audio::recording_commands::is_recording().await
        || crate::audio::import::is_import_in_progress()
        || crate::audio::retranscription::is_retranscription_in_progress()
}

fn whisper_engine() -> Option<std::sync::Arc<crate::whisper_engine::WhisperEngine>> {
    let guard = crate::whisper_engine::commands::WHISPER_ENGINE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    guard.as_ref().cloned()
}

fn parakeet_engine() -> Option<std::sync::Arc<crate::parakeet_engine::ParakeetEngine>> {
    let guard = crate::parakeet_engine::commands::PARAKEET_ENGINE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    guard.as_ref().cloned()
}

async fn speech_model_loaded() -> bool {
    if let Some(engine) = whisper_engine() {
        if engine.is_model_loaded().await {
            return true;
        }
    }
    match parakeet_engine() {
        Some(engine) => engine.is_model_loaded().await,
        None => false,
    }
}

/// Unloads the Whisper and Parakeet models if no recording, import or
/// re-transcription is using them. Returns true when a model was unloaded.
pub async fn release_idle_speech_model() -> bool {
    if speech_model_in_use().await {
        return false;
    }
    // A starting recording holds this lock until it is marked as recording, and
    // an import or re-transcription sets its flag before it takes the lock, so
    // none of them can load or reuse the model between this check and the unload.
    // A held lock means one of them has the model now, so this doesn't wait.
    let Some(_lifecycle) = crate::audio::common::try_engine_lifecycle_lock() else {
        return false;
    };
    if speech_model_in_use().await {
        return false;
    }
    let mut released = false;
    if let Some(engine) = whisper_engine() {
        released |= engine.unload_model().await;
    }
    if let Some(engine) = parakeet_engine() {
        released |= engine.unload_model().await;
    }
    released
}

/// How long the speech model has been loaded with nothing using it.
#[derive(Debug, Default)]
struct IdleClock {
    since: Option<Instant>,
}

impl IdleClock {
    /// Records one check. Returns true once the model has been idle for at
    /// least `limit`; any check where it is in use or unloaded starts over.
    fn update(&mut self, idle: bool, now: Instant, limit: Duration) -> bool {
        if !idle {
            self.since = None;
            return false;
        }
        let since = *self.since.get_or_insert(now);
        now.saturating_duration_since(since) >= limit
    }
}

pub fn start() {
    tauri::async_runtime::spawn(async move {
        let mut clock = IdleClock::default();
        let mut interval = tokio::time::interval(CHECK_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            interval.tick().await;

            // Checked in this order so a live recording never waits on the
            // engine's lock for this check.
            let idle = !speech_model_in_use().await && speech_model_loaded().await;
            let limit_secs = crate::memory_tier::active_profile().speech_model_idle_secs;
            if clock.update(idle, Instant::now(), Duration::from_secs(limit_secs)) {
                clock = IdleClock::default();
                if release_idle_speech_model().await {
                    info!(
                        "Unloaded the speech model after {} minutes unused",
                        limit_secs / 60
                    );
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMIT: Duration = Duration::from_secs(300);

    #[test]
    fn unloads_only_after_the_limit() {
        let start = Instant::now();
        let mut clock = IdleClock::default();
        assert!(!clock.update(true, start, LIMIT));
        assert!(!clock.update(true, start + Duration::from_secs(299), LIMIT));
        assert!(clock.update(true, start + LIMIT, LIMIT));
    }

    #[test]
    fn use_or_unload_starts_the_count_again() {
        let start = Instant::now();
        let mut clock = IdleClock::default();
        assert!(!clock.update(true, start, LIMIT));
        assert!(!clock.update(false, start + Duration::from_secs(200), LIMIT));
        assert!(!clock.update(true, start + Duration::from_secs(230), LIMIT));
        assert!(!clock.update(true, start + Duration::from_secs(500), LIMIT));
        assert!(clock.update(true, start + Duration::from_secs(530), LIMIT));
    }

    #[test]
    fn a_shorter_limit_takes_effect_at_once() {
        let start = Instant::now();
        let mut clock = IdleClock::default();
        assert!(!clock.update(true, start, LIMIT));
        assert!(clock.update(
            true,
            start + Duration::from_secs(130),
            Duration::from_secs(120)
        ));
    }
}

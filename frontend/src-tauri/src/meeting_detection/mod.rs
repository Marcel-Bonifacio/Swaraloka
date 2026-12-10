//! Meeting detection: when another app (Zoom, Teams, a browser) starts using the microphone
//! and no recording is running, Swaraloka offers to record. It checks which apps have the
//! microphone open every few seconds; it never listens to the audio itself, and nothing
//! leaves the computer. Turned on or off with "Offer to record calls" in Settings > Recording.

mod detector;
mod platform;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use log::info;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::notifications::commands::NotificationManagerState;
use detector::Detector;

const CHECK_EVERY: Duration = Duration::from_secs(4);

static ENABLED: AtomicBool = AtomicBool::new(true);

/// Turns detection on or off, from the recording preferences.
pub fn set_enabled(enabled: bool) {
    if ENABLED.swap(enabled, Ordering::Relaxed) != enabled {
        info!("Meeting detection {}", if enabled { "on" } else { "off" });
    }
}

#[derive(Clone, Serialize)]
struct MeetingDetected {
    /// The app using the microphone, like "Zoom".
    app: String,
}

/// Starts checking in the background, for as long as the app runs.
pub fn start<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        if let Ok(preferences) =
            crate::audio::recording_preferences::load_recording_preferences(&app).await
        {
            set_enabled(preferences.detect_meetings);
        }
        let mut detector = Detector::default();
        // No offers before first-run setup is finished.
        let mut onboarded = false;
        let mut waited: u32 = 0;
        let mut ticks = tokio::time::interval(CHECK_EVERY);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            if !onboarded {
                // Checked about once a minute until first-run setup is done, then never again.
                let check = waited == 0;
                waited = (waited + 1) % 15;
                if !check {
                    continue;
                }
                onboarded = matches!(
                    crate::onboarding::load_onboarding_status(&app).await,
                    Ok(status) if status.completed
                );
            }
            if !onboarded || !ENABLED.load(Ordering::Relaxed) {
                detector = Detector::default();
                continue;
            }
            let recording = crate::audio::recording_commands::is_recording().await;
            let users = tauri::async_runtime::spawn_blocking(platform::mic_users)
                .await
                .unwrap_or_default();
            let Some(user) = detector.update(&users, recording) else {
                continue;
            };
            info!(
                "Meeting detection: {} is using the microphone; offering to record",
                user.name
            );
            let _ = app.emit(
                "meeting-detected",
                MeetingDetected {
                    app: user.name.clone(),
                },
            );
            // The window shows the offer itself when it has focus.
            let focused = app
                .get_webview_window("main")
                .and_then(|window| window.is_focused().ok())
                .unwrap_or(false);
            if !focused {
                let state = app.state::<NotificationManagerState<R>>();
                let manager = state.read().await;
                if let Some(manager) = manager.as_ref() {
                    if let Err(e) = manager.show_meeting_detected(user.name).await {
                        log::warn!("Meeting detection notification failed: {}", e);
                    }
                }
            }
        }
    });
}

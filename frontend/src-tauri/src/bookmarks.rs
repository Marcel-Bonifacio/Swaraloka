//! Moments marked during a recording. While recording, the bookmark button, the tray menu or
//! a global shortcut marks the current point of the recording. Marks are kept in memory until
//! the meeting is saved, which stores them with it; summaries give the marked parts extra weight.
//!
//! Times are seconds from the start of the recording with pauses left out: the same clock as
//! `transcripts.audio_start_time`.

use sqlx::SqlitePool;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Marks the current moment while recording. Registered only while a recording is running.
pub const SHORTCUT: &str = "CmdOrCtrl+Shift+B";
/// Presses closer together than this make one mark.
const MIN_GAP_SECONDS: f64 = 2.0;
/// The most marks kept for one recording.
const MAX_MARKS: usize = 200;
/// Transcript lines taken around a mark for the summary: people mark a moment after hearing it.
const BEFORE_SECONDS: f64 = 30.0;
const AFTER_SECONDS: f64 = 10.0;
/// Limits on what a summary is given, so the marked moments stay a small part of the prompt
/// (about 1,500 tokens at most) and fit the context of small local models.
const SUMMARY_MARKS: usize = 20;
const MOMENT_CHARS: usize = 600;
const SUMMARY_CHARS: usize = 4000;

static MARKS: Mutex<Vec<f64>> = Mutex::new(Vec::new());

fn marks() -> std::sync::MutexGuard<'static, Vec<f64>> {
    MARKS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Forgets the marks of the previous recording. Called when a recording starts.
pub fn clear() {
    marks().clear();
}

/// The current recording's marks, kept until the next recording starts.
pub fn current() -> Vec<f64> {
    marks().clone()
}

/// Adds `at` unless it is not a valid time, is a repeat press, or the list is full.
fn push(list: &mut Vec<f64>, at: f64) -> bool {
    if !at.is_finite() || at < 0.0 || list.len() >= MAX_MARKS {
        return false;
    }
    if list.iter().any(|m| (m - at).abs() < MIN_GAP_SECONDS) {
        return false;
    }
    list.push(at);
    true
}

/// Valid, distinct marks in time order, at most `MAX_MARKS`.
fn cleaned(input: &[f64]) -> Vec<f64> {
    let mut sorted: Vec<f64> = input.iter().copied().filter(|m| m.is_finite() && *m >= 0.0).collect();
    sorted.sort_by(f64::total_cmp);
    let mut out = Vec::new();
    for at in sorted {
        push(&mut out, at);
    }
    out
}

/// Marks the current moment of the recording and tells the window. Returns the mark's time.
pub fn mark<R: Runtime>(app: &AppHandle<R>) -> Result<f64, String> {
    let at = crate::audio::recording_commands::active_recording_seconds()
        .ok_or_else(|| "Nothing is recording.".to_string())?;
    let count = {
        let mut list = marks();
        push(&mut list, at).then(|| list.len())
    };
    if let Some(count) = count {
        let _ = app.emit("bookmark-added", serde_json::json!({ "at": at }));
        log::info!("Moment marked; marks={}", count);
    }
    Ok(at)
}

/// Registers the shortcut while a recording runs and releases it otherwise, so it doesn't take
/// the key from other apps the rest of the time.
pub async fn sync_shortcut<R: Runtime>(app: &AppHandle<R>, recording: bool) {
    let app = app.clone();
    // Registration waits for the main thread, so it must not run on an async worker.
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let Some(shortcuts) = app.try_state::<tauri_plugin_global_shortcut::GlobalShortcut<R>>() else {
            return;
        };
        let registered = shortcuts.is_registered(SHORTCUT);
        let result = match (recording, registered) {
            (true, false) => shortcuts.register(SHORTCUT),
            (false, true) => shortcuts.unregister(SHORTCUT),
            _ => return,
        };
        if let Err(e) = result {
            log::warn!("Bookmark shortcut not {}: {}", if recording { "set" } else { "released" }, e);
        }
    })
    .await;
}

/// Stores a saved meeting's marks.
pub async fn save(pool: &SqlitePool, meeting_id: &str, input: &[f64]) -> Result<usize, sqlx::Error> {
    let list = cleaned(input);
    if list.is_empty() {
        return Ok(0);
    }
    let now = chrono::Utc::now().to_rfc3339();
    let mut tx = pool.begin().await?;
    for at in &list {
        sqlx::query("INSERT INTO bookmarks (meeting_id, at_seconds, created_at) VALUES (?, ?, ?)")
            .bind(meeting_id)
            .bind(at)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(list.len())
}

pub async fn for_meeting(pool: &SqlitePool, meeting_id: &str) -> Result<Vec<f64>, sqlx::Error> {
    sqlx::query_scalar("SELECT at_seconds FROM bookmarks WHERE meeting_id = ? ORDER BY at_seconds")
        .bind(meeting_id)
        .fetch_all(pool)
        .await
}

/// `MM:SS` with minutes unbounded, as in the transcript the summary is given.
fn clock(seconds: f64) -> String {
    let s = seconds.max(0.0) as u64;
    format!("{:02}:{:02}", s / 60, s % 60)
}

/// One block per mark: its time, then what was said around it.
fn format_moments(moments: &[(f64, Vec<(f64, String)>)]) -> String {
    let mut out = String::new();
    for (at, lines) in moments.iter().take(SUMMARY_MARKS) {
        let mut text = String::new();
        for (start, line) in lines {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            text.push_str(&format!("[{}] {}\n", clock(*start), line));
        }
        if text.is_empty() {
            continue;
        }
        if text.chars().count() > MOMENT_CHARS {
            text = text.chars().take(MOMENT_CHARS).collect::<String>() + "…\n";
        }
        let block = format!("Marked at {}:\n{}", clock(*at), text);
        if out.chars().count() + block.chars().count() > SUMMARY_CHARS {
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&block);
    }
    out.trim_end().to_string()
}

/// What was said around each of a meeting's marks, for the summary. Empty when it has none.
pub async fn summary_context(pool: &SqlitePool, meeting_id: &str) -> String {
    let list = match for_meeting(pool, meeting_id).await {
        Ok(list) => list,
        Err(e) => {
            log::warn!("Marked moments not read for the summary: {}", e);
            return String::new();
        }
    };
    let mut moments = Vec::new();
    for at in list.into_iter().take(SUMMARY_MARKS) {
        // Lines that overlap the window, so a long line still running at the mark counts.
        let lines: Vec<(f64, String)> = sqlx::query_as(
            "SELECT audio_start_time, transcript FROM transcripts
             WHERE meeting_id = ? AND audio_start_time <= ?
               AND COALESCE(audio_end_time, audio_start_time) >= ?
             ORDER BY audio_start_time",
        )
        .bind(meeting_id)
        .bind(at + AFTER_SECONDS)
        .bind(at - BEFORE_SECONDS)
        .fetch_all(pool)
        .await
        .unwrap_or_default();
        moments.push((at, lines));
    }
    format_moments(&moments)
}

#[tauri::command]
pub async fn mark_moment<R: Runtime>(app: AppHandle<R>) -> Result<f64, String> {
    mark(&app)
}

/// The current recording's marks, so the window can show them again after a reload.
#[tauri::command]
pub async fn get_recording_bookmarks() -> Vec<f64> {
    current()
}

#[tauri::command]
pub async fn get_meeting_bookmarks(
    state: tauri::State<'_, crate::state::AppState>,
    meeting_id: String,
) -> Result<Vec<f64>, String> {
    for_meeting(state.db_manager.pool(), &meeting_id)
        .await
        .map_err(|e| format!("Couldn't read the marked moments: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeat_presses_and_bad_times_are_dropped() {
        let mut list = Vec::new();
        assert!(push(&mut list, 10.0));
        assert!(!push(&mut list, 11.5), "a second press within 2 s is the same mark");
        assert!(push(&mut list, 12.5));
        assert!(!push(&mut list, f64::NAN));
        assert!(!push(&mut list, -1.0));
        assert_eq!(list, vec![10.0, 12.5]);
        assert_eq!(cleaned(&[30.0, 5.0, 5.5, f64::INFINITY, 20.0]), vec![5.0, 20.0, 30.0]);
        assert_eq!(cleaned(&vec![0.0; 1]).len(), 1);
        let many: Vec<f64> = (0..500).map(|i| i as f64 * 10.0).collect();
        assert_eq!(cleaned(&many).len(), MAX_MARKS);
    }

    #[test]
    fn moments_show_their_time_and_what_was_said() {
        let text = format_moments(&[
            (75.0, vec![(50.0, "We ship on Friday.".into()), (70.0, "  ".into())]),
            (300.0, vec![]),
            (3725.0, vec![(3720.0, "Budget is approved.".into())]),
        ]);
        assert_eq!(
            text,
            "Marked at 01:15:\n[00:50] We ship on Friday.\n\nMarked at 62:05:\n[62:00] Budget is approved."
        );
        let long = format_moments(&[(1.0, vec![(0.0, "x".repeat(2000))])]);
        assert!(long.chars().count() < MOMENT_CHARS + 40);
        let many: Vec<(f64, Vec<(f64, String)>)> =
            (0..20).map(|i| (i as f64 * 60.0, vec![(i as f64 * 60.0, "y".repeat(2000))])).collect();
        assert!(format_moments(&many).chars().count() <= SUMMARY_CHARS);
        assert_eq!(format_moments(&[]), "");
    }
}

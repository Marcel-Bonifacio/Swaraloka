//! Privacy: deleting old meetings and recordings on a schedule, the activity log, and
//! encrypting the meetings database.

pub mod activity;
pub mod encryption;
pub mod files;

use crate::database::repositories::meeting::MeetingsRepository;
use crate::state::AppState;
use activity::Actor;
use serde::Serialize;
use serde_json::json;
use sqlx::{Row, SqlitePool};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_store::StoreExt;

const STORE_FILE: &str = "privacy.json";
const STORE_KEY: &str = "preferences";
/// How often old meetings are looked for while Swaraloka is open.
const SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);
const MAX_DAYS: u32 = 3650;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    /// Delete whole meetings (transcript, summary, notes and recording) after this many days.
    pub delete_meetings_after_days: Option<u32>,
    /// Delete only the recording after this many days, keeping the transcript and summary.
    pub delete_audio_after_days: Option<u32>,
    /// Encrypt the meetings database; applied the next time Swaraloka opens. `None` when no
    /// choice was ever made or the file can't be read: the database is then left as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encrypt_meetings: Option<bool>,
}

impl Preferences {
    fn checked(self) -> Result<Self, String> {
        for days in [
            self.delete_meetings_after_days,
            self.delete_audio_after_days,
        ]
        .into_iter()
        .flatten()
        {
            if days == 0 || days > MAX_DAYS {
                return Err(format!("Choose between 1 and {MAX_DAYS} days."));
            }
        }
        Ok(self)
    }

    /// Reads each setting on its own, so one bad value can't reset the others (above all,
    /// can't turn encryption off).
    fn from_value(value: &serde_json::Value) -> Self {
        let days = |key: &str| {
            value
                .get(key)
                .and_then(serde_json::Value::as_u64)
                .filter(|d| (1..=MAX_DAYS as u64).contains(d))
                .map(|d| d as u32)
        };
        Preferences {
            delete_meetings_after_days: days("deleteMeetingsAfterDays"),
            delete_audio_after_days: days("deleteAudioAfterDays"),
            encrypt_meetings: value
                .get("encryptMeetings")
                .and_then(serde_json::Value::as_bool),
        }
    }
}

/// Settings are read, changed and written one change at a time.
static STORE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn load<R: Runtime>(app: &AppHandle<R>) -> Preferences {
    app.store(STORE_FILE)
        .ok()
        .and_then(|store| store.get(STORE_KEY))
        .map(|value| Preferences::from_value(&value))
        .unwrap_or_default()
}

fn save<R: Runtime>(app: &AppHandle<R>, prefs: &Preferences) -> Result<(), String> {
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    store.set(
        STORE_KEY,
        serde_json::to_value(prefs).map_err(|e| e.to_string())?,
    );
    store.save().map_err(|e| e.to_string())
}

fn pool<R: Runtime>(app: &AppHandle<R>) -> Option<SqlitePool> {
    app.try_state::<AppState>()
        .map(|state| state.db_manager.pool().clone())
}

/// Adds to the activity log from anywhere that has the app handle. Does nothing before the
/// database is open (first launch).
pub async fn note<R: Runtime>(
    app: &AppHandle<R>,
    actor: Actor,
    action: &str,
    object_id: Option<&str>,
    details: serde_json::Value,
) {
    if let Some(pool) = pool(app) {
        activity::note(&pool, actor, action, object_id, details).await;
    }
}

// --- deleting meetings -------------------------------------------------------------------

/// A meeting folder is only touched if it is an existing folder inside the recordings folder,
/// so a damaged or planted `folder_path` such as "" or "/" can't point at a drive, the home
/// folder or anything else on the disk. A folder that is gone has nothing left to remove.
fn meeting_folder(folder_path: Option<String>) -> Option<PathBuf> {
    let folder = PathBuf::from(folder_path?.trim());
    let home = dirs::home_dir();
    let ok = folder.is_absolute()
        && folder.parent().and_then(Path::parent).is_some()
        && home.as_deref() != Some(folder.as_path());
    ok.then_some(folder)
        .and_then(|folder| crate::meeting_paths::checked(&folder).ok())
}

struct MeetingRow {
    id: String,
    created_at: chrono::DateTime<chrono::Utc>,
    folder: Option<PathBuf>,
}

async fn meetings(pool: &SqlitePool) -> sqlx::Result<Vec<MeetingRow>> {
    let rows = sqlx::query("SELECT id, created_at, folder_path FROM meetings")
        .fetch_all(pool)
        .await?;
    Ok(rows
        .iter()
        .filter_map(|r| {
            let created: crate::database::models::DateTimeUtc = r.try_get("created_at").ok()?;
            Some(MeetingRow {
                id: r.get("id"),
                created_at: created.0,
                folder: meeting_folder(r.get("folder_path")),
            })
        })
        .collect())
}

async fn on_disk<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(f)
        .await
        .expect("file removal task panicked")
}

/// Folds deleted pages out of the write-ahead log, so deleted text doesn't linger there.
async fn checkpoint(pool: &SqlitePool) {
    if let Err(e) = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(pool)
        .await
    {
        log::warn!("Checkpoint after deleting failed: {e}");
    }
}

/// Deletes a meeting's rows and the files Swaraloka wrote for it, and logs it.
/// Returns false when there was no such meeting.
pub async fn delete_meeting(
    pool: &SqlitePool,
    meeting_id: &str,
    actor: Actor,
    reason: &str,
) -> Result<bool, String> {
    let row = sqlx::query("SELECT created_at, folder_path FROM meetings WHERE id = ?")
        .bind(meeting_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    let Some(row) = row else { return Ok(false) };
    let created: Option<crate::database::models::DateTimeUtc> = row.try_get("created_at").ok();
    let folder_path: Option<String> = row.get("folder_path");
    // Two meetings can share a folder (same title in the same minute, or a recovered
    // recording); its files then stay until the last of them is deleted.
    let shared: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM meetings WHERE folder_path = ? AND id != ?")
            .bind(&folder_path)
            .bind(meeting_id)
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;
    let folder = if shared > 0 {
        None
    } else {
        meeting_folder(folder_path.clone())
    };
    // A folder that exists but isn't inside the recordings folder is left alone; say so
    // rather than reporting nothing to remove.
    let left_outside = shared == 0
        && folder.is_none()
        && folder_path
            .as_deref()
            .map(str::trim)
            .is_some_and(|f| !f.is_empty() && Path::new(f).is_dir());
    if left_outside {
        log::warn!(
            "Meeting {meeting_id} deleted; its folder is outside the recordings folder, so its files were left in place"
        );
    }

    if !MeetingsRepository::delete_meeting(pool, meeting_id)
        .await
        .map_err(|e| e.to_string())?
    {
        return Ok(false);
    }
    checkpoint(pool).await;

    let removed = match folder {
        Some(folder) => on_disk(move || files::remove_meeting(&folder)).await,
        None => files::Removed::default(),
    };
    if removed.failed > 0 {
        log::warn!(
            "Meeting {meeting_id} deleted, but {} of its files couldn't be removed",
            removed.failed
        );
    }
    activity::note(
        pool,
        actor,
        "meeting.deleted",
        Some(meeting_id),
        json!({
            "reason": reason,
            "meetingDate": created.map(|c| c.0.to_rfc3339()),
            "filesRemoved": removed.files,
            "filesLeft": removed.failed,
            "folderShared": shared > 0,
            "folderOutsideRecordings": left_outside,
        }),
    )
    .await;
    Ok(true)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sweep {
    pub meetings: usize,
    pub recordings: usize,
}

fn older_than(
    created: chrono::DateTime<chrono::Utc>,
    days: Option<u32>,
    now: chrono::DateTime<chrono::Utc>,
) -> bool {
    days.is_some_and(|d| now - created > chrono::Duration::days(d as i64))
}

/// What a sweep with these settings would delete, without deleting anything.
pub async fn preview(pool: &SqlitePool, prefs: &Preferences) -> sqlx::Result<Sweep> {
    let now = chrono::Utc::now();
    let mut sweep = Sweep::default();
    for m in meetings(pool).await? {
        if older_than(m.created_at, prefs.delete_meetings_after_days, now) {
            sweep.meetings += 1;
        } else if older_than(m.created_at, prefs.delete_audio_after_days, now) {
            if let Some(folder) = m.folder {
                if on_disk(move || files::has_audio(&folder)).await {
                    sweep.recordings += 1;
                }
            }
        }
    }
    Ok(sweep)
}

/// Deletes what the settings say has been kept long enough.
pub async fn sweep(pool: &SqlitePool, prefs: &Preferences) -> Result<Sweep, String> {
    if prefs.delete_meetings_after_days.is_none() && prefs.delete_audio_after_days.is_none() {
        return Ok(Sweep::default());
    }
    // Never while a recording or re-transcription is using the files.
    if crate::audio::recording_commands::is_recording().await
        || crate::audio::retranscription::is_retranscription_in_progress()
    {
        return Ok(Sweep::default());
    }
    let now = chrono::Utc::now();
    let mut sweep = Sweep::default();
    for m in meetings(pool).await.map_err(|e| e.to_string())? {
        if older_than(m.created_at, prefs.delete_meetings_after_days, now) {
            if delete_meeting(pool, &m.id, Actor::App, "kept long enough").await? {
                sweep.meetings += 1;
            }
        } else if older_than(m.created_at, prefs.delete_audio_after_days, now) {
            let Some(folder) = m.folder else { continue };
            let removed = on_disk(move || files::remove_audio(&folder)).await;
            if removed.files > 0 {
                sweep.recordings += 1;
                activity::note(
                    pool,
                    Actor::App,
                    "recording.deleted",
                    Some(&m.id),
                    json!({
                        "reason": "kept long enough",
                        "filesRemoved": removed.files,
                        "filesLeft": removed.failed,
                    }),
                )
                .await;
            }
        }
    }
    if sweep != Sweep::default() {
        log::info!(
            "Deleted {} old meetings and {} old recordings",
            sweep.meetings,
            sweep.recordings
        );
    }
    Ok(sweep)
}

/// Looks for old meetings shortly after start and then every few hours.
pub fn start_sweeps<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            // On a first launch the database opens only after setup; check again shortly.
            let Some(pool) = pool(&app) else { continue };
            let prefs = load(&app);
            if let Err(e) = sweep(&pool, &prefs).await {
                log::warn!("Deleting old meetings failed: {e}");
            }
            tokio::time::sleep(SWEEP_EVERY).await;
        }
    });
}

/// Logs the outcome of an encryption change made while opening the database.
pub async fn note_encryption_change(pool: &SqlitePool) {
    if let Some(on) = encryption::status().changed {
        let action = if on {
            "encryption.on"
        } else {
            "encryption.off"
        };
        activity::note(pool, Actor::You, action, None, json!({})).await;
    }
}

// --- commands ----------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyState {
    pub preferences: Preferences,
    pub encryption: encryption::Status,
}

#[tauri::command]
pub async fn privacy_get_settings<R: Runtime>(app: AppHandle<R>) -> Result<PrivacyState, String> {
    Ok(PrivacyState {
        preferences: load(&app),
        encryption: encryption::status(),
    })
}

#[tauri::command]
pub async fn privacy_preview_retention<R: Runtime>(
    app: AppHandle<R>,
    delete_meetings_after_days: Option<u32>,
    delete_audio_after_days: Option<u32>,
) -> Result<Sweep, String> {
    let prefs = Preferences {
        delete_meetings_after_days,
        delete_audio_after_days,
        ..load(&app)
    }
    .checked()?;
    let pool = pool(&app).ok_or("Your meetings aren't open yet.")?;
    preview(&pool, &prefs).await.map_err(|e| e.to_string())
}

/// Saves how long meetings and recordings are kept, then deletes what is already older.
#[tauri::command]
pub async fn privacy_set_retention<R: Runtime>(
    app: AppHandle<R>,
    delete_meetings_after_days: Option<u32>,
    delete_audio_after_days: Option<u32>,
) -> Result<Sweep, String> {
    let pool = pool(&app).ok_or("Your meetings aren't open yet.")?;
    let guard = STORE_LOCK.lock().await;
    let before = load(&app);
    let prefs = Preferences {
        delete_meetings_after_days,
        delete_audio_after_days,
        ..before.clone()
    }
    .checked()?;
    save(&app, &prefs)?;
    drop(guard);
    if prefs != before {
        activity::note(
            &pool,
            Actor::You,
            "retention.changed",
            None,
            json!({ "meetingsDays": delete_meetings_after_days, "recordingsDays": delete_audio_after_days }),
        )
        .await;
    }
    sweep(&pool, &prefs).await
}

/// Turns encryption on or off. The database is rewritten the next time Swaraloka opens.
#[tauri::command]
pub async fn privacy_set_encryption<R: Runtime>(app: AppHandle<R>, on: bool) -> Result<(), String> {
    if on && !encryption::AVAILABLE {
        return Err("Encryption isn't available in this build.".into());
    }
    let _guard = STORE_LOCK.lock().await;
    let prefs = Preferences {
        encrypt_meetings: Some(on),
        ..load(&app)
    };
    save(&app, &prefs)
}

#[tauri::command]
pub async fn privacy_restart<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if crate::audio::recording_commands::is_recording().await {
        return Err("Stop recording first.".into());
    }
    if let Some(state) = app.try_state::<AppState>() {
        let _ = state.db_manager.cleanup().await;
    }
    app.restart()
}

#[tauri::command]
pub async fn privacy_list_activity<R: Runtime>(
    app: AppHandle<R>,
    limit: Option<i64>,
    before: Option<i64>,
) -> Result<Vec<activity::Entry>, String> {
    let pool = pool(&app).ok_or("Your meetings aren't open yet.")?;
    activity::list(&pool, limit.unwrap_or(100), before)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn privacy_check_activity<R: Runtime>(
    app: AppHandle<R>,
) -> Result<activity::Check, String> {
    let pool = pool(&app).ok_or("Your meetings aren't open yet.")?;
    let entries = activity::all(&pool).await.map_err(|e| e.to_string())?;
    Ok(activity::check(&entries))
}

/// Saves the whole activity log as JSON where the person chooses. Returns the file name, or
/// None when the save was cancelled.
#[tauri::command]
pub async fn privacy_export_activity<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let pool = pool(&app).ok_or("Your meetings aren't open yet.")?;
    let entries = activity::all(&pool).await.map_err(|e| e.to_string())?;
    let check = activity::check(&entries);
    let body = serde_json::to_vec_pretty(&json!({
        "app": "Swaraloka",
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "check": check,
        "entries": entries.iter().map(|e| json!({
            "id": e.id, "ts": e.ts, "actor": e.actor, "action": e.action, "objectId": e.object_id,
            "details": e.details_raw, "prevHash": e.prev_hash, "hash": e.hash,
        })).collect::<Vec<_>>(),
    }))
    .map_err(|e| e.to_string())?;

    let dialog_app = app.clone();
    let picked = on_disk(move || {
        dialog_app
            .dialog()
            .file()
            .set_file_name(format!(
                "swaraloka-activity-{}.json",
                chrono::Local::now().format("%Y-%m-%d")
            ))
            .add_filter("JSON", &["json"])
            .blocking_save_file()
    })
    .await;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let target = path.clone();
    on_disk(move || std::fs::write(&target, body))
        .await
        .map_err(|e| format!("The file couldn't be saved: {e}"))?;
    activity::note(
        &pool,
        Actor::You,
        "activity.exported",
        None,
        json!({ "entries": entries.len() }),
    )
    .await;
    Ok(path.file_name().map(|n| n.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_limits_are_checked() {
        let ok = Preferences {
            delete_meetings_after_days: Some(30),
            delete_audio_after_days: Some(7),
            ..Default::default()
        };
        assert!(ok.clone().checked().is_ok());
        assert!(Preferences {
            delete_audio_after_days: Some(0),
            ..ok.clone()
        }
        .checked()
        .is_err());
        assert!(Preferences {
            delete_meetings_after_days: Some(MAX_DAYS + 1),
            ..ok
        }
        .checked()
        .is_err());
    }

    #[test]
    fn age_is_compared_in_whole_days() {
        let now = chrono::Utc::now();
        assert!(!older_than(now - chrono::Duration::days(29), Some(30), now));
        assert!(older_than(now - chrono::Duration::days(31), Some(30), now));
        assert!(!older_than(now - chrono::Duration::days(3000), None, now));
    }

    #[test]
    fn unsafe_folders_are_refused() {
        assert_eq!(meeting_folder(None), None);
        assert_eq!(meeting_folder(Some("".into())), None);
        assert_eq!(meeting_folder(Some("relative/folder".into())), None);
        assert_eq!(meeting_folder(Some("/".into())), None);
        assert_eq!(meeting_folder(Some("/Users".into())), None);
        if let Some(home) = dirs::home_dir() {
            assert_eq!(meeting_folder(Some(home.to_string_lossy().into())), None);
            // Not on disk, so nothing to remove.
            let m = home.join("Music/Swaraloka Recordings/Standup_1999-12-10");
            assert_eq!(meeting_folder(Some(m.to_string_lossy().into())), None);
        }
    }

    #[test]
    fn missing_or_bad_settings_never_decide_encryption() {
        assert_eq!(Preferences::from_value(&json!({})), Preferences::default());
        assert_eq!(
            Preferences::from_value(&json!("garbage")).encrypt_meetings,
            None
        );
        // One bad value leaves the others alone.
        let prefs = Preferences::from_value(&json!({
            "deleteMeetingsAfterDays": 0,
            "deleteAudioAfterDays": 30,
            "encryptMeetings": true,
        }));
        assert_eq!(prefs.delete_meetings_after_days, None);
        assert_eq!(prefs.delete_audio_after_days, Some(30));
        assert_eq!(prefs.encrypt_meetings, Some(true));
        // An unknown choice isn't written back as "off".
        let saved = serde_json::to_value(Preferences {
            encrypt_meetings: None,
            ..prefs
        })
        .unwrap();
        assert!(saved.get("encryptMeetings").is_none());
    }
}

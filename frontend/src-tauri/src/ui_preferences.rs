//! The web view's own on/off switches, kept in `preferences.json`. The web view reads and
//! writes them only through these commands and only for the keys below, so it can't reach
//! the app's other settings files.

use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

const STORE: &str = "preferences.json";

/// Keys the web view may read and write.
const KEYS: &[&str] = &["show_recording_notification", "find_speakers_after_recording"];

fn allowed(key: &str) -> Result<(), String> {
    if KEYS.contains(&key) {
        Ok(())
    } else {
        Err(format!("Unknown preference: {key}"))
    }
}

/// The saved value, or None when it was never set.
#[tauri::command]
pub fn ui_preference_get<R: Runtime>(app: AppHandle<R>, key: String) -> Result<Option<bool>, String> {
    allowed(&key)?;
    let store = app.store(STORE).map_err(|e| format!("Couldn't open the preferences: {e}"))?;
    Ok(store.get(&key).and_then(|value| value.as_bool()))
}

#[tauri::command]
pub fn ui_preference_set<R: Runtime>(app: AppHandle<R>, key: String, value: bool) -> Result<(), String> {
    allowed(&key)?;
    let store = app.store(STORE).map_err(|e| format!("Couldn't open the preferences: {e}"))?;
    store.set(key, value);
    store.save().map_err(|e| format!("Couldn't save the preference: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_keys_are_reachable() {
        assert!(allowed("show_recording_notification").is_ok());
        assert!(allowed("find_speakers_after_recording").is_ok());
        assert!(allowed("preferences").is_err());
        assert!(allowed("").is_err());
    }
}

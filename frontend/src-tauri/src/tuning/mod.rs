//! Transcription tuning: a custom vocabulary, and an optional second, more accurate pass over
//! each recording once the meeting is saved.

pub mod vocabulary;

use log::{info, warn};
use serde::{Deserialize, Serialize};

use std::sync::{Mutex, RwLock};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_store::StoreExt;

use vocabulary::Prepared;
pub use vocabulary::Word;

const STORE_FILE: &str = "transcription-tuning.json";
const STORE_KEY: &str = "settings";

/// The model the second pass uses. `provider` is "whisper" or "parakeet".
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SecondPass {
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub words: Vec<Word>,
    pub second_pass: Option<SecondPass>,
}

static SETTINGS: RwLock<Settings> = RwLock::new(Settings {
    words: Vec::new(),
    second_pass: None,
});
static PREPARED: RwLock<Option<Prepared>> = RwLock::new(None);
/// The meeting the second pass is working on, if one is running.
static SECOND_PASS_FOR: Mutex<Option<String>> = Mutex::new(None);

fn settings() -> Settings {
    SETTINGS.read().unwrap_or_else(|e| e.into_inner()).clone()
}

fn remember(settings: Settings) {
    *PREPARED.write().unwrap_or_else(|e| e.into_inner()) = Some(Prepared::new(&settings.words));
    *SETTINGS.write().unwrap_or_else(|e| e.into_inner()) = settings;
}

fn with_prepared<T>(f: impl FnOnce(&Prepared) -> T, otherwise: T) -> T {
    match PREPARED.read().unwrap_or_else(|e| e.into_inner()).as_ref() {
        Some(prepared) => f(prepared),
        None => otherwise,
    }
}

/// The Whisper prompt built from the vocabulary, if there is one.
pub fn whisper_prompt() -> Option<String> {
    with_prepared(|p| p.prompt().map(str::to_string), None)
}

/// Applies the vocabulary's spellings to a piece of transcript.
pub fn apply(text: &str) -> String {
    with_prepared(|p| p.apply(text), text.to_string())
}

/// True when Whisper returned its prompt instead of speech.
pub fn is_prompt_echo(text: &str) -> bool {
    with_prepared(|p| p.is_prompt_echo(text), false)
}

fn check_second_pass(choice: &SecondPass) -> Result<(), String> {
    let model_ok = !choice.model.is_empty()
        && choice.model.len() <= 100
        && choice
            .model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        && !choice.model.contains("..");
    if !matches!(choice.provider.as_str(), "whisper" | "parakeet") || !model_ok {
        return Err("That model can't be used for a second pass.".into());
    }
    Ok(())
}

/// Reads one field at a time, so a damaged entry doesn't lose the rest.
fn from_value(value: serde_json::Value) -> Settings {
    let words = value
        .get("words")
        .and_then(|w| serde_json::from_value::<Vec<Word>>(w.clone()).ok())
        .map(vocabulary::clean)
        .unwrap_or_default();
    let second_pass = value
        .get("secondPass")
        .and_then(|s| serde_json::from_value::<SecondPass>(s.clone()).ok())
        .filter(|s| check_second_pass(s).is_ok());
    Settings { words, second_pass }
}

/// Loads the saved settings. Called once at startup.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let loaded = match app.store(STORE_FILE) {
        Ok(store) => store.get(STORE_KEY).map(from_value).unwrap_or_default(),
        Err(e) => {
            warn!("Couldn't open the transcription tuning settings: {e}");
            Settings::default()
        }
    };
    info!(
        "Transcription tuning: {} vocabulary terms, second pass {}",
        loaded.words.len(),
        if loaded.second_pass.is_some() {
            "on"
        } else {
            "off"
        }
    );
    remember(loaded);
}

fn save<R: Runtime>(app: &AppHandle<R>, settings: Settings) -> Result<Settings, String> {
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    let value = serde_json::to_value(&settings).map_err(|e| e.to_string())?;
    store.set(STORE_KEY, value);
    store
        .save()
        .map_err(|e| format!("Couldn't save the settings: {e}"))?;
    remember(settings.clone());
    Ok(settings)
}

static SAVE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn tuning_get_settings() -> Settings {
    settings()
}

#[tauri::command]
pub async fn tuning_set_words<R: Runtime>(
    app: AppHandle<R>,
    words: Vec<Word>,
) -> Result<Settings, String> {
    let _lock = SAVE_LOCK.lock().await;
    let mut next = settings();
    next.words = vocabulary::clean(words);
    save(&app, next)
}

#[tauri::command]
pub async fn tuning_set_second_pass<R: Runtime>(
    app: AppHandle<R>,
    second_pass: Option<SecondPass>,
) -> Result<Settings, String> {
    if let Some(choice) = &second_pass {
        check_second_pass(choice)?;
    }
    let _lock = SAVE_LOCK.lock().await;
    let mut next = settings();
    next.second_pass = second_pass;
    save(&app, next)
}

/// The meeting the second pass is working on, if any.
#[tauri::command]
pub async fn tuning_second_pass_status() -> Option<String> {
    SECOND_PASS_FOR
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// Clears the running second pass and tells the page, however the job ends (a panic included),
/// so a meeting page never waits for a pass that is gone.
struct SecondPassRun<R: Runtime> {
    app: AppHandle<R>,
    meeting_id: String,
}

impl<R: Runtime> Drop for SecondPassRun<R> {
    fn drop(&mut self) {
        *SECOND_PASS_FOR.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let _ = self.app.emit(
            "second-pass-finished",
            serde_json::json!({ "meeting_id": self.meeting_id }),
        );
    }
}

/// Starts the second pass for a just-saved meeting. Returns false when it doesn't apply: no
/// second pass chosen, no recording in the folder, or a recording or another transcript job
/// already running. Progress and the result arrive as the usual re-transcription events.
#[tauri::command]
pub async fn tuning_start_second_pass<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
) -> Result<bool, String> {
    let Some(choice) = settings().second_pass else {
        return Ok(false);
    };
    if crate::audio::recording_commands::is_recording().await
        || crate::audio::retranscription::is_retranscription_in_progress()
        || crate::audio::import::is_import_in_progress()
    {
        info!("Second pass skipped: the speech model is in use");
        return Ok(false);
    }
    // The folder comes from the meeting's saved record, checked to be in the recordings folder.
    let folder = match app.try_state::<crate::state::AppState>() {
        Some(state) => crate::meeting_paths::for_meeting(state.db_manager.pool(), &meeting_id).await.ok(),
        None => None,
    };
    let Some(folder) = folder.filter(|f| crate::audio::retranscription::find_audio_file(f).is_ok()) else {
        info!("Second pass skipped: no recording saved for this meeting");
        return Ok(false);
    };
    let folder_path = folder.to_string_lossy().into_owned();

    *SECOND_PASS_FOR.lock().unwrap_or_else(|e| e.into_inner()) = Some(meeting_id.clone());
    let language = (choice.provider == "whisper")
        .then(crate::get_language_preference_internal)
        .flatten()
        .filter(|l| l != "auto");
    info!(
        "Second pass started with {} {}",
        choice.provider, choice.model
    );
    tauri::async_runtime::spawn(async move {
        let _run = SecondPassRun {
            app: app.clone(),
            meeting_id: meeting_id.clone(),
        };
        // A built-in summary of an earlier meeting may still be running; its model and the
        // second-pass model shouldn't be loaded together.
        let mut waited = 0;
        while crate::summary::summary_engine::client::summary_in_progress() && waited < 1800 {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            waited += 1;
        }
        crate::summary::summary_engine::client::release_idle_summary_model().await;
        let result = crate::audio::retranscription::start_retranscription(
            app,
            meeting_id,
            folder_path,
            language,
            Some(choice.model),
            Some(choice.provider),
        )
        .await;
        match result {
            Ok(_) => info!("Second pass finished"),
            Err(e) => warn!("Second pass stopped: {e}"),
        }
    });
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_pass_accepts_only_known_providers_and_plain_model_names() {
        let ok = |provider: &str, model: &str| {
            check_second_pass(&SecondPass {
                provider: provider.into(),
                model: model.into(),
            })
            .is_ok()
        };
        assert!(ok("whisper", "large-v3-turbo"));
        assert!(ok("parakeet", "parakeet-tdt-0.6b-v3-int8"));
        assert!(!ok("openai", "whisper-1"));
        assert!(!ok("whisper", ""));
        assert!(!ok("whisper", "../../etc/passwd"));
        assert!(!ok("whisper", "a/b"));
    }

    #[test]
    fn damaged_settings_keep_what_still_reads() {
        let s = from_value(serde_json::json!({
            "words": [{"term": " Swaraloka ", "heardAs": ["swara loka"]}],
            "secondPass": {"provider": "nope", "model": "x"}
        }));
        assert_eq!(
            s.words,
            vec![Word {
                term: "Swaraloka".into(),
                heard_as: vec!["swara loka".into()]
            }]
        );
        assert!(s.second_pass.is_none());

        let s = from_value(
            serde_json::json!({"words": "broken", "secondPass": {"provider": "whisper", "model": "small"}}),
        );
        assert!(s.words.is_empty());
        assert_eq!(s.second_pass.unwrap().model, "small");
        assert!(from_value(serde_json::json!(null)).words.is_empty());
    }
}

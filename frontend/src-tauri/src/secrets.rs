//! API keys for summary and transcription providers. They live in the system's credential
//! store (macOS Keychain, Windows Credential Manager, the Secret Service on Linux), never in
//! the database, and they are never sent to the web view: it only learns whether a key is set.

use sqlx::{Row, SqlitePool};

const SERVICE: &str = "Swaraloka API keys";

/// What a key is for. Summary and transcription keys for the same company are kept apart, as
/// they were in the database.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Use {
    Summary,
    Transcript,
}

impl Use {
    fn prefix(self) -> &'static str {
        match self {
            Use::Summary => "summary",
            Use::Transcript => "transcript",
        }
    }
}

/// The custom OpenAI-compatible endpoint's key.
pub const CUSTOM_OPENAI: &str = "custom-openai";

fn account(usage: Use, provider: &str) -> String {
    format!("{}.{}", usage.prefix(), provider)
}

fn entry(usage: Use, provider: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &account(usage, provider))
        .map_err(|e| format!("Couldn't open the system keychain: {}", e))
}

pub fn get(usage: Use, provider: &str) -> Result<Option<String>, String> {
    match entry(usage, provider)?.get_password() {
        Ok(key) if !key.is_empty() => Ok(Some(key)),
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Couldn't read the system keychain: {}", e)),
    }
}

pub fn set(usage: Use, provider: &str, key: &str) -> Result<(), String> {
    entry(usage, provider)?
        .set_password(key)
        .map_err(|e| format!("Couldn't save the key to the system keychain: {}", e))
}

pub fn delete(usage: Use, provider: &str) -> Result<(), String> {
    match entry(usage, provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Couldn't remove the key from the system keychain: {}", e)),
    }
}

/// Summary providers and the settings column each one's key used to be kept in.
pub const SUMMARY_COLUMNS: &[(&str, &str)] = &[
    ("openai", "openaiApiKey"),
    ("claude", "anthropicApiKey"),
    ("ollama", "ollamaApiKey"),
    ("groq", "groqApiKey"),
    ("openrouter", "openRouterApiKey"),
];

/// Transcription providers and the transcript_settings column each one's key used to be kept in.
pub const TRANSCRIPT_COLUMNS: &[(&str, &str)] = &[
    ("localWhisper", "whisperApiKey"),
    ("deepgram", "deepgramApiKey"),
    ("elevenLabs", "elevenLabsApiKey"),
    ("groq", "groqApiKey"),
    ("openai", "openaiApiKey"),
];

pub fn summary_column(provider: &str) -> Option<&'static str> {
    SUMMARY_COLUMNS.iter().find(|(p, _)| *p == provider).map(|(_, c)| *c)
}

pub fn transcript_column(provider: &str) -> Option<&'static str> {
    TRANSCRIPT_COLUMNS.iter().find(|(p, _)| *p == provider).map(|(_, c)| *c)
}

/// Whether the keychain already holds a key for this slot: a key saved there later wins
/// over a copy an earlier version left in the database. None when the keychain can't be read.
fn keychain_has(usage: Use, provider: &str) -> Option<bool> {
    get(usage, provider).ok().map(|key| key.is_some())
}

/// Moves keys left in the database by earlier versions into the keychain, then clears them
/// from the database. A key stays where it is if the keychain can't take it, so nothing is
/// lost; the next start tries again. Cleared values are overwritten on disk.
pub async fn move_keys_out_of_database(pool: &SqlitePool) {
    let mut conn = match pool.acquire().await {
        Ok(conn) => conn,
        Err(e) => {
            log::warn!("API keys not moved to the keychain: {e}");
            return;
        }
    };
    // Old key bytes shouldn't linger in free pages once cleared.
    if let Err(e) = sqlx::query("PRAGMA secure_delete = ON").execute(&mut *conn).await {
        log::warn!("secure_delete not set before moving API keys: {e}");
    }
    let mut moved = 0;
    for (table, usage, columns) in [
        ("settings", Use::Summary, SUMMARY_COLUMNS),
        ("transcript_settings", Use::Transcript, TRANSCRIPT_COLUMNS),
    ] {
        for (provider, column) in columns {
            let query = format!("SELECT \"{column}\" FROM {table} WHERE id = '1'");
            let key: Option<String> = match sqlx::query_scalar::<_, Option<String>>(&query)
                .fetch_optional(&mut *conn)
                .await
            {
                Ok(row) => row.flatten(),
                Err(e) => {
                    log::warn!("Couldn't read {table}.{column} to move it: {e}");
                    continue;
                }
            };
            let Some(key) = key.filter(|k| !k.trim().is_empty()) else {
                continue;
            };
            match keychain_has(usage, provider) {
                Some(true) => {}
                Some(false) => {
                    if let Err(e) = set(usage, provider, &key) {
                        log::warn!("API key for {provider} stays in the database for now: {e}");
                        continue;
                    }
                }
                None => {
                    log::warn!("API key for {provider} stays in the database for now: the keychain can't be read");
                    continue;
                }
            }
            let clear = format!("UPDATE {table} SET \"{column}\" = NULL WHERE id = '1'");
            match sqlx::query(&clear).execute(&mut *conn).await {
                Ok(_) => moved += 1,
                Err(e) => log::warn!("Couldn't clear {table}.{column}: {e}"),
            }
        }
    }

    // The custom endpoint's key was inside its JSON settings. It moves only with the origin
    // it belongs to, since a key without one is never used.
    let custom: Option<String> = sqlx::query("SELECT customOpenAIConfig FROM settings WHERE id = '1'")
        .fetch_optional(&mut *conn)
        .await
        .ok()
        .flatten()
        .and_then(|row| row.try_get::<Option<String>, _>("customOpenAIConfig").ok().flatten());
    if let Some(mut value) = custom.and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok()) {
        let key = value
            .get("apiKey")
            .and_then(|k| k.as_str())
            .filter(|k| !k.trim().is_empty())
            .map(str::to_string);
        let key_origin = value.get("endpoint").and_then(|e| e.as_str()).and_then(origin);
        if let (Some(key), Some(key_origin)) = (key, key_origin) {
            let stored = match keychain_has(Use::Summary, CUSTOM_OPENAI) {
                Some(true) => Ok(()),
                Some(false) => set(Use::Summary, CUSTOM_OPENAI, &key),
                None => Err("the keychain can't be read".to_string()),
            };
            match stored {
                Ok(()) => {
                    value["apiKey"] = serde_json::Value::Null;
                    value["keyOrigin"] = serde_json::Value::String(key_origin);
                    let cleared = sqlx::query("UPDATE settings SET customOpenAIConfig = ? WHERE id = '1'")
                        .bind(value.to_string())
                        .execute(&mut *conn)
                        .await;
                    match cleared {
                        Ok(_) => moved += 1,
                        Err(e) => log::warn!("Couldn't clear the custom endpoint key: {e}"),
                    }
                }
                Err(e) => log::warn!("Custom endpoint key stays in the database for now: {e}"),
            }
        }
    }
    if moved > 0 {
        // Fold the cleared pages out of the write-ahead log too.
        if let Err(e) = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&mut *conn).await {
            log::warn!("Checkpoint after moving API keys failed: {e}");
        }
        log::info!("Moved {moved} API key(s) from the database to the system keychain");
    }
}

/// The key typed into a settings field if there is one, or else the key saved for `provider`.
/// Lets the web view list a provider's models without ever holding the saved key.
pub async fn typed_or_saved(
    app: &tauri::AppHandle,
    provider: &str,
    typed: Option<String>,
) -> Option<String> {
    use tauri::Manager;
    if let Some(key) = typed.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        return Some(key);
    }
    let state = app.try_state::<crate::state::AppState>()?;
    crate::database::repositories::setting::SettingsRepository::get_api_key(state.db_manager.pool(), provider)
        .await
        .ok()
        .flatten()
}

/// Origin (scheme, host and port) of a URL, for checking a saved key goes back to the server
/// it was saved for.
pub fn origin(url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url.trim()).ok()?;
    Some(url.origin().ascii_serialization()).filter(|o| o != "null")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_compare_scheme_host_and_port() {
        assert_eq!(origin("https://api.example.com/v1"), Some("https://api.example.com".into()));
        assert_eq!(origin("https://api.example.com:443/x"), Some("https://api.example.com".into()));
        assert_ne!(origin("http://api.example.com/v1"), origin("https://api.example.com/v1"));
        assert_ne!(origin("https://api.example.com.evil.test/v1"), origin("https://api.example.com/v1"));
        assert_eq!(origin("not a url"), None);
    }

    #[test]
    fn every_provider_has_one_column() {
        assert_eq!(summary_column("claude"), Some("anthropicApiKey"));
        assert_eq!(summary_column("builtin-ai"), None);
        assert_eq!(transcript_column("deepgram"), Some("deepgramApiKey"));
        assert_eq!(transcript_column("parakeet"), None);
    }
}

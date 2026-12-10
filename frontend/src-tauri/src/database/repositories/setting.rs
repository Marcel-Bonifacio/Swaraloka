use crate::database::models::{Setting, TranscriptSetting};
use crate::summary::CustomOpenAIConfig;
use crate::secrets;
use sqlx::SqlitePool;

/// What saving the custom server does with its key.
pub enum CustomKey {
    /// Save this newly typed key for the server's origin.
    New(String),
    /// Keep the saved key if the server's origin is unchanged; drop it otherwise. The key is
    /// not read back, so a keychain that can't be read never wipes it.
    Keep,
    /// Remove the saved key.
    Remove,
}

/// Field in the custom server's JSON naming the origin its saved key belongs to.
const KEY_ORIGIN: &str = "keyOrigin";

fn protocol(message: impl Into<String>) -> sqlx::Error {
    sqlx::Error::Protocol(message.into())
}

/// The key from the keychain. A keychain that can't be read counts as no key (with a
/// warning), so local providers and settings still load on a system without one.
fn keychain_key(usage: secrets::Use, provider: &str) -> Option<String> {
    match secrets::get(usage, provider) {
        Ok(key) => key,
        Err(e) => {
            log::warn!("API key for {provider} not read: {e}");
            None
        }
    }
}

/// A key still in its old database column.
async fn legacy_key(
    pool: &SqlitePool,
    table: &str,
    column: &str,
) -> std::result::Result<Option<String>, sqlx::Error> {
    let query = format!("SELECT \"{}\" FROM {} WHERE id = '1' LIMIT 1", column, table);
    let key: Option<Option<String>> = sqlx::query_scalar(&query).fetch_optional(pool).await?;
    Ok(key.flatten().filter(|k| !k.trim().is_empty()))
}

#[derive(serde::Deserialize, Debug)]
pub struct SaveModelConfigRequest {
    pub provider: String,
    pub model: String,
    #[serde(rename = "whisperModel")]
    pub whisper_model: String,
    #[serde(rename = "apiKey")]
    pub api_key: Option<String>,
    #[serde(rename = "ollamaEndpoint")]
    pub ollama_endpoint: Option<String>,
}

#[derive(serde::Deserialize, Debug)]
pub struct SaveTranscriptConfigRequest {
    pub provider: String,
    pub model: String,
    #[serde(rename = "apiKey")]
    pub api_key: Option<String>,
}

pub struct SettingsRepository;

// Transcript providers: localWhisper, deepgram, elevenLabs, groq, openai
// Summary providers: openai, claude, ollama, groq, added openrouter
// NOTE: Handle data exclusion in the higher layer as this is database abstraction layer(using SELECT *)

impl SettingsRepository {
    pub async fn get_model_config(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<Setting>, sqlx::Error> {
        let setting = sqlx::query_as::<_, Setting>("SELECT * FROM settings LIMIT 1")
            .fetch_optional(pool)
            .await?;
        Ok(setting)
    }

    pub async fn save_model_config(
        pool: &SqlitePool,
        provider: &str,
        model: &str,
        whisper_model: &str,
        ollama_endpoint: Option<&str>,
    ) -> std::result::Result<(), sqlx::Error> {
        // Using id '1' for backward compatibility
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, ollamaEndpoint)
            VALUES ('1', $1, $2, $3, $4)
            ON CONFLICT(id) DO UPDATE SET
                provider = excluded.provider,
                model = excluded.model,
                whisperModel = excluded.whisperModel,
                ollamaEndpoint = excluded.ollamaEndpoint
            "#,
        )
        .bind(provider)
        .bind(model)
        .bind(whisper_model)
        .bind(ollama_endpoint)
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Saves a summary provider's key in the system keychain (never in the database).
    pub async fn save_api_key(
        _pool: &SqlitePool,
        provider: &str,
        api_key: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        if provider == "builtin-ai" {
            return Ok(()); // No API key needed
        }
        if provider != secrets::CUSTOM_OPENAI && secrets::summary_column(provider).is_none() {
            return Err(protocol(format!("Invalid provider: {}", provider)));
        }
        secrets::set(secrets::Use::Summary, provider, api_key).map_err(protocol)
    }

    /// A summary provider's key, for use inside the app only: never return it to the web view.
    pub async fn get_api_key(
        pool: &SqlitePool,
        provider: &str,
    ) -> std::result::Result<Option<String>, sqlx::Error> {
        if provider == "builtin-ai" {
            return Ok(None); // No API key needed
        }
        let column = if provider == secrets::CUSTOM_OPENAI {
            None
        } else {
            Some(
                secrets::summary_column(provider)
                    .ok_or_else(|| protocol(format!("Invalid provider: {}", provider)))?,
            )
        };
        match column {
            Some(column) => match keychain_key(secrets::Use::Summary, provider) {
                Some(key) => Ok(Some(key)),
                // A key an earlier version left in the database that couldn't be moved yet.
                None => legacy_key(pool, "settings", column).await,
            },
            None => Ok(Self::get_custom_openai_config(pool).await?.and_then(|c| c.api_key)),
        }
    }

    pub async fn get_transcript_config(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<TranscriptSetting>, sqlx::Error> {
        let setting =
            sqlx::query_as::<_, TranscriptSetting>("SELECT * FROM transcript_settings LIMIT 1")
                .fetch_optional(pool)
                .await?;
        Ok(setting)

    }

    pub async fn save_transcript_config(
        pool: &SqlitePool,
        provider: &str,
        model: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        sqlx::query(
            r#"
            INSERT INTO transcript_settings (id, provider, model)
            VALUES ('1', $1, $2)
            ON CONFLICT(id) DO UPDATE SET
                provider = excluded.provider,
                model = excluded.model
            "#,
        )
        .bind(provider)
        .bind(model)
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Saves a transcription provider's key in the system keychain (never in the database).
    pub async fn save_transcript_api_key(
        _pool: &SqlitePool,
        provider: &str,
        api_key: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        if provider == "parakeet" {
            return Ok(()); // Parakeet doesn't need an API key
        }
        if secrets::transcript_column(provider).is_none() {
            return Err(protocol(format!("Invalid provider: {}", provider)));
        }
        secrets::set(secrets::Use::Transcript, provider, api_key).map_err(protocol)
    }

    /// A transcription provider's key, for use inside the app only: never return it to the web view.
    pub async fn get_transcript_api_key(
        pool: &SqlitePool,
        provider: &str,
    ) -> std::result::Result<Option<String>, sqlx::Error> {
        if provider == "parakeet" {
            return Ok(None); // Parakeet doesn't need an API key
        }
        let column = secrets::transcript_column(provider)
            .ok_or_else(|| protocol(format!("Invalid provider: {}", provider)))?;
        match keychain_key(secrets::Use::Transcript, provider) {
            Some(key) => Ok(Some(key)),
            None => legacy_key(pool, "transcript_settings", column).await,
        }
    }

    pub async fn delete_api_key(
        pool: &SqlitePool,
        provider: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        if provider == "builtin-ai" {
            return Ok(()); // No API key needed
        }
        // Custom OpenAI: the key and the whole endpoint configuration go.
        if provider == secrets::CUSTOM_OPENAI {
            secrets::delete(secrets::Use::Summary, provider).map_err(protocol)?;
            sqlx::query("UPDATE settings SET customOpenAIConfig = NULL WHERE id = '1'")
                .execute(pool)
                .await?;
            return Ok(());
        }
        let column = secrets::summary_column(provider)
            .ok_or_else(|| protocol(format!("Invalid provider: {}", provider)))?;
        secrets::delete(secrets::Use::Summary, provider).map_err(protocol)?;
        let query = format!("UPDATE settings SET \"{}\" = NULL WHERE id = '1'", column);
        sqlx::query(&query).execute(pool).await?;
        Ok(())
    }

    // ===== CUSTOM OPENAI CONFIG METHODS =====

    /// Gets the custom OpenAI configuration from JSON
    ///
    /// # Returns
    /// * `Ok(Some(CustomOpenAIConfig))` - Config exists and is valid JSON
    /// * `Ok(None)` - No config stored
    /// * `Err(sqlx::Error)` - Database error
    pub async fn get_custom_openai_config(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<CustomOpenAIConfig>, sqlx::Error> {
        let Some((mut config, key_origin)) = Self::get_custom_openai_config_raw(pool).await? else {
            return Ok(None);
        };
        // The saved key is used only with the server origin it was saved for, even if the
        // keychain still holds a key from an earlier address.
        let origin_matches = key_origin.is_some() && key_origin == secrets::origin(&config.endpoint);
        let keychain = if origin_matches {
            keychain_key(secrets::Use::Summary, secrets::CUSTOM_OPENAI)
        } else {
            None
        };
        // A key an earlier version left in the JSON that couldn't be moved yet stays as read.
        config.api_key = keychain.or(config.api_key.filter(|k| !k.trim().is_empty()));
        Ok(Some(config))
    }

    /// The stored JSON as it is, without the key from the keychain, and the origin the saved
    /// key belongs to.
    async fn get_custom_openai_config_raw(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<(CustomOpenAIConfig, Option<String>)>, sqlx::Error> {
        use sqlx::Row;

        let row = sqlx::query(
            r#"
            SELECT customOpenAIConfig
            FROM settings
            WHERE id = '1'
            LIMIT 1
            "#
        )
        .fetch_optional(pool)
        .await?;

        match row {
            Some(record) => {
                let config_json: Option<String> = record.get("customOpenAIConfig");

                if let Some(json) = config_json {
                    // Parse JSON into CustomOpenAIConfig
                    let config: CustomOpenAIConfig = serde_json::from_str(&json)
                        .map_err(|e| sqlx::Error::Protocol(
                            format!("Invalid JSON in customOpenAIConfig: {}", e).into()
                        ))?;
                    let key_origin = serde_json::from_str::<serde_json::Value>(&json)
                        .ok()
                        .and_then(|v| v.get(KEY_ORIGIN)?.as_str().map(str::to_string));

                    Ok(Some((config, key_origin)))
                } else {
                    Ok(None)
                }
            }
            None => Ok(None),
        }
    }

    /// Saves the custom OpenAI configuration as JSON
    ///
    /// # Arguments
    /// * `pool` - Database connection pool
    /// * `config` - CustomOpenAIConfig to save (includes endpoint, apiKey, model, maxTokens, temperature, topP)
    ///
    /// # Returns
    /// * `Ok(())` - Config saved successfully
    /// * `Err(sqlx::Error)` - Database or JSON serialization error
    pub async fn save_custom_openai_config(
        pool: &SqlitePool,
        config: &CustomOpenAIConfig,
        key: CustomKey,
    ) -> std::result::Result<(), sqlx::Error> {
        let origin = secrets::origin(&config.endpoint);
        // The saved config, only when the server's origin is unchanged.
        let same_origin = Self::get_custom_openai_config_raw(pool)
            .await?
            .filter(|(saved, _)| origin.is_some() && secrets::origin(&saved.endpoint) == origin);
        // A key an earlier version left in the JSON (not yet moved) stays with its server.
        let mut legacy_key = None;
        // The key goes to the keychain; the JSON keeps everything else, plus the origin the
        // key was saved for.
        let key_origin = match (key, same_origin) {
            (CustomKey::New(key), _) => {
                secrets::set(secrets::Use::Summary, secrets::CUSTOM_OPENAI, key.trim()).map_err(protocol)?;
                origin.clone()
            }
            (CustomKey::Keep, Some((saved, key_origin))) => {
                legacy_key = saved.api_key.filter(|k| !k.trim().is_empty());
                key_origin
            }
            (CustomKey::Keep, None) | (CustomKey::Remove, _) => {
                // Without a recorded origin a leftover key is never used, so a failed removal
                // only leaves it unused.
                if let Err(e) = secrets::delete(secrets::Use::Summary, secrets::CUSTOM_OPENAI) {
                    log::warn!("{e}");
                }
                None
            }
        };
        let mut json = serde_json::to_value(CustomOpenAIConfig {
            api_key: legacy_key,
            ..config.clone()
        })
        .map_err(|e| sqlx::Error::Protocol(format!("Failed to serialize config to JSON: {}", e).into()))?;
        if let Some(origin) = key_origin {
            json[KEY_ORIGIN] = serde_json::Value::String(origin);
        }
        let config_json = json.to_string();

        // Upsert into settings table
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, customOpenAIConfig)
            VALUES ('1', 'custom-openai', $1, 'large-v3', $2)
            ON CONFLICT(id) DO UPDATE SET
                customOpenAIConfig = excluded.customOpenAIConfig
            "#,
        )
        .bind(&config.model)
        .bind(config_json)
        .execute(pool)
        .await?;

        Ok(())
    }
}

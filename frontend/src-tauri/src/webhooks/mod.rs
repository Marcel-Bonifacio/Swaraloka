//! Webhooks: tell an address the user entered when a summary is ready.
//!
//! None exist until the user adds one in Settings. Each delivery is signed
//! with the webhook's secret, goes only to `https://` (or to this computer),
//! and carries the summary text only if the user turned that on.

pub mod deliver;
pub mod rules;
pub mod store;

use serde::Serialize;

use crate::state::AppState;
pub use deliver::summary_completed;
pub use store::Webhook;

#[derive(Debug, Serialize)]
pub struct NewWebhook {
    pub webhook: Webhook,
    /// Shown once so the user can copy it to the receiving side.
    pub secret: String,
}

#[tauri::command]
pub async fn api_list_webhooks(state: tauri::State<'_, AppState>) -> Result<Vec<Webhook>, String> {
    store::list(state.db_manager.pool())
        .await
        .map_err(|e| format!("Couldn't load webhooks: {}", e))
}

#[tauri::command]
pub async fn api_add_webhook(
    state: tauri::State<'_, AppState>,
    url: String,
    include_summary: bool,
) -> Result<NewWebhook, String> {
    let (webhook, secret) = store::add(state.db_manager.pool(), &url, include_summary).await?;
    Ok(NewWebhook { webhook, secret })
}

#[tauri::command]
pub async fn api_update_webhook(
    state: tauri::State<'_, AppState>,
    id: String,
    enabled: bool,
    include_summary: bool,
) -> Result<Webhook, String> {
    store::update(state.db_manager.pool(), &id, enabled, include_summary).await
}

#[tauri::command]
pub async fn api_delete_webhook(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    store::remove(state.db_manager.pool(), &id).await
}

#[tauri::command]
pub async fn api_get_webhook_secret(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<String, String> {
    store::secret(state.db_manager.pool(), &id).await
}

/// Sends a test delivery with no meeting content. Returns the HTTP status.
#[tauri::command]
pub async fn api_test_webhook(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<u16, String> {
    deliver::send_test(state.db_manager.pool(), &id).await
}

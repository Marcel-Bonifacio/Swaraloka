//! Action items across meetings: read from each meeting's summary, ticked off,
//! edited and added by hand. Everything stays in the local database.

pub mod extract;
pub mod store;

use log::error;

use crate::state::AppState;
pub use store::ActionItem;

/// Lists action items, after reading any summary that changed since last time.
/// `status` is "open", "done" or "all".
#[tauri::command]
pub async fn api_list_action_items(
    state: tauri::State<'_, AppState>,
    status: Option<String>,
    meeting_id: Option<String>,
) -> Result<Vec<ActionItem>, String> {
    let pool = state.db_manager.pool();
    if let Err(e) = store::sync_from_summaries(pool).await {
        // Listing still works with what is already stored.
        error!("Reading action items from summaries failed: {}", e);
    }
    let done = match status.as_deref() {
        Some("open") | None => Some(false),
        Some("done") => Some(true),
        Some("all") => None,
        Some(other) => return Err(format!("Unknown status: {}", other)),
    };
    store::list(pool, done, meeting_id.as_deref())
        .await
        .map_err(|e| format!("Couldn't load action items: {}", e))
}

#[tauri::command]
pub async fn api_count_open_action_items(state: tauri::State<'_, AppState>) -> Result<i64, String> {
    store::open_count(state.db_manager.pool())
        .await
        .map_err(|e| format!("Couldn't count action items: {}", e))
}

#[tauri::command]
pub async fn api_add_action_item(
    state: tauri::State<'_, AppState>,
    meeting_id: Option<String>,
    text: String,
    owner: Option<String>,
    due: Option<String>,
) -> Result<ActionItem, String> {
    store::add(
        state.db_manager.pool(),
        meeting_id.as_deref(),
        &text,
        owner.as_deref(),
        due.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn api_set_action_item_done(
    state: tauri::State<'_, AppState>,
    id: String,
    done: bool,
) -> Result<ActionItem, String> {
    store::set_done(state.db_manager.pool(), &id, done).await
}

#[tauri::command]
pub async fn api_edit_action_item(
    state: tauri::State<'_, AppState>,
    id: String,
    text: String,
    owner: Option<String>,
    due: Option<String>,
) -> Result<ActionItem, String> {
    store::edit(
        state.db_manager.pool(),
        &id,
        &text,
        owner.as_deref(),
        due.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn api_delete_action_item(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    store::remove(state.db_manager.pool(), &id).await
}

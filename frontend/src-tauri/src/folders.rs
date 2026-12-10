//! Tauri commands for meeting folders. The storage and rules are in
//! `database::repositories::folder`.

use log::{error as log_error, info as log_info};
use tauri::{AppHandle, Runtime};

use crate::database::repositories::folder::{Folder, FolderRepository};
use crate::state::AppState;

#[tauri::command]
pub async fn api_list_folders<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<Folder>, String> {
    FolderRepository::list(state.db_manager.pool())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn api_create_folder<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    name: String,
    parent_id: Option<String>,
) -> Result<Folder, String> {
    let folder = FolderRepository::create(state.db_manager.pool(), &name, parent_id.as_deref())
        .await
        .map_err(|e| {
            log_error!("Couldn't create a folder: {}", e);
            e.to_string()
        })?;
    log_info!("Created folder {}", folder.id);
    Ok(folder)
}

#[tauri::command]
pub async fn api_rename_folder<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    folder_id: String,
    name: String,
) -> Result<(), String> {
    FolderRepository::rename(state.db_manager.pool(), &folder_id, &name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn api_move_folder<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    folder_id: String,
    parent_id: Option<String>,
) -> Result<(), String> {
    FolderRepository::move_folder(state.db_manager.pool(), &folder_id, parent_id.as_deref())
        .await
        .map_err(|e| e.to_string())
}

/// Deletes a folder; its meetings and subfolders move to the folder that held it.
#[tauri::command]
pub async fn api_delete_folder<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    folder_id: String,
) -> Result<(), String> {
    FolderRepository::delete(state.db_manager.pool(), &folder_id)
        .await
        .map_err(|e| {
            log_error!("Couldn't delete folder {}: {}", folder_id, e);
            e.to_string()
        })?;
    log_info!("Deleted folder {}", folder_id);
    Ok(())
}

/// Puts meetings in a folder; `folder_id` None moves them to the top level.
#[tauri::command]
pub async fn api_move_meetings<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting_ids: Vec<String>,
    folder_id: Option<String>,
) -> Result<u64, String> {
    FolderRepository::move_meetings(state.db_manager.pool(), &meeting_ids, folder_id.as_deref())
        .await
        .map_err(|e| e.to_string())
}

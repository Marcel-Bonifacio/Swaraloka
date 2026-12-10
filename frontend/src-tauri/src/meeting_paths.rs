//! Meeting folders the app reads, writes, opens or deletes. Paths that come from the web view
//! or from the `meetings.folder_path` column are only used once they resolve to a folder
//! inside the recordings folder, so a bad value can't point the app at the rest of the disk.

use std::path::{Path, PathBuf};

use sqlx::SqlitePool;

use crate::audio::recording_preferences::get_default_recordings_folder;

/// Folders that may hold meeting folders: the recordings folder, plus the folder names earlier
/// versions (and Meetily, whose meetings can be imported) used beside it.
fn recordings_roots() -> Vec<PathBuf> {
    let current = get_default_recordings_folder();
    let mut roots = vec![current.clone()];
    if let Some(parent) = current.parent() {
        roots.push(parent.join("swaraloka-recordings"));
        roots.push(parent.join("meetily-recordings"));
    }
    roots
}

/// Whether `folder` (already canonical) is strictly inside one of `roots`.
fn inside(folder: &Path, roots: &[PathBuf]) -> bool {
    roots
        .iter()
        .filter_map(|root| root.canonicalize().ok())
        .any(|root| folder != root && folder.starts_with(&root))
}

/// The folder, if it resolves (following links and `..`) to an existing directory inside the
/// recordings folder.
pub fn checked(folder: &Path) -> Result<PathBuf, String> {
    checked_in(folder, &recordings_roots())
}

fn checked_in(folder: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if !folder.is_absolute() {
        return Err("This meeting's folder isn't a full path.".into());
    }
    let resolved = folder
        .canonicalize()
        .map_err(|_| "This meeting's folder no longer exists.".to_string())?;
    if !resolved.is_dir() || !inside(&resolved, roots) {
        return Err("This meeting's folder isn't in the recordings folder.".into());
    }
    // The path as given: the resolved form is only for the check (on Windows it is a `\\?\`
    // path that Explorer and stored folder names don't use).
    Ok(folder.to_path_buf())
}

/// The saved folder of a meeting, checked as above.
pub async fn for_meeting(pool: &SqlitePool, meeting_id: &str) -> Result<PathBuf, String> {
    let folder: Option<Option<String>> =
        sqlx::query_scalar("SELECT folder_path FROM meetings WHERE id = ?")
            .bind(meeting_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("Couldn't read the meeting: {e}"))?;
    let folder = folder
        .ok_or_else(|| "Meeting not found.".to_string())?
        .filter(|f| !f.trim().is_empty())
        .ok_or_else(|| "This meeting has no saved recording.".to_string())?;
    checked(Path::new(folder.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_folders_inside_a_root_pass() {
        let base = std::env::temp_dir().join(format!("swaraloka-paths-{}", std::process::id()));
        let root = base.join("Swaraloka Recordings");
        let meeting = root.join("Meeting 1");
        let outside = base.join("elsewhere");
        std::fs::create_dir_all(&meeting).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let roots = vec![root.clone(), base.join("missing-root")];

        assert!(checked_in(&meeting, &roots).is_ok());
        assert!(checked_in(&root, &roots).is_err(), "the root itself isn't a meeting");
        assert!(checked_in(&outside, &roots).is_err());
        assert!(checked_in(&meeting.join("..").join("..").join("elsewhere"), &roots).is_err());
        assert!(checked_in(Path::new("relative/path"), &roots).is_err());
        assert!(checked_in(&root.join("not there"), &roots).is_err());

        std::fs::remove_dir_all(&base).unwrap();
    }
}

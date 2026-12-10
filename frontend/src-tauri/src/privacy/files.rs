//! Removing a meeting's files. Only files Swaraloka writes in a meeting folder are removed,
//! and the folder only once it is empty, so a wrong folder path can't delete anything else.

use std::path::Path;

/// Extensions of the audio a meeting folder can hold. Recordings are `audio.mp4`; imports keep
/// their file's extension as `audio.<ext>`.
pub const AUDIO_EXTENSIONS: &[&str] = &[
    "mp4", "m4a", "wav", "mp3", "flac", "ogg", "aac", "mkv", "webm", "wma", "aiff", "aif", "caf",
    "opus", "mov",
];

/// Whether a file name is a meeting's audio: `audio.<ext>` or the older `recording.mp4`.
pub fn is_audio_name(name: &str) -> bool {
    if name == "recording.mp4" {
        return true;
    }
    name.split_once('.').is_some_and(|(stem, ext)| {
        stem == "audio" && AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
    })
}

fn audio_files(folder: &Path) -> std::io::Result<Vec<std::path::PathBuf>> {
    let mut found = vec![];
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        if entry.file_name().to_str().is_some_and(is_audio_name) {
            found.push(entry.path());
        }
    }
    Ok(found)
}

/// Other files Swaraloka writes next to the audio.
pub const OTHER_FILES: &[&str] = &[
    "transcripts.json",
    "metadata.json",
    ".transcripts.json.tmp",
    ".metadata.json.tmp",
];

/// The folder of partial recordings kept while recording.
pub const CHECKPOINTS: &str = ".checkpoints";

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Removed {
    pub files: usize,
    /// Files that couldn't be removed (for example locked by another app). The rest are
    /// still removed.
    pub failed: usize,
    /// The folder itself was removed (nothing else was in it).
    pub folder: bool,
}

impl Removed {
    fn add(&mut self, result: std::io::Result<usize>, path: &Path) {
        match result {
            Ok(n) => self.files += n,
            Err(e) => {
                log::warn!("Couldn't remove {}: {e}", path.display());
                self.failed += 1;
            }
        }
    }
}

/// Removes the meeting's audio and checkpoints, keeping its transcript files.
pub fn remove_audio(folder: &Path) -> Removed {
    let mut removed = Removed::default();
    if !folder.is_dir() {
        return removed;
    }
    match audio_files(folder) {
        Ok(paths) => {
            for path in paths {
                removed.add(remove_file(&path), &path);
            }
        }
        Err(e) => {
            log::warn!("Couldn't list {}: {e}", folder.display());
            removed.failed += 1;
        }
    }
    remove_checkpoints(&folder.join(CHECKPOINTS), &mut removed);
    removed
}

/// Removes everything Swaraloka wrote for the meeting, then the folder if it is empty.
pub fn remove_meeting(folder: &Path) -> Removed {
    let mut removed = remove_audio(folder);
    if !folder.is_dir() {
        return removed;
    }
    for name in OTHER_FILES {
        let path = folder.join(name);
        removed.add(remove_file(&path), &path);
    }
    // Finder and Explorer leave these behind; they hold no meeting content.
    for name in [".DS_Store", "Thumbs.db", "desktop.ini"] {
        let _ = remove_file(&folder.join(name));
    }
    if std::fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_none()) {
        removed.folder = std::fs::remove_dir(folder).is_ok();
    }
    removed
}

/// Whether the meeting folder still holds audio, including checkpoints of an interrupted
/// recording.
pub fn has_audio(folder: &Path) -> bool {
    let checkpoints = folder.join(CHECKPOINTS);
    audio_files(folder).is_ok_and(|files| files.iter().any(|p| p.is_file()))
        || (!checkpoints.is_symlink()
            && std::fs::read_dir(&checkpoints).is_ok_and(|mut entries| entries.next().is_some()))
}

fn remove_file(path: &Path) -> std::io::Result<usize> {
    // A link is removed as a link; what it points to is left alone.
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() || meta.file_type().is_symlink() => {
            std::fs::remove_file(path)?;
            Ok(1)
        }
        Ok(_) => Ok(0),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e),
    }
}

/// Checkpoints are audio segments named by Swaraloka; only files directly inside are removed.
fn remove_checkpoints(dir: &Path, removed: &mut Removed) {
    let meta = match std::fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => return removed.add(Err(e), dir),
    };
    if meta.file_type().is_symlink() {
        return removed.add(std::fs::remove_file(dir).map(|_| 1), dir);
    }
    if !meta.is_dir() {
        return;
    }
    match std::fs::read_dir(dir) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let path = entry.path();
                removed.add(remove_file(&path), &path);
            }
        }
        Err(e) => removed.add(Err(e), dir),
    }
    if std::fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_none()) {
        let _ = std::fs::remove_dir(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn meeting_folder() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for name in ["audio.mp4", "transcripts.json", "metadata.json"] {
            fs::write(dir.path().join(name), b"x").unwrap();
        }
        fs::create_dir(dir.path().join(CHECKPOINTS)).unwrap();
        fs::write(
            dir.path().join(CHECKPOINTS).join("audio_chunk_000.mp4"),
            b"x",
        )
        .unwrap();
        dir
    }

    #[test]
    fn removing_audio_keeps_the_transcript() {
        let dir = meeting_folder();
        let removed = remove_audio(dir.path());
        assert_eq!(
            (removed.files, removed.failed, removed.folder),
            (2, 0, false)
        );
        assert!(!has_audio(dir.path()));
        assert!(dir.path().join("transcripts.json").exists());
        assert!(!dir.path().join(CHECKPOINTS).exists());
    }

    #[test]
    fn removing_a_meeting_removes_its_folder() {
        let parent = tempfile::tempdir().unwrap();
        let dir = meeting_folder();
        let folder = parent.path().join("Meeting");
        fs::rename(dir.path(), &folder).unwrap();
        let removed = remove_meeting(&folder);
        assert_eq!(
            (removed.files, removed.failed, removed.folder),
            (4, 0, true)
        );
        assert!(!folder.exists());
    }

    #[test]
    fn other_files_are_never_touched() {
        let dir = meeting_folder();
        fs::write(dir.path().join("notes.txt"), b"mine").unwrap();
        fs::create_dir(dir.path().join("photos")).unwrap();
        fs::write(dir.path().join(CHECKPOINTS).join("keep"), b"x").unwrap();
        let removed = remove_meeting(dir.path());
        assert!(!removed.folder);
        assert!(dir.path().join("notes.txt").exists());
        assert!(dir.path().join("photos").exists());
        assert!(!dir.path().join("audio.mp4").exists());
    }

    #[test]
    fn checkpoints_alone_count_as_audio() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(CHECKPOINTS)).unwrap();
        assert!(!has_audio(dir.path()));
        fs::write(
            dir.path().join(CHECKPOINTS).join("audio_chunk_000.mp4"),
            b"x",
        )
        .unwrap();
        assert!(has_audio(dir.path()));
        assert_eq!(remove_audio(dir.path()).files, 1);
        assert!(!has_audio(dir.path()));
    }

    #[test]
    fn audio_names() {
        for name in ["audio.mp4", "audio.MP3", "audio.aiff", "recording.mp4"] {
            assert!(is_audio_name(name), "{name}");
        }
        for name in [
            "audio.txt",
            "audio",
            "my audio.mp4",
            "audio.mp4.bak",
            "transcripts.json",
        ] {
            assert!(!is_audio_name(name), "{name}");
        }
    }

    #[test]
    fn a_missing_folder_is_fine() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        assert_eq!(remove_meeting(&gone), Removed::default());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_removed_not_followed() {
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("precious.mp4");
        fs::write(&target, b"keep").unwrap();
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(&target, dir.path().join("audio.mp4")).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join(CHECKPOINTS)).unwrap();
        remove_meeting(dir.path());
        assert!(target.exists());
    }
}

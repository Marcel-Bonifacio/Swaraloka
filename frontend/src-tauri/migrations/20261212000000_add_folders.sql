-- Folders for organizing meetings. A folder can sit inside another folder; a
-- meeting is in at most one folder (meetings.folder_id, NULL = top level).
-- Not to be confused with meetings.folder_path, the recording's folder on disk.
CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_folders_parent_id ON folders(parent_id);

ALTER TABLE meetings ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_meetings_folder_id ON meetings(folder_id);

-- The meeting list reads each meeting's length (its last transcript end time) from this
-- index alone, without reading transcript text.
CREATE INDEX IF NOT EXISTS idx_transcripts_meeting_end ON transcripts(meeting_id, audio_end_time);

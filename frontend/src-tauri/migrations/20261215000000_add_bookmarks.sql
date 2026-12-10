-- Moments marked during a recording, in seconds from its start with pauses left out (the same
-- clock as transcripts.audio_start_time). Summaries give what was said around them more weight.
CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_id TEXT NOT NULL,
    at_seconds REAL NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_meeting_id ON bookmarks(meeting_id);

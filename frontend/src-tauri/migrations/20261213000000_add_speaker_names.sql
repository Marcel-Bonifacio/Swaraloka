-- Speaker names. `transcripts.speaker` (added earlier, never filled until now) holds the side a
-- live line came from: 'mic' (you) or 'system' (the other people on the call).

-- People named in any meeting, with an average of their voice so later meetings recognise them.
-- 'me' is you: microphone lines show this name.
CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    voice BLOB,
    voice_lines INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_people_name ON people(name COLLATE NOCASE);
INSERT OR IGNORE INTO people (id, name, created_at, updated_at)
VALUES ('me', 'Me', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

-- Who said a line: a person, or an unnamed voice numbered within the meeting ("Speaker 2").
ALTER TABLE transcripts ADD COLUMN speaker_id TEXT;
ALTER TABLE transcripts ADD COLUMN speaker_group INTEGER;
-- The line's voice from the voice model (256 little-endian f32), kept for naming it later.
ALTER TABLE transcripts ADD COLUMN voice BLOB;
CREATE INDEX IF NOT EXISTS idx_transcripts_speaker_id ON transcripts(speaker_id);

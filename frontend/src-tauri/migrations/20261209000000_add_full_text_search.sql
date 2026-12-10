-- Full-text search over meeting titles, transcripts and summaries.
--
-- search_docs holds one row per searchable piece of text. Its INTEGER PRIMARY
-- KEY stays the same through VACUUM, so search_fts can index it as external
-- content without storing the text twice. Triggers on the source tables keep
-- search_docs current, so every write path is covered.
--
-- The trigram tokenizer matches any part of a word, in every language,
-- ignoring case and accents. Searches shorter than three characters fall back
-- to LIKE (see repositories/search.rs).

CREATE TABLE IF NOT EXISTS search_docs (
    id INTEGER PRIMARY KEY,
    meeting_id TEXT NOT NULL,
    kind TEXT NOT NULL,       -- 'title', 'transcript' or 'summary'
    source_id TEXT NOT NULL,  -- meetings.id, transcripts.id or summary_processes.meeting_id
    body TEXT NOT NULL,
    UNIQUE (kind, source_id)
);

CREATE INDEX IF NOT EXISTS idx_search_docs_meeting_id ON search_docs(meeting_id);

CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    body,
    content = 'search_docs',
    content_rowid = 'id',
    tokenize = 'trigram remove_diacritics 1'
);

CREATE TRIGGER IF NOT EXISTS search_docs_ai AFTER INSERT ON search_docs BEGIN
    INSERT INTO search_fts(rowid, body) VALUES (new.id, new.body);
END;

CREATE TRIGGER IF NOT EXISTS search_docs_ad AFTER DELETE ON search_docs BEGIN
    INSERT INTO search_fts(search_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;

CREATE TRIGGER IF NOT EXISTS search_docs_au AFTER UPDATE ON search_docs BEGIN
    INSERT INTO search_fts(search_fts, rowid, body) VALUES ('delete', old.id, old.body);
    INSERT INTO search_fts(rowid, body) VALUES (new.id, new.body);
END;

-- Existing meetings.

INSERT OR IGNORE INTO search_docs (meeting_id, kind, source_id, body)
SELECT id, 'title', id, title FROM meetings WHERE trim(title) <> '';

INSERT OR IGNORE INTO search_docs (meeting_id, kind, source_id, body)
SELECT t.meeting_id, 'transcript', t.id, t.transcript
FROM transcripts t JOIN meetings m ON m.id = t.meeting_id
WHERE trim(t.transcript) <> '';

-- A summary is stored as JSON; its "markdown" field is the text people read.
-- Older summaries without one are indexed as stored.
INSERT OR IGNORE INTO search_docs (meeting_id, kind, source_id, body)
SELECT meeting_id, 'summary', meeting_id, body FROM (
    SELECT s.meeting_id,
           CASE WHEN json_valid(s.result) AND json_type(s.result, '$.markdown') = 'text'
                THEN json_extract(s.result, '$.markdown')
                ELSE s.result END AS body
    FROM summary_processes s JOIN meetings m ON m.id = s.meeting_id
) WHERE trim(body) <> '';

-- Keep the index current. Each trigger removes the old row before adding the
-- new one, so a repeated write never trips the UNIQUE constraint.

CREATE TRIGGER IF NOT EXISTS search_meetings_ai AFTER INSERT ON meetings BEGIN
    DELETE FROM search_docs WHERE kind = 'title' AND source_id = new.id;
    INSERT INTO search_docs (meeting_id, kind, source_id, body)
    SELECT new.id, 'title', new.id, new.title WHERE trim(new.title) <> '';
END;

CREATE TRIGGER IF NOT EXISTS search_meetings_au AFTER UPDATE OF title ON meetings BEGIN
    DELETE FROM search_docs WHERE kind = 'title' AND source_id = old.id;
    INSERT INTO search_docs (meeting_id, kind, source_id, body)
    SELECT new.id, 'title', new.id, new.title WHERE trim(new.title) <> '';
END;

CREATE TRIGGER IF NOT EXISTS search_meetings_ad AFTER DELETE ON meetings BEGIN
    DELETE FROM search_docs WHERE meeting_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS search_transcripts_ai AFTER INSERT ON transcripts BEGIN
    DELETE FROM search_docs WHERE kind = 'transcript' AND source_id = new.id;
    INSERT INTO search_docs (meeting_id, kind, source_id, body)
    SELECT new.meeting_id, 'transcript', new.id, new.transcript WHERE trim(new.transcript) <> '';
END;

CREATE TRIGGER IF NOT EXISTS search_transcripts_au AFTER UPDATE OF id, meeting_id, transcript ON transcripts BEGIN
    DELETE FROM search_docs WHERE kind = 'transcript' AND source_id = old.id;
    INSERT INTO search_docs (meeting_id, kind, source_id, body)
    SELECT new.meeting_id, 'transcript', new.id, new.transcript WHERE trim(new.transcript) <> '';
END;

CREATE TRIGGER IF NOT EXISTS search_transcripts_ad AFTER DELETE ON transcripts BEGIN
    DELETE FROM search_docs WHERE kind = 'transcript' AND source_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS search_summaries_ai AFTER INSERT ON summary_processes BEGIN
    DELETE FROM search_docs WHERE kind = 'summary' AND source_id = new.meeting_id;
    INSERT INTO search_docs (meeting_id, kind, source_id, body)
    SELECT new.meeting_id, 'summary', new.meeting_id, body FROM (
        SELECT CASE WHEN json_valid(new.result) AND json_type(new.result, '$.markdown') = 'text'
                    THEN json_extract(new.result, '$.markdown')
                    ELSE new.result END AS body
    ) WHERE trim(body) <> '';
END;

CREATE TRIGGER IF NOT EXISTS search_summaries_au AFTER UPDATE OF meeting_id, result ON summary_processes BEGIN
    DELETE FROM search_docs WHERE kind = 'summary' AND source_id = old.meeting_id;
    INSERT INTO search_docs (meeting_id, kind, source_id, body)
    SELECT new.meeting_id, 'summary', new.meeting_id, body FROM (
        SELECT CASE WHEN json_valid(new.result) AND json_type(new.result, '$.markdown') = 'text'
                    THEN json_extract(new.result, '$.markdown')
                    ELSE new.result END AS body
    ) WHERE trim(body) <> '';
END;

CREATE TRIGGER IF NOT EXISTS search_summaries_ad AFTER DELETE ON summary_processes BEGIN
    DELETE FROM search_docs WHERE kind = 'summary' AND source_id = old.meeting_id;
END;

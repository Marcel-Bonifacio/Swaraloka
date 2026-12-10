-- Activity log: what happened to meetings and settings, never what was said.
-- Each entry's hash covers the previous entry's hash, so changing or removing an entry is detectable.
CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    object_id TEXT,
    details TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_log_ts ON activity_log(ts);

-- Webhooks the user set up. None exist until the user adds one.
CREATE TABLE IF NOT EXISTS webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    -- Signs each delivery so the receiver can check it came from this app.
    secret TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    -- Off unless the user turns it on: deliveries then carry the summary text.
    include_summary INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    -- Outcome of the latest delivery, for example "200" or "No response".
    last_status TEXT,
    last_attempt_at TEXT
);

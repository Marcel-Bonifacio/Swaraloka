-- Action items across meetings. Items are read from each meeting's summary and
-- can also be added by hand (meeting_id is NULL for those).
CREATE TABLE IF NOT EXISTS action_items (
    id TEXT PRIMARY KEY,
    meeting_id TEXT,
    text TEXT NOT NULL,
    owner TEXT,
    due TEXT,
    done INTEGER NOT NULL DEFAULT 0,
    done_at TEXT,
    -- 'summary' for items read from a summary, 'manual' for items added by hand.
    source TEXT NOT NULL DEFAULT 'manual',
    -- For summary items: the item's text as first read, in lower case. A summary
    -- that still has the item keeps this row, with any edits and its done state.
    source_key TEXT,
    edited INTEGER NOT NULL DEFAULT 0,
    -- A summary item the user removed. Kept so it does not come back.
    dismissed INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_action_items_meeting ON action_items(meeting_id);
CREATE INDEX IF NOT EXISTS idx_action_items_open ON action_items(done, dismissed);

-- Which version of each summary the items were last read from.
CREATE TABLE IF NOT EXISTS action_item_sync (
    meeting_id TEXT PRIMARY KEY,
    summary_updated_at TEXT NOT NULL,
    FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
);

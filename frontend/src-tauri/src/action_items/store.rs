//! Action items in the database: reading them from summaries, listing and editing.

use std::collections::HashMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use super::extract::{extract_action_items, item_key, ExtractedItem};

const MAX_TEXT_CHARS: usize = 500;
const MAX_FIELD_CHARS: usize = 80;
const MAX_LISTED: i64 = 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActionItem {
    pub id: String,
    pub meeting_id: Option<String>,
    pub meeting_title: Option<String>,
    pub meeting_date: Option<String>,
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
    pub done: bool,
    /// "summary" or "manual".
    pub source: String,
}

/// The Markdown of a stored summary, when it has one.
fn summary_markdown(result: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(result).ok()?;
    // Summaries are sometimes stored as a JSON string holding the JSON object.
    let value = match value {
        serde_json::Value::String(inner) => serde_json::from_str(&inner).ok()?,
        other => other,
    };
    value.get("markdown")?.as_str().map(str::to_string)
}

/// Reads action items from every summary that changed since it was last read.
/// Returns how many meetings were read.
pub async fn sync_from_summaries(pool: &SqlitePool) -> Result<usize, sqlx::Error> {
    let changed = sqlx::query(
        "SELECT sp.meeting_id, CAST(sp.updated_at AS TEXT) AS stamp, sp.result
         FROM summary_processes sp
         JOIN meetings m ON m.id = sp.meeting_id
         LEFT JOIN action_item_sync s ON s.meeting_id = sp.meeting_id
         WHERE sp.result IS NOT NULL AND sp.updated_at IS NOT NULL
           AND (s.summary_updated_at IS NULL OR s.summary_updated_at <> CAST(sp.updated_at AS TEXT))",
    )
    .fetch_all(pool)
    .await?;

    let mut read = 0;
    for row in &changed {
        let (Ok(meeting_id), Ok(stamp), Ok(result)) = (
            row.try_get::<String, _>("meeting_id"),
            row.try_get::<String, _>("stamp"),
            row.try_get::<String, _>("result"),
        ) else {
            continue;
        };
        let extracted = summary_markdown(&result)
            .map(|markdown| extract_action_items(&markdown))
            .unwrap_or_default();
        // One meeting that can't be saved must not stop the others.
        match apply_summary_items(pool, &meeting_id, &stamp, &extracted).await {
            Ok(()) => read += 1,
            Err(e) => log::warn!("Couldn't save action items for {}: {}", meeting_id, e),
        }
    }
    Ok(read)
}

/// Makes a meeting's summary items match `extracted`. Items the summary still
/// has keep their edits and done state. Items it no longer has are removed,
/// unless they were ticked or edited.
async fn apply_summary_items(
    pool: &SqlitePool,
    meeting_id: &str,
    stamp: &str,
    extracted: &[ExtractedItem],
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let now = Utc::now().to_rfc3339();

    let existing = sqlx::query(
        "SELECT id, source_key FROM action_items WHERE meeting_id = ? AND source = 'summary'",
    )
    .bind(meeting_id)
    .fetch_all(&mut *tx)
    .await?;
    let mut by_key: HashMap<String, String> = existing
        .iter()
        .filter_map(|row| Some((row.get::<Option<String>, _>("source_key")?, row.get("id"))))
        .collect();

    for (position, item) in extracted.iter().enumerate() {
        let key = source_key(item);
        if let Some(id) = by_key.remove(&key) {
            sqlx::query("UPDATE action_items SET position = ? WHERE id = ?")
                .bind(position as i64)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            continue;
        }
        sqlx::query(
            "INSERT INTO action_items
                (id, meeting_id, text, owner, due, done, done_at, source, source_key, position, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'summary', ?, ?, ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(meeting_id)
        .bind(&item.text)
        .bind(&item.owner)
        .bind(&item.due)
        .bind(item.done)
        .bind(item.done.then(|| now.clone()))
        .bind(key)
        .bind(position as i64)
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
    }

    // What is left is no longer in the summary.
    for id in by_key.values() {
        sqlx::query("DELETE FROM action_items WHERE id = ? AND done = 0 AND edited = 0")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }

    sqlx::query(
        "INSERT INTO action_item_sync (meeting_id, summary_updated_at) VALUES (?, ?)
         ON CONFLICT(meeting_id) DO UPDATE SET summary_updated_at = excluded.summary_updated_at",
    )
    .bind(meeting_id)
    .bind(stamp)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// What tells one summary item from another: its text, and its owner when it
/// has one (the same task can be listed for two people).
fn source_key(item: &ExtractedItem) -> String {
    match &item.owner {
        Some(owner) => format!("{}\u{1f}{}", item_key(&item.text), item_key(owner)),
        None => item_key(&item.text),
    }
}

const SELECT_ITEM: &str = "SELECT a.id, a.meeting_id, m.title AS meeting_title,
        CAST(m.created_at AS TEXT) AS meeting_date, a.text, a.owner, a.due, a.done, a.source
    FROM action_items a LEFT JOIN meetings m ON m.id = a.meeting_id";

fn item_from_row(row: &sqlx::sqlite::SqliteRow) -> ActionItem {
    ActionItem {
        id: row.get("id"),
        meeting_id: row.get("meeting_id"),
        meeting_title: row.get("meeting_title"),
        meeting_date: row.get("meeting_date"),
        text: row.get("text"),
        owner: row.get("owner"),
        due: row.get("due"),
        done: row.get("done"),
        source: row.get("source"),
    }
}

/// Items newest meeting first, then in the order the summary lists them.
/// `done`: `Some(false)` for open items, `Some(true)` for done ones, `None` for all.
pub async fn list(
    pool: &SqlitePool,
    done: Option<bool>,
    meeting_id: Option<&str>,
) -> Result<Vec<ActionItem>, sqlx::Error> {
    let sql = format!(
        "{SELECT_ITEM}
         WHERE a.dismissed = 0
           AND (?1 IS NULL OR a.done = ?1)
           AND (?2 IS NULL OR a.meeting_id = ?2)
         ORDER BY (a.meeting_id IS NULL) DESC, m.created_at DESC, a.meeting_id, a.position, a.created_at
         LIMIT {MAX_LISTED}"
    );
    let rows = sqlx::query(&sql)
        .bind(done)
        .bind(meeting_id)
        .fetch_all(pool)
        .await?;
    Ok(rows.iter().map(item_from_row).collect())
}

async fn get(pool: &SqlitePool, id: &str) -> Result<Option<ActionItem>, sqlx::Error> {
    let row = sqlx::query(&format!("{SELECT_ITEM} WHERE a.id = ?"))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row.as_ref().map(item_from_row))
}

/// Trims a value and checks its length. Empty optional fields become `None`.
fn tidy(value: Option<&str>, max: usize, name: &str) -> Result<Option<String>, String> {
    let value = value
        .map(|v| v.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|v| !v.is_empty());
    match value {
        Some(v) if v.chars().count() > max => {
            Err(format!("{} can be at most {} characters", name, max))
        }
        other => Ok(other),
    }
}

fn tidy_text(text: &str) -> Result<String, String> {
    tidy(Some(text), MAX_TEXT_CHARS, "The action item")?
        .ok_or_else(|| "Write what needs doing".to_string())
}

/// Adds an item by hand. It belongs to no meeting unless `meeting_id` is given.
pub async fn add(
    pool: &SqlitePool,
    meeting_id: Option<&str>,
    text: &str,
    owner: Option<&str>,
    due: Option<&str>,
) -> Result<ActionItem, String> {
    let text = tidy_text(text)?;
    let owner = tidy(owner, MAX_FIELD_CHARS, "The owner")?;
    let due = tidy(due, MAX_FIELD_CHARS, "The due date")?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO action_items (id, meeting_id, text, owner, due, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)",
    )
    .bind(&id)
    .bind(meeting_id)
    .bind(text)
    .bind(owner)
    .bind(due)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Couldn't add the action item: {}", e))?;
    get(pool, &id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "The action item was not saved".to_string())
}

pub async fn set_done(pool: &SqlitePool, id: &str, done: bool) -> Result<ActionItem, String> {
    let now = Utc::now().to_rfc3339();
    let updated =
        sqlx::query("UPDATE action_items SET done = ?, done_at = ?, updated_at = ? WHERE id = ?")
            .bind(done)
            .bind(done.then(|| now.clone()))
            .bind(&now)
            .bind(id)
            .execute(pool)
            .await
            .map_err(|e| format!("Couldn't update the action item: {}", e))?;
    if updated.rows_affected() == 0 {
        return Err("That action item no longer exists".to_string());
    }
    get(pool, id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That action item no longer exists".to_string())
}

pub async fn edit(
    pool: &SqlitePool,
    id: &str,
    text: &str,
    owner: Option<&str>,
    due: Option<&str>,
) -> Result<ActionItem, String> {
    let text = tidy_text(text)?;
    let owner = tidy(owner, MAX_FIELD_CHARS, "The owner")?;
    let due = tidy(due, MAX_FIELD_CHARS, "The due date")?;
    let updated = sqlx::query(
        "UPDATE action_items SET text = ?, owner = ?, due = ?, edited = 1, updated_at = ? WHERE id = ?",
    )
    .bind(text)
    .bind(owner)
    .bind(due)
    .bind(Utc::now().to_rfc3339())
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| format!("Couldn't save the action item: {}", e))?;
    if updated.rows_affected() == 0 {
        return Err("That action item no longer exists".to_string());
    }
    get(pool, id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That action item no longer exists".to_string())
}

/// Removes an item. One that came from a summary is hidden instead, so reading
/// the summary again does not bring it back.
pub async fn remove(pool: &SqlitePool, id: &str) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE action_items SET dismissed = 1, edited = 1, updated_at = ? WHERE id = ? AND source = 'summary'")
        .bind(now)
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Couldn't delete the action item: {}", e))?;
    sqlx::query("DELETE FROM action_items WHERE id = ? AND source <> 'summary'")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Couldn't delete the action item: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    async fn add_meeting(pool: &SqlitePool, id: &str, title: &str, created_at: &str) {
        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
            .bind(id)
            .bind(title)
            .bind(created_at)
            .bind(created_at)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn set_summary(pool: &SqlitePool, meeting_id: &str, markdown: &str, stamp: &str) {
        let result = serde_json::json!({ "markdown": markdown }).to_string();
        sqlx::query(
            "INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, result)
             VALUES (?, 'completed', ?, ?, ?)
             ON CONFLICT(meeting_id) DO UPDATE SET result = excluded.result, updated_at = excluded.updated_at",
        )
        .bind(meeting_id)
        .bind(stamp)
        .bind(stamp)
        .bind(result)
        .execute(pool)
        .await
        .unwrap();
    }

    fn texts(items: &[ActionItem]) -> Vec<&str> {
        items.iter().map(|i| i.text.as_str()).collect()
    }

    #[tokio::test]
    async fn items_are_read_from_summaries_once_per_change() {
        let pool = test_pool().await;
        add_meeting(&pool, "m1", "Weekly sync", "2026-12-01T10:00:00Z").await;
        add_meeting(&pool, "m2", "Design review", "2026-12-05T10:00:00Z").await;
        set_summary(
            &pool,
            "m1",
            "## Action items\n- **Ana:** Draft notes (due Friday)\n- [x] Share recording",
            "t1",
        )
        .await;
        set_summary(
            &pool,
            "m2",
            "## Next steps\n| Owner | Task |\n|---|---|\n| Ben | Check budget |",
            "t1",
        )
        .await;

        assert_eq!(sync_from_summaries(&pool).await.unwrap(), 2);
        assert_eq!(sync_from_summaries(&pool).await.unwrap(), 0);

        let open = list(&pool, Some(false), None).await.unwrap();
        // Newest meeting first.
        assert_eq!(texts(&open), vec!["Check budget", "Draft notes"]);
        assert_eq!(open[1].owner.as_deref(), Some("Ana"));
        assert_eq!(open[1].due.as_deref(), Some("Friday"));
        assert_eq!(open[1].meeting_title.as_deref(), Some("Weekly sync"));
        assert_eq!(
            texts(&list(&pool, Some(true), None).await.unwrap()),
            vec!["Share recording"]
        );
        assert_eq!(list(&pool, None, Some("m1")).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_new_summary_keeps_ticks_edits_and_removals() {
        let pool = test_pool().await;
        add_meeting(&pool, "m1", "Weekly sync", "2026-12-01T10:00:00Z").await;
        set_summary(
            &pool,
            "m1",
            "## Action items\n- Draft notes\n- Book room\n- Call vendor\n- Send invite",
            "t1",
        )
        .await;
        sync_from_summaries(&pool).await.unwrap();
        let items = list(&pool, None, None).await.unwrap();
        let id = |text: &str| items.iter().find(|i| i.text == text).unwrap().id.clone();

        set_done(&pool, &id("Draft notes"), true).await.unwrap();
        edit(
            &pool,
            &id("Book room"),
            "Book the big room",
            Some(" Cleo "),
            None,
        )
        .await
        .unwrap();
        remove(&pool, &id("Call vendor")).await.unwrap();

        // The new summary keeps "Book room" and "Call vendor", drops the other two and adds one.
        set_summary(
            &pool,
            "m1",
            "## Action items\n- Book room\n- Call vendor\n- Order lunch",
            "t2",
        )
        .await;
        assert_eq!(sync_from_summaries(&pool).await.unwrap(), 1);

        let open = list(&pool, Some(false), None).await.unwrap();
        assert_eq!(texts(&open), vec!["Book the big room", "Order lunch"]);
        assert_eq!(open[0].owner.as_deref(), Some("Cleo"));
        // The ticked item stays even though the summary no longer lists it.
        assert_eq!(
            texts(&list(&pool, Some(true), None).await.unwrap()),
            vec!["Draft notes"]
        );
    }

    #[tokio::test]
    async fn items_added_by_hand_are_checked_and_deleted_for_good() {
        let pool = test_pool().await;
        let item = add(&pool, None, "  Renew   the licence ", Some(""), Some("Q1"))
            .await
            .unwrap();
        assert_eq!(item.text, "Renew the licence");
        assert_eq!(item.owner, None);
        assert_eq!(item.source, "manual");
        assert_eq!(item.meeting_id, None);

        assert!(add(&pool, None, "   ", None, None).await.is_err());
        assert!(add(&pool, None, &"a".repeat(501), None, None)
            .await
            .is_err());
        assert!(edit(&pool, "missing", "x", None, None).await.is_err());
        assert!(set_done(&pool, "missing", true).await.is_err());

        remove(&pool, &item.id).await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM action_items")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(left, 0);
    }

    #[tokio::test]
    async fn a_summary_without_its_meeting_is_skipped() {
        let pool = test_pool().await;
        add_meeting(&pool, "m1", "Weekly sync", "2026-12-01T10:00:00Z").await;
        set_summary(&pool, "m1", "## Action items\n- Draft notes", "t1").await;
        // A summary row left behind by an older database, with no meeting.
        sqlx::query("PRAGMA foreign_keys = OFF")
            .execute(&pool)
            .await
            .unwrap();
        set_summary(&pool, "gone", "## Action items\n- Lost item", "t1").await;
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .unwrap();

        assert_eq!(sync_from_summaries(&pool).await.unwrap(), 1);
        assert_eq!(
            texts(&list(&pool, None, None).await.unwrap()),
            vec!["Draft notes"]
        );
    }

    #[tokio::test]
    async fn deleting_a_meeting_removes_its_items() {
        let pool = test_pool().await;
        add_meeting(&pool, "m1", "Weekly sync", "2026-12-01T10:00:00Z").await;
        set_summary(&pool, "m1", "## Action items\n- Draft notes", "t1").await;
        sync_from_summaries(&pool).await.unwrap();
        sqlx::query("DELETE FROM meetings WHERE id = 'm1'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(list(&pool, None, None).await.unwrap().is_empty());
    }

    #[test]
    fn reads_markdown_from_stored_summaries() {
        assert_eq!(
            summary_markdown(r#"{"markdown":"Notes"}"#).as_deref(),
            Some("Notes")
        );
        assert_eq!(
            summary_markdown(r#""{\"markdown\":\"Notes\"}""#).as_deref(),
            Some("Notes")
        );
        assert_eq!(summary_markdown(r#"{"sections":[]}"#), None);
        assert_eq!(summary_markdown("not json"), None);
    }
}

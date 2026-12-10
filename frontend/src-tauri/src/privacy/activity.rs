//! The activity log: a local, append-only record of what happened to meetings and settings,
//! such as deletions, summaries sent to a cloud provider, model downloads and setting changes.
//! It never holds what was said. Each entry stores the SHA-256 of the previous entry's hash and
//! its own fields, so a changed, removed or reordered entry breaks the chain. Someone with full
//! access to the database could still rewrite the whole chain; an exported copy is the check.

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};
use tokio::sync::Mutex;

/// Hash before the first entry.
pub const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// Entries are added one at a time, so each sees the hash before it.
static WRITE: Mutex<()> = Mutex::const_new(());

/// Who did it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Actor {
    /// The person using the app.
    You,
    /// Swaraloka on its own, such as deleting old meetings.
    App,
}

impl Actor {
    pub fn as_str(self) -> &'static str {
        match self {
            Actor::You => "you",
            Actor::App => "app",
        }
    }
}

/// JSON with object keys sorted at every level, so the same entry always hashes the same.
pub fn canonical(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let fields: Vec<String> = keys
                .into_iter()
                .map(|k| format!("{}:{}", Value::String(k.clone()), canonical(&map[k])))
                .collect();
            format!("{{{}}}", fields.join(","))
        }
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(canonical).collect::<Vec<_>>().join(",")
        ),
        other => other.to_string(),
    }
}

/// The hash of one entry, chained to the one before it.
pub fn entry_hash(
    prev_hash: &str,
    ts: &str,
    actor: &str,
    action: &str,
    object_id: Option<&str>,
    details: &str,
) -> String {
    let body = canonical(&serde_json::json!({
        "ts": ts,
        "actor": actor,
        "action": action,
        "object_id": object_id,
        "details": details,
    }));
    let mut hasher = Sha256::new();
    hasher.update(prev_hash.as_bytes());
    hasher.update(body.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Adds an entry. `details` must not hold meeting content: names of providers and models,
/// counts and ids only.
pub async fn record(
    pool: &SqlitePool,
    actor: Actor,
    action: &str,
    object_id: Option<&str>,
    details: Value,
) -> anyhow::Result<()> {
    let _guard = WRITE.lock().await;
    let details = canonical(&details);
    let ts = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut tx = pool.begin().await?;
    let prev: Option<String> =
        sqlx::query_scalar("SELECT hash FROM activity_log ORDER BY id DESC LIMIT 1")
            .fetch_optional(&mut *tx)
            .await?;
    let prev = prev.unwrap_or_else(|| GENESIS.to_string());
    let hash = entry_hash(&prev, &ts, actor.as_str(), action, object_id, &details);
    sqlx::query(
        "INSERT INTO activity_log (ts, actor, action, object_id, details, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&ts)
    .bind(actor.as_str())
    .bind(action)
    .bind(object_id)
    .bind(&details)
    .bind(&prev)
    .bind(&hash)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Adds an entry, logging instead of failing: the action itself already happened.
pub async fn note(
    pool: &SqlitePool,
    actor: Actor,
    action: &str,
    object_id: Option<&str>,
    details: Value,
) {
    if let Err(e) = record(pool, actor, action, object_id, details).await {
        log::warn!("Couldn't add to the activity log ({action}): {e}");
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: i64,
    pub ts: String,
    pub actor: String,
    pub action: String,
    pub object_id: Option<String>,
    pub details: Value,
    #[serde(skip)]
    pub details_raw: String,
    pub prev_hash: String,
    pub hash: String,
}

fn entry(r: &sqlx::sqlite::SqliteRow) -> Entry {
    let details_raw: String = r.get("details");
    Entry {
        id: r.get("id"),
        ts: r.get("ts"),
        actor: r.get("actor"),
        action: r.get("action"),
        object_id: r.get("object_id"),
        details: serde_json::from_str(&details_raw).unwrap_or(Value::Null),
        details_raw,
        prev_hash: r.get("prev_hash"),
        hash: r.get("hash"),
    }
}

/// Newest first, `limit` entries older than `before` (an id), or the newest ones.
pub async fn list(pool: &SqlitePool, limit: i64, before: Option<i64>) -> sqlx::Result<Vec<Entry>> {
    let rows = sqlx::query(
        "SELECT * FROM activity_log WHERE id < COALESCE(?, 9223372036854775807) ORDER BY id DESC LIMIT ?",
    )
    .bind(before)
    .bind(limit.clamp(1, 500))
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(entry).collect())
}

/// Every entry, oldest first.
pub async fn all(pool: &SqlitePool) -> sqlx::Result<Vec<Entry>> {
    let rows = sqlx::query("SELECT * FROM activity_log ORDER BY id ASC")
        .fetch_all(pool)
        .await?;
    Ok(rows.iter().map(entry).collect())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub entries: usize,
    pub intact: bool,
    /// The first entry that doesn't match the one before it, or its own contents.
    pub first_broken: Option<i64>,
}

/// Recomputes the chain, oldest first.
pub fn check(entries: &[Entry]) -> Check {
    let mut prev = GENESIS.to_string();
    for e in entries {
        let expected = entry_hash(
            &prev,
            &e.ts,
            &e.actor,
            &e.action,
            e.object_id.as_deref(),
            &e.details_raw,
        );
        if e.prev_hash != prev || e.hash != expected {
            return Check {
                entries: entries.len(),
                intact: false,
                first_broken: Some(e.id),
            };
        }
        prev = e.hash.clone();
    }
    Check {
        entries: entries.len(),
        intact: true,
        first_broken: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chain(n: usize) -> Vec<Entry> {
        let mut prev = GENESIS.to_string();
        (0..n)
            .map(|i| {
                let details = canonical(&serde_json::json!({ "count": i, "by": "retention" }));
                let ts = format!("2026-12-10T00:00:0{i}.000Z");
                let hash = entry_hash(&prev, &ts, "app", "meeting.deleted", Some("m1"), &details);
                let e = Entry {
                    id: i as i64 + 1,
                    ts,
                    actor: "app".into(),
                    action: "meeting.deleted".into(),
                    object_id: Some("m1".into()),
                    details: Value::Null,
                    details_raw: details,
                    prev_hash: prev.clone(),
                    hash: hash.clone(),
                };
                prev = hash;
                e
            })
            .collect()
    }

    #[tokio::test]
    async fn entries_chain_and_page_newest_first() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(include_str!(
            "../../migrations/20261214000000_add_activity_log.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
        for i in 0..5 {
            record(
                &pool,
                Actor::You,
                "key.saved",
                None,
                serde_json::json!({ "n": i }),
            )
            .await
            .unwrap();
        }
        let first = list(&pool, 2, None).await.unwrap();
        assert_eq!(first.iter().map(|e| e.id).collect::<Vec<_>>(), [5, 4]);
        let next = list(&pool, 10, Some(4)).await.unwrap();
        assert_eq!(next.iter().map(|e| e.id).collect::<Vec<_>>(), [3, 2, 1]);
        let all = all(&pool).await.unwrap();
        assert_eq!(all[0].prev_hash, GENESIS);
        assert_eq!(all[1].prev_hash, all[0].hash);
        assert!(check(&all).intact);
    }

    #[test]
    fn canonical_sorts_keys_at_every_level() {
        let a = serde_json::json!({ "b": 1, "a": { "z": [1, { "y": 2, "x": 1 }], "c": null } });
        assert_eq!(
            canonical(&a),
            r#"{"a":{"c":null,"z":[1,{"x":1,"y":2}]},"b":1}"#
        );
    }

    #[test]
    fn an_untouched_chain_checks_out() {
        assert_eq!(
            check(&chain(5)),
            Check {
                entries: 5,
                intact: true,
                first_broken: None
            }
        );
        assert!(check(&[]).intact);
    }

    #[test]
    fn edits_removals_and_reordering_are_found() {
        let mut edited = chain(5);
        edited[2].details_raw = canonical(&serde_json::json!({ "count": 99, "by": "retention" }));
        assert_eq!(check(&edited).first_broken, Some(3));

        let mut removed = chain(5);
        removed.remove(1);
        assert_eq!(check(&removed).first_broken, Some(3));

        let mut swapped = chain(5);
        swapped.swap(3, 4);
        assert_eq!(check(&swapped).first_broken, Some(5));

        let mut rehashed = chain(5);
        rehashed[4].action = "meeting.exported".into();
        assert_eq!(check(&rehashed).first_broken, Some(5));
    }
}

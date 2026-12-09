//! Webhooks in the database.

use chrono::Utc;
use serde::Serialize;
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use super::rules::{check_url, new_secret};

pub const MAX_WEBHOOKS: i64 = 10;

/// A webhook as the Settings page shows it. The secret is not part of it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Webhook {
    pub id: String,
    pub url: String,
    pub enabled: bool,
    pub include_summary: bool,
    pub created_at: String,
    pub last_status: Option<String>,
    pub last_attempt_at: Option<String>,
}

/// What a delivery needs to know about its webhook.
#[derive(Debug, Clone)]
pub struct Target {
    pub id: String,
    pub url: String,
    pub secret: String,
    pub enabled: bool,
    pub include_summary: bool,
}

const SELECT: &str = "SELECT id, url, enabled, include_summary, created_at, last_status, last_attempt_at FROM webhooks";

fn from_row(row: &sqlx::sqlite::SqliteRow) -> Webhook {
    Webhook {
        id: row.get("id"),
        url: row.get("url"),
        enabled: row.get("enabled"),
        include_summary: row.get("include_summary"),
        created_at: row.get("created_at"),
        last_status: row.get("last_status"),
        last_attempt_at: row.get("last_attempt_at"),
    }
}

pub async fn list(pool: &SqlitePool) -> Result<Vec<Webhook>, sqlx::Error> {
    let rows = sqlx::query(&format!("{SELECT} ORDER BY created_at, id"))
        .fetch_all(pool)
        .await?;
    Ok(rows.iter().map(from_row).collect())
}

async fn get(pool: &SqlitePool, id: &str) -> Result<Webhook, String> {
    sqlx::query(&format!("{SELECT} WHERE id = ?"))
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(from_row)
        .ok_or_else(|| "That webhook no longer exists".to_string())
}

/// Adds a webhook and returns it with its new secret.
pub async fn add(
    pool: &SqlitePool,
    url: &str,
    include_summary: bool,
) -> Result<(Webhook, String), String> {
    let url = check_url(url)?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM webhooks")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    if count >= MAX_WEBHOOKS {
        return Err(format!("You can have at most {} webhooks", MAX_WEBHOOKS));
    }
    let id = Uuid::new_v4().to_string();
    let secret = new_secret();
    sqlx::query(
        "INSERT INTO webhooks (id, url, secret, enabled, include_summary, created_at) VALUES (?, ?, ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(url.as_str())
    .bind(&secret)
    .bind(include_summary)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| format!("Couldn't save the webhook: {}", e))?;
    Ok((get(pool, &id).await?, secret))
}

pub async fn update(
    pool: &SqlitePool,
    id: &str,
    enabled: bool,
    include_summary: bool,
) -> Result<Webhook, String> {
    sqlx::query("UPDATE webhooks SET enabled = ?, include_summary = ? WHERE id = ?")
        .bind(enabled)
        .bind(include_summary)
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Couldn't save the webhook: {}", e))?;
    get(pool, id).await
}

pub async fn remove(pool: &SqlitePool, id: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM webhooks WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Couldn't delete the webhook: {}", e))?;
    Ok(())
}

pub async fn secret(pool: &SqlitePool, id: &str) -> Result<String, String> {
    sqlx::query_scalar("SELECT secret FROM webhooks WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That webhook no longer exists".to_string())
}

fn target_from_row(row: &sqlx::sqlite::SqliteRow) -> Target {
    Target {
        id: row.get("id"),
        url: row.get("url"),
        secret: row.get("secret"),
        enabled: row.get("enabled"),
        include_summary: row.get("include_summary"),
    }
}

/// The webhooks that are switched on.
pub async fn enabled_targets(pool: &SqlitePool) -> Result<Vec<Target>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, url, secret, enabled, include_summary FROM webhooks WHERE enabled = 1",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(target_from_row).collect())
}

/// One webhook, switched on or not (for a test delivery).
pub async fn target(pool: &SqlitePool, id: &str) -> Result<Target, String> {
    sqlx::query("SELECT id, url, secret, enabled, include_summary FROM webhooks WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(target_from_row)
        .ok_or_else(|| "That webhook no longer exists".to_string())
}

pub async fn record_attempt(pool: &SqlitePool, id: &str, status: &str) {
    let saved =
        sqlx::query("UPDATE webhooks SET last_status = ?, last_attempt_at = ? WHERE id = ?")
            .bind(status)
            .bind(Utc::now().to_rfc3339())
            .bind(id)
            .execute(pool)
            .await;
    if let Err(e) = saved {
        log::warn!("Couldn't record a webhook delivery: {}", e);
    }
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

    #[tokio::test]
    async fn none_exist_until_one_is_added() {
        let pool = test_pool().await;
        assert!(list(&pool).await.unwrap().is_empty());
        assert!(enabled_targets(&pool).await.unwrap().is_empty());

        assert!(add(&pool, "http://example.com/x", false).await.is_err());
        let (hook, secret) = add(&pool, " https://example.com/hook ", false)
            .await
            .unwrap();
        assert_eq!(hook.url, "https://example.com/hook");
        assert!(hook.enabled && !hook.include_summary);
        assert_eq!(super::secret(&pool, &hook.id).await.unwrap(), secret);
        assert_eq!(enabled_targets(&pool).await.unwrap().len(), 1);

        let off = update(&pool, &hook.id, false, true).await.unwrap();
        assert!(!off.enabled && off.include_summary);
        assert!(enabled_targets(&pool).await.unwrap().is_empty());
        // A test delivery can still reach a webhook that is switched off.
        assert!(target(&pool, &hook.id).await.unwrap().include_summary);

        record_attempt(&pool, &hook.id, "200").await;
        assert_eq!(
            list(&pool).await.unwrap()[0].last_status.as_deref(),
            Some("200")
        );

        remove(&pool, &hook.id).await.unwrap();
        assert!(list(&pool).await.unwrap().is_empty());
        assert!(update(&pool, &hook.id, true, false).await.is_err());
        assert!(super::secret(&pool, &hook.id).await.is_err());
    }

    #[tokio::test]
    async fn there_is_a_limit() {
        let pool = test_pool().await;
        for i in 0..MAX_WEBHOOKS {
            add(&pool, &format!("https://example.com/{i}"), false)
                .await
                .unwrap();
        }
        assert!(add(&pool, "https://example.com/more", false).await.is_err());
    }
}

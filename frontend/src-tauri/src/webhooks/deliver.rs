//! Sending webhook deliveries.

use std::time::Duration;

use chrono::Utc;
use serde_json::Value;
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use super::rules::{
    check_url, is_local, ping_payload, signature_header, summary_payload, MeetingInfo,
};
use super::store::{self, Target};

const TIMEOUT: Duration = Duration::from_secs(10);
/// Waits before the second and third tries of a summary delivery.
const RETRY_WAITS: [Duration; 2] = [Duration::from_secs(5), Duration::from_secs(30)];

/// `local` is for an address on this computer: such a request must never go
/// through a proxy, which would hand the content to another machine.
fn client(local: bool) -> Result<reqwest::Client, String> {
    let builder = if local {
        reqwest::Client::builder().no_proxy()
    } else {
        reqwest::Client::builder()
    };
    builder
        .timeout(TIMEOUT)
        // A redirect could send the content to an address the user never entered.
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("Swaraloka/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Couldn't prepare the request: {}", e))
}

/// Sends one delivery once. Returns the HTTP status, or why nothing came back.
/// Error text never includes the address's query or the body.
async fn send_once(
    target: &Target,
    event: &str,
    delivery_id: &str,
    body: &str,
) -> Result<u16, String> {
    // Checked again here, in case the stored address was changed outside the app.
    let url = check_url(&target.url)?;
    let client = client(is_local(&url))?;
    let timestamp = Utc::now().timestamp();
    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("X-Swaraloka-Event", event)
        .header("X-Swaraloka-Delivery", delivery_id)
        .header(
            "X-Swaraloka-Signature",
            signature_header(&target.secret, timestamp, body),
        )
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "No response in time".to_string()
            } else if e.is_connect() {
                "Couldn't connect".to_string()
            } else {
                "The request failed".to_string()
            }
        })?;
    Ok(response.status().as_u16())
}

fn status_text(outcome: &Result<u16, String>) -> String {
    match outcome {
        Ok(code) => code.to_string(),
        Err(reason) => reason.clone(),
    }
}

fn delivered(outcome: &Result<u16, String>) -> bool {
    matches!(outcome, Ok(code) if (200..300).contains(code))
}

/// Whether trying again could help: no answer, a busy server, or a server error.
fn worth_retrying(outcome: &Result<u16, String>) -> bool {
    match outcome {
        Ok(code) => *code == 408 || *code == 429 || *code >= 500,
        Err(_) => true,
    }
}

async fn send_with_retries(
    pool: &SqlitePool,
    target: &Target,
    event: &str,
    payload: Value,
    waits: &[Duration],
) {
    let delivery_id = payload["id"].as_str().unwrap_or_default().to_string();
    let body = payload.to_string();
    let mut outcome = send_once(target, event, &delivery_id, &body).await;
    for wait in waits {
        if delivered(&outcome) || !worth_retrying(&outcome) {
            break;
        }
        tokio::time::sleep(*wait).await;
        // The user may have deleted, switched off or changed the webhook while we waited.
        match store::target(pool, &target.id).await {
            Ok(now)
                if now.enabled
                    && now.url == target.url
                    && now.include_summary == target.include_summary => {}
            _ => return,
        }
        outcome = send_once(target, event, &delivery_id, &body).await;
    }
    if !delivered(&outcome) {
        log::warn!(
            "Webhook {} was not delivered: {}",
            target.id,
            status_text(&outcome)
        );
    }
    store::record_attempt(pool, &target.id, &status_text(&outcome)).await;
}

/// Tells every switched-on webhook that a meeting's summary is ready.
/// Returns at once; deliveries run in the background and never fail the summary.
pub fn summary_completed(pool: SqlitePool, meeting_id: String, summary_markdown: String) {
    tokio::spawn(async move {
        deliver_summary(&pool, &meeting_id, &summary_markdown, &RETRY_WAITS).await;
    });
}

pub(crate) async fn deliver_summary(
    pool: &SqlitePool,
    meeting_id: &str,
    summary_markdown: &str,
    waits: &[Duration],
) {
    let targets = match store::enabled_targets(pool).await {
        Ok(targets) if !targets.is_empty() => targets,
        Ok(_) => return,
        Err(e) => {
            log::warn!("Couldn't load webhooks: {}", e);
            return;
        }
    };
    let meeting = sqlx::query(
        "SELECT title, CAST(created_at AS TEXT) AS created_at FROM meetings WHERE id = ?",
    )
    .bind(meeting_id)
    .fetch_optional(pool)
    .await;
    let Ok(Some(meeting)) = meeting else { return };
    let (title, created_at): (String, String) = (meeting.get("title"), meeting.get("created_at"));
    let info = MeetingInfo {
        id: meeting_id,
        title: &title,
        created_at: &created_at,
    };

    let sends = targets.iter().map(|target| {
        let payload = summary_payload(
            &Uuid::new_v4().to_string(),
            &Utc::now().to_rfc3339(),
            &info,
            target.include_summary.then_some(summary_markdown),
        );
        send_with_retries(pool, target, "summary.completed", payload, waits)
    });
    futures_util::future::join_all(sends).await;
}

/// Sends a test delivery with no meeting content. Returns the HTTP status.
pub async fn send_test(pool: &SqlitePool, id: &str) -> Result<u16, String> {
    let target = store::target(pool, id).await?;
    let delivery_id = Uuid::new_v4().to_string();
    let body = ping_payload(&delivery_id, &Utc::now().to_rfc3339()).to_string();
    let outcome = send_once(&target, "ping", &delivery_id, &body).await;
    store::record_attempt(pool, &target.id, &status_text(&outcome)).await;
    match outcome {
        Ok(code) if (200..300).contains(&code) => Ok(code),
        Ok(code) => Err(format!("The server answered {}", code)),
        Err(reason) => Err(reason),
    }
}

//! Google Calendar, Drive (Docs) and Sheets.

use serde::Deserialize;
use serde_json::{json, Value};

use super::{api_error, CalendarEvent, Provider, Sent};

pub const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
/// Read calendars; create and open only the files Swaraloka makes (not the rest of Drive).
pub const SCOPES: &str = "openid email https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.file";

const MAX_PAGES: usize = 10;
/// Google Sheets allows 10 million cells; stay far below and keep requests small.
pub const MAX_SHEET_ROWS: usize = 20_000;

pub async fn email(client: &reqwest::Client, token: &str) -> Result<Option<String>, String> {
    let body: Value = get_json(
        client,
        token,
        "https://openidconnect.googleapis.com/v1/userinfo",
    )
    .await?;
    Ok(body["email"].as_str().map(str::to_string))
}

async fn get_json(client: &reqwest::Client, token: &str, url: &str) -> Result<Value, String> {
    let response = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Google: {}", e))?;
    if !response.status().is_success() {
        return Err(api_error("Google", response).await);
    }
    response.json().await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct EventTime {
    #[serde(rename = "dateTime")]
    date_time: Option<String>,
    date: Option<String>,
}

#[derive(Deserialize)]
struct Event {
    id: String,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    status: Option<String>,
    start: Option<EventTime>,
    end: Option<EventTime>,
    #[serde(rename = "htmlLink", default)]
    html_link: Option<String>,
    #[serde(default)]
    location: Option<String>,
}

/// Turns one page of `events.list` into calendar events, skipping cancelled ones.
pub fn parse_events(page: &Value) -> Vec<CalendarEvent> {
    let Some(items) = page["items"].as_array() else {
        return vec![];
    };
    items
        .iter()
        .filter_map(|item| serde_json::from_value::<Event>(item.clone()).ok())
        .filter(|e| e.status.as_deref() != Some("cancelled"))
        .filter_map(|e| {
            let start = e.start?;
            let end = e.end?;
            let all_day = start.date_time.is_none();
            Some(CalendarEvent {
                provider: Provider::Google,
                id: e.id,
                title: e.summary.unwrap_or_default(),
                start: start.date_time.or(start.date)?,
                end: end.date_time.or(end.date)?,
                all_day,
                location: e.location.filter(|l| !l.is_empty()),
                url: e.html_link,
            })
        })
        .collect()
}

/// Events on the primary calendar between two RFC 3339 times.
pub async fn list_events(
    client: &reqwest::Client,
    token: &str,
    start: &str,
    end: &str,
) -> Result<Vec<CalendarEvent>, String> {
    let mut events = vec![];
    let mut page_token: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let mut url =
            url::Url::parse("https://www.googleapis.com/calendar/v3/calendars/primary/events")
                .map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("timeMin", start)
            .append_pair("timeMax", end)
            .append_pair("singleEvents", "true")
            .append_pair("orderBy", "startTime")
            .append_pair("maxResults", "250");
        if let Some(t) = &page_token {
            url.query_pairs_mut().append_pair("pageToken", t);
        }
        let page = get_json(client, token, url.as_str()).await?;
        events.extend(parse_events(&page));
        page_token = page["nextPageToken"].as_str().map(str::to_string);
        if page_token.is_none() {
            break;
        }
    }
    Ok(events)
}

/// A `multipart/related` body for a Drive upload: JSON metadata, then the file.
pub fn multipart_related(metadata: &Value, content_type: &str, content: &str) -> (String, String) {
    let boundary = format!("swaraloka-{}", super::oauth::random_state());
    let body = format!(
        "--{b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{b}\r\nContent-Type: {ct}\r\n\r\n{content}\r\n--{b}--\r\n",
        b = boundary,
        meta = metadata,
        ct = content_type,
        content = content
    );
    (format!("multipart/related; boundary={}", boundary), body)
}

/// Uploads HTML that Drive converts into a Google Doc.
pub async fn create_doc(
    client: &reqwest::Client,
    token: &str,
    title: &str,
    html: &str,
) -> Result<Sent, String> {
    let metadata = json!({ "name": title, "mimeType": "application/vnd.google-apps.document" });
    let (content_type, body) = multipart_related(&metadata, "text/html; charset=UTF-8", html);
    let response = client
        .post("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink")
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_TYPE, content_type)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Google Drive: {}", e))?;
    if !response.status().is_success() {
        return Err(api_error("Google Drive", response).await);
    }
    let file: Value = response.json().await.map_err(|e| e.to_string())?;
    Ok(Sent {
        url: file["webViewLink"].as_str().map(str::to_string),
    })
}

/// A new spreadsheet with one sheet holding `rows`; the first row is the header.
pub fn spreadsheet_body(title: &str, sheet: &str, rows: &[Vec<String>]) -> Value {
    let row_data: Vec<Value> = rows
        .iter()
        .take(MAX_SHEET_ROWS)
        .map(|row| {
            json!({ "values": row.iter().map(|cell| json!({ "userEnteredValue": { "stringValue": cell } })).collect::<Vec<_>>() })
        })
        .collect();
    json!({
        "properties": { "title": title },
        "sheets": [{
            "properties": { "title": sheet, "gridProperties": { "frozenRowCount": 1 } },
            "data": [{ "startRow": 0, "startColumn": 0, "rowData": row_data }]
        }]
    })
}

pub async fn create_sheet(
    client: &reqwest::Client,
    token: &str,
    title: &str,
    sheet: &str,
    rows: &[Vec<String>],
) -> Result<Sent, String> {
    let response = client
        .post("https://sheets.googleapis.com/v4/spreadsheets?fields=spreadsheetUrl")
        .bearer_auth(token)
        .json(&spreadsheet_body(title, sheet, rows))
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Google Sheets: {}", e))?;
    if !response.status().is_success() {
        return Err(api_error("Google Sheets", response).await);
    }
    let created: Value = response.json().await.map_err(|e| e.to_string())?;
    Ok(Sent {
        url: created["spreadsheetUrl"].as_str().map(str::to_string),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_keep_timed_and_all_day_entries() {
        let page = json!({ "items": [
            { "id": "1", "summary": "Standup", "status": "confirmed",
              "start": { "dateTime": "2026-12-10T09:00:00+08:00" }, "end": { "dateTime": "2026-12-10T09:15:00+08:00" },
              "htmlLink": "https://www.google.com/calendar/event?eid=1" },
            { "id": "2", "summary": "Holiday", "start": { "date": "2026-12-25" }, "end": { "date": "2026-12-26" } },
            { "id": "3", "summary": "Gone", "status": "cancelled",
              "start": { "dateTime": "2026-12-10T10:00:00Z" }, "end": { "dateTime": "2026-12-10T11:00:00Z" } },
            { "id": "4" }
        ]});
        let events = parse_events(&page);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].title, "Standup");
        assert!(!events[0].all_day);
        assert_eq!(events[0].start, "2026-12-10T09:00:00+08:00");
        assert!(events[1].all_day);
        assert_eq!(events[1].start, "2026-12-25");
        assert!(parse_events(&json!({})).is_empty());
    }

    #[test]
    fn uploads_are_multipart_related() {
        let (ct, body) = multipart_related(&json!({ "name": "A" }), "text/html", "<p>x</p>");
        let boundary = ct.strip_prefix("multipart/related; boundary=").unwrap();
        assert!(body.starts_with(&format!("--{}\r\n", boundary)));
        assert!(body.contains("{\"name\":\"A\"}"));
        assert!(body.contains("Content-Type: text/html\r\n\r\n<p>x</p>"));
        assert!(body.ends_with(&format!("--{}--\r\n", boundary)));
    }

    #[test]
    fn sheets_hold_rows_as_text() {
        let rows = vec![
            vec!["Time".to_string(), "Text".to_string()],
            vec!["00:01".into(), "=SUM(A1)".into()],
        ];
        let body = spreadsheet_body("Sync", "Transcript", &rows);
        let data = &body["sheets"][0]["data"][0]["rowData"];
        assert_eq!(data.as_array().unwrap().len(), 2);
        // Text that looks like a formula stays text.
        assert_eq!(
            data[1]["values"][1]["userEnteredValue"]["stringValue"],
            "=SUM(A1)"
        );
        assert_eq!(body["properties"]["title"], "Sync");
    }
}

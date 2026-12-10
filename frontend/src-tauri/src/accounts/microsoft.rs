//! Outlook calendar through Microsoft Graph, for work, school and personal accounts.

use chrono::NaiveDateTime;
use serde_json::Value;

use super::{api_error, CalendarEvent, Provider};

/// `common` accepts both work or school accounts and personal Microsoft accounts.
pub const AUTH_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
pub const TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
/// Read calendars only: no access to mail, contacts or files.
pub const SCOPES: &str = "openid email offline_access User.Read Calendars.Read";

const GRAPH: &str = "https://graph.microsoft.com/v1.0";
const MAX_PAGES: usize = 10;

async fn get_json(client: &reqwest::Client, token: &str, url: &str) -> Result<Value, String> {
    let response = client
        .get(url)
        .bearer_auth(token)
        .header("Prefer", "outlook.timezone=\"UTC\"")
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Microsoft: {}", e))?;
    if !response.status().is_success() {
        return Err(api_error("Microsoft", response).await);
    }
    response.json().await.map_err(|e| e.to_string())
}

pub async fn email(client: &reqwest::Client, token: &str) -> Result<Option<String>, String> {
    let me = get_json(
        client,
        token,
        &format!("{}/me?$select=mail,userPrincipalName", GRAPH),
    )
    .await?;
    Ok(me["mail"]
        .as_str()
        .or_else(|| me["userPrincipalName"].as_str())
        .map(str::to_string))
}

/// Graph gives UTC times without a zone and with 7 decimals ("2026-12-10T09:00:00.0000000");
/// this makes them RFC 3339 that every browser parses.
pub fn utc_time(value: &str) -> Option<String> {
    let parsed = NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f").ok()?;
    Some(
        parsed
            .and_utc()
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    )
}

/// Turns one page of `calendarView` into calendar events, skipping cancelled ones.
pub fn parse_events(page: &Value) -> Vec<CalendarEvent> {
    let Some(items) = page["value"].as_array() else {
        return vec![];
    };
    items
        .iter()
        .filter(|item| !item["isCancelled"].as_bool().unwrap_or(false))
        .filter_map(|item| {
            Some(CalendarEvent {
                provider: Provider::Microsoft,
                id: item["id"].as_str()?.to_string(),
                title: item["subject"].as_str().unwrap_or_default().to_string(),
                start: utc_time(item["start"]["dateTime"].as_str()?)?,
                end: utc_time(item["end"]["dateTime"].as_str()?)?,
                all_day: item["isAllDay"].as_bool().unwrap_or(false),
                location: item["location"]["displayName"]
                    .as_str()
                    .filter(|l| !l.is_empty())
                    .map(str::to_string),
                url: item["webLink"].as_str().map(str::to_string),
            })
        })
        .collect()
}

pub async fn list_events(
    client: &reqwest::Client,
    token: &str,
    start: &str,
    end: &str,
) -> Result<Vec<CalendarEvent>, String> {
    let mut url =
        url::Url::parse(&format!("{}/me/calendarView", GRAPH)).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("startDateTime", start)
        .append_pair("endDateTime", end)
        .append_pair(
            "$select",
            "subject,start,end,isAllDay,isCancelled,webLink,location",
        )
        .append_pair("$orderby", "start/dateTime")
        .append_pair("$top", "250");
    let mut next = Some(url.to_string());
    let mut events = vec![];
    for _ in 0..MAX_PAGES {
        let Some(page_url) = next.take() else { break };
        // Only follow links back to Graph.
        if !page_url.starts_with(GRAPH) {
            break;
        }
        let page = get_json(client, token, &page_url).await?;
        events.extend(parse_events(&page));
        next = page["@odata.nextLink"].as_str().map(str::to_string);
    }
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn graph_times_become_rfc3339() {
        assert_eq!(
            utc_time("2026-12-10T09:00:00.0000000").as_deref(),
            Some("2026-12-10T09:00:00Z")
        );
        assert_eq!(
            utc_time("2026-12-10T09:00:00").as_deref(),
            Some("2026-12-10T09:00:00Z")
        );
        assert_eq!(utc_time("tomorrow"), None);
    }

    #[test]
    fn events_skip_cancelled_ones() {
        let page = json!({ "value": [
            { "id": "a", "subject": "Planning", "isAllDay": false, "isCancelled": false,
              "start": { "dateTime": "2026-12-10T01:00:00.0000000", "timeZone": "UTC" },
              "end": { "dateTime": "2026-12-10T02:00:00.0000000", "timeZone": "UTC" },
              "location": { "displayName": "Room 4" }, "webLink": "https://outlook.office365.com/owa/?itemid=a" },
            { "id": "b", "subject": "Off", "isAllDay": true,
              "start": { "dateTime": "2026-12-24T16:00:00.0000000" }, "end": { "dateTime": "2026-12-25T16:00:00.0000000" },
              "location": { "displayName": "" } },
            { "id": "c", "subject": "Dropped", "isCancelled": true,
              "start": { "dateTime": "2026-12-10T01:00:00" }, "end": { "dateTime": "2026-12-10T02:00:00" } }
        ]});
        let events = parse_events(&page);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].start, "2026-12-10T01:00:00Z");
        assert_eq!(events[0].location.as_deref(), Some("Room 4"));
        assert!(events[1].all_day);
        assert_eq!(events[1].location, None);
    }
}

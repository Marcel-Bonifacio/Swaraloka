//! Google and Microsoft accounts: sign-in, calendar events, and sending a meeting to
//! Google Docs or Google Sheets.
//!
//! Nothing here runs until the user connects an account in Settings > Accounts. Each
//! user brings their own app registration (Google OAuth client, Microsoft app), or a
//! build can include defaults through the SWARALOKA_GOOGLE_CLIENT_ID,
//! SWARALOKA_GOOGLE_CLIENT_SECRET and SWARALOKA_MICROSOFT_CLIENT_ID environment
//! variables at compile time. Tokens stay in the system credential store (`store.rs`).

pub mod google;
pub mod microsoft;
pub mod oauth;
pub mod store;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex as StdMutex};
use std::time::{Duration, Instant};

use log::{info, warn};
use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, Mutex};

use oauth::{Callback, TokenFailure};
use store::Saved;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
    Microsoft,
}

impl Provider {
    pub const ALL: [Provider; 2] = [Provider::Google, Provider::Microsoft];

    pub fn key(self) -> &'static str {
        match self {
            Provider::Google => "google",
            Provider::Microsoft => "microsoft",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Provider::Google => "Google",
            Provider::Microsoft => "Microsoft",
        }
    }

    fn default_client(self) -> (Option<&'static str>, Option<&'static str>) {
        match self {
            Provider::Google => (
                option_env!("SWARALOKA_GOOGLE_CLIENT_ID"),
                option_env!("SWARALOKA_GOOGLE_CLIENT_SECRET"),
            ),
            Provider::Microsoft => (option_env!("SWARALOKA_MICROSOFT_CLIENT_ID"), None),
        }
    }

    fn token_url(self) -> &'static str {
        match self {
            Provider::Google => google::TOKEN_URL,
            Provider::Microsoft => microsoft::TOKEN_URL,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CalendarEvent {
    pub provider: Provider,
    pub id: String,
    pub title: String,
    /// RFC 3339 time, or a date ("2026-12-25") for Google all-day events.
    pub start: String,
    /// Exclusive end, in the same form as `start`.
    pub end: String,
    pub all_day: bool,
    pub location: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Sent {
    /// Where the new document opens, when the service says.
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountStatus {
    pub provider: Provider,
    pub connected: bool,
    pub email: Option<String>,
    /// An app registration is set (entered by the user or built in).
    pub has_client: bool,
    /// The registration was entered by the user, not built in.
    pub custom_client: bool,
    pub client_id: Option<String>,
}

/// Turns an error response from a Google or Microsoft API into a short message.
pub async fn api_error(service: &str, response: reqwest::Response) -> String {
    let status = response.status();
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    let detail = body["error"]["message"]
        .as_str()
        .or_else(|| body["error_description"].as_str())
        .unwrap_or("");
    match status.as_u16() {
        401 => format!(
            "{} asked to sign in again. Reconnect in Settings > Accounts.",
            service
        ),
        403 if detail.is_empty() => format!("{} refused the request.", service),
        _ if detail.is_empty() => format!("{} answered with an error ({}).", service, status),
        _ => format!("{}: {}", service, detail),
    }
}

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default()
});

/// Access tokens live only in memory, with the time they expire.
static ACCESS: LazyLock<Mutex<HashMap<Provider, (String, Instant)>>> =
    LazyLock::new(Default::default);
/// Sign-ins waiting for the browser, so they can be cancelled. The number tells attempts
/// apart, so a finished attempt never removes a newer one.
static PENDING: LazyLock<StdMutex<HashMap<Provider, (u64, oneshot::Sender<()>)>>> =
    LazyLock::new(Default::default);
static ATTEMPT: AtomicU64 = AtomicU64::new(0);
/// Held while the stored account is read, changed and written back, so a refresh in flight
/// can't bring back an account that was just disconnected.
static STORE: LazyLock<Mutex<()>> = LazyLock::new(Default::default);

async fn load(provider: Provider) -> Result<Saved, String> {
    tokio::task::spawn_blocking(move || store::load(provider))
        .await
        .map_err(|e| e.to_string())?
}

async fn save(provider: Provider, saved: Saved) -> Result<(), String> {
    tokio::task::spawn_blocking(move || store::save(provider, &saved))
        .await
        .map_err(|e| e.to_string())?
}

/// The client id and secret to use: the user's, else the built-in one.
fn client_for(provider: Provider, saved: &Saved) -> Option<(String, Option<String>)> {
    if let Some(id) = saved.client_id.clone().filter(|id| !id.is_empty()) {
        return Some((id, saved.client_secret.clone().filter(|s| !s.is_empty())));
    }
    let (id, secret) = provider.default_client();
    id.filter(|id| !id.is_empty())
        .map(|id| (id.to_string(), secret.map(str::to_string)))
}

fn status_of(provider: Provider, saved: &Saved) -> AccountStatus {
    AccountStatus {
        provider,
        connected: saved.refresh_token.is_some(),
        email: saved.email.clone(),
        has_client: client_for(provider, saved).is_some(),
        custom_client: saved.client_id.as_deref().is_some_and(|id| !id.is_empty()),
        client_id: saved.client_id.clone(),
    }
}

async fn remember_access(provider: Provider, token: &str, expires_in: Option<u64>) {
    let expires =
        Instant::now() + Duration::from_secs(expires_in.unwrap_or(3600).saturating_sub(60));
    ACCESS
        .lock()
        .await
        .insert(provider, (token.to_string(), expires));
}

/// A valid access token, refreshed when needed.
async fn access_token(provider: Provider) -> Result<String, String> {
    if let Some((token, expires)) = ACCESS.lock().await.get(&provider) {
        if Instant::now() < *expires {
            return Ok(token.clone());
        }
    }
    let _store = STORE.lock().await;
    // Another call may have refreshed while this one waited.
    if let Some((token, expires)) = ACCESS.lock().await.get(&provider) {
        if Instant::now() < *expires {
            return Ok(token.clone());
        }
    }
    let mut saved = load(provider).await?;
    let not_connected = || {
        format!(
            "Connect your {} account in Settings > Accounts.",
            provider.name()
        )
    };
    let refresh = saved.refresh_token.clone().ok_or_else(not_connected)?;
    let (client_id, secret) = client_for(provider, &saved).ok_or_else(not_connected)?;
    let mut form = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.as_str()),
        ("client_id", client_id.as_str()),
    ];
    if let Some(secret) = secret.as_deref() {
        form.push(("client_secret", secret));
    }
    match oauth::token_request(&HTTP, provider.token_url(), &form).await {
        Ok(tokens) => {
            remember_access(provider, &tokens.access_token, tokens.expires_in).await;
            // Microsoft hands out a new refresh token each time.
            if let Some(new_refresh) = tokens.refresh_token.filter(|t| *t != refresh) {
                saved.refresh_token = Some(new_refresh);
                save(provider, saved).await?;
            }
            Ok(tokens.access_token)
        }
        Err(TokenFailure::SignInAgain) => {
            warn!("{} sign-in expired; clearing it", provider.key());
            saved.refresh_token = None;
            saved.email = None;
            save(provider, saved).await?;
            Err(format!(
                "Your {} sign-in has expired. Connect again in Settings > Accounts.",
                provider.name()
            ))
        }
        Err(TokenFailure::Other(message)) => Err(message),
    }
}

// -------------------------------------------------------------------------------------------
// Commands: accounts

#[tauri::command]
pub async fn api_accounts_status() -> Result<Vec<AccountStatus>, String> {
    let mut out = vec![];
    for provider in Provider::ALL {
        out.push(status_of(provider, &load(provider).await?));
    }
    Ok(out)
}

/// Saves the app registration to use. An empty id goes back to the built-in one.
/// Changing it signs the account out, since tokens belong to one registration.
#[tauri::command]
pub async fn api_accounts_set_client(
    provider: Provider,
    client_id: String,
    client_secret: Option<String>,
) -> Result<AccountStatus, String> {
    let client_id = client_id.trim().to_string();
    let client_secret = client_secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if client_id.len() > 200 || client_secret.as_deref().is_some_and(|s| s.len() > 200) {
        return Err("That doesn't look like a client ID.".to_string());
    }
    if client_id
        .chars()
        .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("A client ID has no spaces.".to_string());
    }
    let _store = STORE.lock().await;
    let mut saved = load(provider).await?;
    let new_id = Some(client_id).filter(|id| !id.is_empty());
    let same_id = new_id == saved.client_id;
    if !same_id {
        saved.refresh_token = None;
        saved.email = None;
        ACCESS.lock().await.remove(&provider);
    }
    // A blank secret for the same client keeps the saved one.
    saved.client_secret = match (&new_id, client_secret) {
        (None, _) => None,
        (Some(_), Some(secret)) => Some(secret),
        (Some(_), None) if same_id => saved.client_secret.take(),
        (Some(_), None) => None,
    };
    saved.client_id = new_id;
    save(provider, saved.clone()).await?;
    Ok(status_of(provider, &saved))
}

/// Opens the browser to sign in and waits (up to 5 minutes) for it to come back.
#[tauri::command]
pub async fn api_accounts_connect(provider: Provider) -> Result<AccountStatus, String> {
    let (client_id, secret) = client_for(provider, &load(provider).await?)
        .ok_or_else(|| format!("Add your {} app registration first.", provider.name()))?;

    let loopback = oauth::Loopback::bind().await?;
    // Google wants the loopback IP; Microsoft registrations use http://localhost (any port).
    let redirect = match provider {
        Provider::Google => format!("http://127.0.0.1:{}", loopback.port),
        Provider::Microsoft => format!("http://localhost:{}", loopback.port),
    };
    let pkce = oauth::pkce();
    let state = oauth::random_state();
    let mut auth = url::Url::parse(match provider {
        Provider::Google => google::AUTH_URL,
        Provider::Microsoft => microsoft::AUTH_URL,
    })
    .map_err(|e| e.to_string())?;
    auth.query_pairs_mut()
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("response_type", "code")
        .append_pair(
            "scope",
            match provider {
                Provider::Google => google::SCOPES,
                Provider::Microsoft => microsoft::SCOPES,
            },
        )
        .append_pair("state", &state)
        .append_pair("code_challenge", &pkce.challenge)
        .append_pair("code_challenge_method", "S256");
    match provider {
        // A refresh token on every sign-in, so reconnecting always works.
        Provider::Google => auth
            .query_pairs_mut()
            .append_pair("access_type", "offline")
            .append_pair("prompt", "consent"),
        Provider::Microsoft => auth
            .query_pairs_mut()
            .append_pair("prompt", "select_account"),
    };

    let (cancel_tx, cancel_rx) = oneshot::channel();
    let attempt = ATTEMPT.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut pending) = PENDING.lock() {
        // A second Connect replaces (and so cancels) the first.
        pending.insert(provider, (attempt, cancel_tx));
    }
    open::that_detached(auth.as_str()).map_err(|e| format!("Couldn't open the browser: {}", e))?;
    info!("{} sign-in started", provider.key());
    let result = loopback.wait(&state, cancel_rx).await;
    if let Ok(mut pending) = PENDING.lock() {
        if pending.get(&provider).is_some_and(|(id, _)| *id == attempt) {
            pending.remove(&provider);
        }
    }
    let code = match result? {
        Callback::Code(code) => code,
        Callback::Denied(error) if error == "access_denied" => {
            return Err("Sign-in was cancelled in the browser.".to_string())
        }
        Callback::Denied(error) => {
            return Err(format!(
                "{} refused the sign-in ({}).",
                provider.name(),
                error
            ))
        }
    };

    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("client_id", client_id.as_str()),
        ("code_verifier", pkce.verifier.as_str()),
    ];
    if let Some(secret) = secret.as_deref() {
        form.push(("client_secret", secret));
    }
    let tokens = oauth::token_request(&HTTP, provider.token_url(), &form)
        .await
        .map_err(|failure| match failure {
            TokenFailure::SignInAgain => "The sign-in code expired. Try again.".to_string(),
            TokenFailure::Other(message) => message,
        })?;
    let refresh = tokens.refresh_token.clone().ok_or_else(|| {
        format!(
            "{} didn't allow offline access. Try again.",
            provider.name()
        )
    })?;
    let email = match provider {
        Provider::Google => google::email(&HTTP, &tokens.access_token).await,
        Provider::Microsoft => microsoft::email(&HTTP, &tokens.access_token).await,
    }
    .unwrap_or(None);
    let _store = STORE.lock().await;
    let mut saved = load(provider).await?;
    if client_for(provider, &saved).map(|(id, _)| id) != Some(client_id) {
        return Err("The app registration changed during sign-in. Try again.".to_string());
    }
    remember_access(provider, &tokens.access_token, tokens.expires_in).await;
    saved.refresh_token = Some(refresh);
    saved.email = email;
    save(provider, saved.clone()).await?;
    info!("{} account connected", provider.key());
    Ok(status_of(provider, &saved))
}

#[tauri::command]
pub async fn api_accounts_cancel_connect(provider: Provider) -> Result<(), String> {
    if let Ok(mut pending) = PENDING.lock() {
        if let Some((_, cancel)) = pending.remove(&provider) {
            let _ = cancel.send(());
        }
    }
    Ok(())
}

/// Signs out: forgets the tokens (and asks Google to revoke them). The app registration stays.
#[tauri::command]
pub async fn api_accounts_disconnect(provider: Provider) -> Result<AccountStatus, String> {
    let _store = STORE.lock().await;
    let mut saved = load(provider).await?;
    if let (Provider::Google, Some(refresh)) = (provider, saved.refresh_token.as_deref()) {
        // Best effort: the local sign-out happens even if this fails.
        let _ = HTTP
            .post(google::REVOKE_URL)
            .form(&[("token", refresh)])
            .send()
            .await;
    }
    saved.refresh_token = None;
    saved.email = None;
    ACCESS.lock().await.remove(&provider);
    save(provider, saved.clone()).await?;
    info!("{} account disconnected", provider.key());
    Ok(status_of(provider, &saved))
}

// -------------------------------------------------------------------------------------------
// Commands: calendar

#[derive(Debug, Serialize)]
pub struct CalendarProblem {
    pub provider: Provider,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct CalendarEvents {
    pub events: Vec<CalendarEvent>,
    /// Accounts whose events couldn't be read; the others are still returned.
    pub problems: Vec<CalendarProblem>,
}

fn check_time(value: &str) -> Result<(), String> {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|_| ())
        .map_err(|_| "Use RFC 3339 times.".to_string())
}

/// Events from every connected account between two RFC 3339 times (at most 100 days).
#[tauri::command]
pub async fn api_calendar_events(start: String, end: String) -> Result<CalendarEvents, String> {
    check_time(&start)?;
    check_time(&end)?;
    let span = chrono::DateTime::parse_from_rfc3339(&end).unwrap()
        - chrono::DateTime::parse_from_rfc3339(&start).unwrap();
    if span < chrono::Duration::zero() || span > chrono::Duration::days(100) {
        return Err("Ask for up to 100 days of events.".to_string());
    }
    let mut events = vec![];
    let mut problems = vec![];
    for provider in Provider::ALL {
        match load(provider).await {
            Ok(saved) if saved.refresh_token.is_none() => continue,
            Ok(_) => {}
            Err(message) => {
                problems.push(CalendarProblem { provider, message });
                continue;
            }
        }
        let result = match access_token(provider).await {
            Ok(token) => match provider {
                Provider::Google => google::list_events(&HTTP, &token, &start, &end).await,
                Provider::Microsoft => microsoft::list_events(&HTTP, &token, &start, &end).await,
            },
            Err(e) => Err(e),
        };
        match result {
            Ok(list) => events.extend(list),
            Err(message) => {
                warn!("Couldn't read {} calendar events", provider.key());
                problems.push(CalendarProblem { provider, message });
            }
        }
    }
    Ok(CalendarEvents { events, problems })
}

// -------------------------------------------------------------------------------------------
// Commands: sending a meeting

const MAX_TITLE: usize = 200;
const MAX_HTML_BYTES: usize = 5 * 1024 * 1024;

fn clean_title(title: &str) -> String {
    let title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITLE)
        .collect();
    let title = title.trim();
    if title.is_empty() {
        "Meeting".to_string()
    } else {
        title.to_string()
    }
}

fn check_html(html: &str) -> Result<(), String> {
    if html.len() > MAX_HTML_BYTES {
        return Err(
            "This meeting is too long to send. Leave out the transcript and try again.".to_string(),
        );
    }
    Ok(())
}

/// A new Google Doc (in the user's Drive) made from the meeting's HTML.
#[tauri::command]
pub async fn api_send_to_google_doc(title: String, html: String) -> Result<Sent, String> {
    check_html(&html)?;
    let token = access_token(Provider::Google).await?;
    let sent = google::create_doc(&HTTP, &token, &clean_title(&title), &html).await?;
    info!("Sent a meeting to Google Docs");
    Ok(sent)
}

/// A new Google Sheet with the rows; the first row is the header.
#[tauri::command]
pub async fn api_send_to_google_sheet(
    title: String,
    sheet: String,
    rows: Vec<Vec<String>>,
) -> Result<Sent, String> {
    if rows.len() > google::MAX_SHEET_ROWS {
        return Err(format!(
            "Sheets from Swaraloka hold up to {} rows.",
            google::MAX_SHEET_ROWS
        ));
    }
    if rows.iter().flatten().map(String::len).sum::<usize>() > MAX_HTML_BYTES {
        return Err("This meeting is too long to send.".to_string());
    }
    let token = access_token(Provider::Google).await?;
    let sheet = clean_title(&sheet);
    let sent = google::create_sheet(&HTTP, &token, &clean_title(&title), &sheet, &rows).await?;
    info!("Sent a meeting to Google Sheets");
    Ok(sent)
}

/// Hosts that `api_open_web_link` opens: the pages these services link to.
const WEB_LINK_HOSTS: &[&str] = &[
    "docs.google.com",
    "drive.google.com",
    "calendar.google.com",
    "www.google.com",
    "outlook.office.com",
    "outlook.office365.com",
    "outlook.live.com",
];

/// The link to open, if it goes to one of `WEB_LINK_HOSTS`. On www.google.com only
/// calendar pages count, so its redirect pages can't send the user elsewhere.
pub fn allowed_web_link(link: &str) -> Option<url::Url> {
    let u = url::Url::parse(link).ok()?;
    let host = u.host_str()?;
    let ok = u.scheme() == "https"
        && WEB_LINK_HOSTS.contains(&host)
        && u.username().is_empty()
        && u.password().is_none()
        && (host != "www.google.com" || u.path().starts_with("/calendar/"));
    ok.then_some(u)
}

pub fn is_allowed_web_link(link: &str) -> bool {
    allowed_web_link(link).is_some()
}

/// Opens a Google or Outlook link (a new doc or sheet, an event) in the browser.
#[tauri::command]
pub async fn api_open_web_link(url: String) -> Result<(), String> {
    // Open the parsed form: it is exactly what was checked.
    let link =
        allowed_web_link(&url).ok_or_else(|| "That link can't be opened from here.".to_string())?;
    open::that_detached(link.as_str()).map_err(|e| format!("Couldn't open the browser: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_service_links_open() {
        assert!(is_allowed_web_link(
            "https://docs.google.com/document/d/abc/edit"
        ));
        assert!(is_allowed_web_link(
            "https://outlook.office365.com/owa/?ItemID=x"
        ));
        assert!(!is_allowed_web_link(
            "http://docs.google.com/document/d/abc"
        ));
        assert!(!is_allowed_web_link(
            "https://docs.google.com.evil.example/x"
        ));
        assert!(!is_allowed_web_link("https://user@docs.google.com/x"));
        assert!(!is_allowed_web_link("file:///etc/passwd"));
        assert!(!is_allowed_web_link("not a url"));
        assert!(is_allowed_web_link(
            "https://www.google.com/calendar/event?eid=x"
        ));
        assert!(!is_allowed_web_link(
            "https://www.google.com/url?q=https://example.com"
        ));
    }

    #[test]
    fn titles_are_cleaned() {
        assert_eq!(clean_title("  Sync\n"), "Sync");
        assert_eq!(clean_title(""), "Meeting");
        assert_eq!(clean_title(&"x".repeat(500)).len(), MAX_TITLE);
    }

    #[test]
    fn a_built_in_registration_is_used_when_none_is_entered() {
        let saved = Saved {
            client_id: Some("mine".into()),
            client_secret: Some("s".into()),
            ..Default::default()
        };
        assert_eq!(
            client_for(Provider::Google, &saved),
            Some(("mine".into(), Some("s".into())))
        );
        let status = status_of(
            Provider::Microsoft,
            &Saved {
                refresh_token: Some("r".into()),
                ..Default::default()
            },
        );
        assert!(status.connected);
        assert!(!status.custom_client);
    }
}

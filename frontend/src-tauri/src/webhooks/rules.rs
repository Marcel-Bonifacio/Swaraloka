//! The parts of webhooks that touch neither the database nor the network:
//! which addresses are allowed, what a delivery says, and how it is signed.

use std::net::IpAddr;

use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use url::{Host, Url};

pub const MAX_URL_CHARS: usize = 2000;
pub const SECRET_PREFIX: &str = "whsec_";

/// Checks an address a webhook may be sent to.
///
/// Only `https://` is allowed, so the content and signature cannot be read on
/// the way. The one exception is `http://` to this computer itself
/// (`localhost`, `127.0.0.1`, `::1`), for tools running locally.
pub fn check_url(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("Enter an address".to_string());
    }
    if raw.chars().count() > MAX_URL_CHARS {
        return Err(format!(
            "The address can be at most {} characters",
            MAX_URL_CHARS
        ));
    }
    let url = Url::parse(raw).map_err(|_| "That is not a valid address".to_string())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The address can't contain a user name or password".to_string());
    }
    let host = url
        .host()
        .ok_or_else(|| "The address needs a host name".to_string())?;
    match url.scheme() {
        "https" => Ok(url),
        "http" if is_this_computer(&host) => Ok(url),
        "http" => Err("Use an https:// address. http:// is only allowed for localhost".to_string()),
        _ => Err("The address must start with https://".to_string()),
    }
}

/// Whether an address points at this computer itself.
pub fn is_local(url: &Url) -> bool {
    url.host().is_some_and(|host| is_this_computer(&host))
}

fn is_this_computer(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => IpAddr::V4(*ip).is_loopback(),
        Host::Ipv6(ip) => IpAddr::V6(*ip).is_loopback(),
    }
}

/// A new signing secret: 32 random bytes from the operating system, in hex.
pub fn new_secret() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    format!("{}{}", SECRET_PREFIX, to_hex(&bytes))
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

/// The `X-Swaraloka-Signature` value: `t=<unix seconds>,v1=<hex>`, where the
/// hex is HMAC-SHA256 over `<t>.<body>` with the webhook's secret as the key.
/// Signing the time with the body lets a receiver refuse old deliveries.
pub fn signature_header(secret: &str, timestamp: i64, body: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts a key of any length");
    mac.update(timestamp.to_string().as_bytes());
    mac.update(b".");
    mac.update(body.as_bytes());
    format!(
        "t={},v1={}",
        timestamp,
        to_hex(&mac.finalize().into_bytes())
    )
}

pub struct MeetingInfo<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub created_at: &'a str,
}

/// The body sent when a summary is ready. The summary text is left out unless
/// the user turned it on for this webhook.
pub fn summary_payload(
    delivery_id: &str,
    sent_at: &str,
    meeting: &MeetingInfo,
    summary_markdown: Option<&str>,
) -> Value {
    let mut body = json!({
        "event": "summary.completed",
        "id": delivery_id,
        "sent_at": sent_at,
        "meeting": { "id": meeting.id, "title": meeting.title, "created_at": meeting.created_at },
    });
    if let Some(markdown) = summary_markdown {
        body["summary_markdown"] = Value::String(markdown.to_string());
    }
    body
}

/// The body of a test delivery. It carries no meeting content.
pub fn ping_payload(delivery_id: &str, sent_at: &str) -> Value {
    json!({ "event": "ping", "id": delivery_id, "sent_at": sent_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_or_this_computer_is_allowed() {
        for ok in [
            "https://example.com/hook",
            "  https://hooks.example.com:8443/a?b=c ",
            "http://localhost:5678/webhook/x",
            "http://LOCALHOST/x",
            "http://127.0.0.1:3000/",
            "http://127.8.9.1/",
            "http://[::1]:3000/",
            "https://192.168.1.20/hook",
        ] {
            assert!(check_url(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "example.com/hook",
            "http://example.com/hook",
            "http://192.168.1.20/hook",
            "http://localhost.example.com/",
            "http://0.0.0.0/",
            "ftp://example.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:pass@example.com/",
            "https://user@example.com/",
            "https://",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
        assert!(check_url(&format!("https://example.com/{}", "a".repeat(2000))).is_err());
        assert!(is_local(&check_url("http://localhost:5678/x").unwrap()));
        assert!(is_local(&check_url("https://127.0.0.1/x").unwrap()));
        assert!(!is_local(&check_url("https://example.com/x").unwrap()));
    }

    #[test]
    fn signatures_match_a_known_value() {
        // HMAC-SHA256 test case 2 from RFC 4231: key "Jefe", data "what do ya want for nothing?".
        let mut mac = Hmac::<Sha256>::new_from_slice(b"Jefe").unwrap();
        mac.update(b"what do ya want for nothing?");
        assert_eq!(
            to_hex(&mac.finalize().into_bytes()),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // The header signs "<t>.<body>": same as HMAC("Jefe", "1700000000.{}").
        let header = signature_header("Jefe", 1_700_000_000, "{}");
        let mut expected = Hmac::<Sha256>::new_from_slice(b"Jefe").unwrap();
        expected.update(b"1700000000.{}");
        assert_eq!(
            header,
            format!(
                "t=1700000000,v1={}",
                to_hex(&expected.finalize().into_bytes())
            )
        );
        assert_ne!(header, signature_header("Jefe", 1_700_000_001, "{}"));
        assert_ne!(header, signature_header("Jefe", 1_700_000_000, "{ }"));
        assert_ne!(header, signature_header("other", 1_700_000_000, "{}"));
    }

    #[test]
    fn secrets_are_long_and_differ() {
        let (a, b) = (new_secret(), new_secret());
        assert!(a.starts_with(SECRET_PREFIX) && a.len() == SECRET_PREFIX.len() + 64);
        assert!(a[SECRET_PREFIX.len()..]
            .chars()
            .all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn the_summary_is_only_sent_when_asked_for() {
        let meeting = MeetingInfo {
            id: "m1",
            title: "Weekly sync",
            created_at: "2026-12-01T10:00:00Z",
        };
        let plain = summary_payload("d1", "now", &meeting, None);
        assert_eq!(plain["event"], "summary.completed");
        assert_eq!(plain["meeting"]["title"], "Weekly sync");
        assert!(plain.get("summary_markdown").is_none());
        let full = summary_payload("d1", "now", &meeting, Some("## Notes"));
        assert_eq!(full["summary_markdown"], "## Notes");
        assert_eq!(
            ping_payload("d2", "now"),
            json!({"event":"ping","id":"d2","sent_at":"now"})
        );
    }
}

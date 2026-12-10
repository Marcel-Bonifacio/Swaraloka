//! Sign-in for installed apps (OAuth 2.0 authorization code flow with PKCE and a
//! loopback redirect, RFC 8252). The browser sends the user back to a one-time
//! listener on 127.0.0.1 or localhost; nothing listens on the network.

use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

/// How long the browser has to come back before sign-in gives up.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

fn random_url_safe(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

pub fn pkce() -> Pkce {
    let verifier = random_url_safe(32);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Pkce {
        verifier,
        challenge,
    }
}

pub fn random_state() -> String {
    random_url_safe(16)
}

/// What the browser brought back to the loopback listener.
#[derive(Debug, PartialEq)]
pub enum Callback {
    Code(String),
    /// The provider's error code, such as `access_denied`.
    Denied(String),
}

/// Reads `code` or `error` from a request target such as `/?code=x&state=y`.
/// None means the request isn't the sign-in callback (for example `/favicon.ico`)
/// or its state doesn't match.
pub fn parse_callback(target: &str, expected_state: &str) -> Option<Callback> {
    let url = url::Url::parse(&format!("http://localhost{}", target)).ok()?;
    if url.path() != "/" {
        return None;
    }
    let mut code = None;
    let mut error = None;
    let mut state = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "error" => error = Some(value.into_owned()),
            "state" => state = Some(value.into_owned()),
            _ => {}
        }
    }
    if state.as_deref() != Some(expected_state) {
        return None;
    }
    match (code, error) {
        (Some(code), None) => Some(Callback::Code(code)),
        (_, Some(error)) => Some(Callback::Denied(error)),
        _ => None,
    }
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Swaraloka</title>\
<body style=\"font:15px -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0\">\
<p>You can close this tab and go back to Swaraloka.</p>";

/// A one-time loopback listener on a free port.
pub struct Loopback {
    listener: TcpListener,
    pub port: u16,
}

impl Loopback {
    pub async fn bind() -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("Couldn't start sign-in: {}", e))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Couldn't start sign-in: {}", e))?
            .port();
        Ok(Self { listener, port })
    }

    /// Waits for the browser to come back with a matching state, the timeout, or `cancel`.
    pub async fn wait(
        self,
        state: &str,
        cancel: oneshot::Receiver<()>,
    ) -> Result<Callback, String> {
        let accept = async {
            loop {
                let Ok((mut stream, _)) = self.listener.accept().await else {
                    continue;
                };
                let mut buf = vec![0u8; 8192];
                let n = match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf))
                    .await
                {
                    Ok(Ok(n)) => n,
                    _ => continue,
                };
                let request = String::from_utf8_lossy(&buf[..n]);
                let target = request
                    .lines()
                    .next()
                    .and_then(|line| line.strip_prefix("GET "))
                    .and_then(|rest| rest.split(' ').next())
                    .unwrap_or("");
                let result = parse_callback(target, state);
                let (status, body) = if result.is_some() {
                    ("200 OK", DONE_PAGE)
                } else {
                    ("404 Not Found", "")
                };
                let response = format!(
                    "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{}",
                    status,
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
                if let Some(result) = result {
                    return result;
                }
            }
        };
        tokio::select! {
            result = accept => Ok(result),
            _ = tokio::time::sleep(SIGN_IN_TIMEOUT) => Err("Sign-in timed out. Try again.".to_string()),
            _ = cancel => Err("Sign-in was cancelled.".to_string()),
        }
    }
}

/// The token endpoint's answer.
#[derive(Debug, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct TokenError {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

/// Why a token request failed.
#[derive(Debug, PartialEq)]
pub enum TokenFailure {
    /// The refresh token was revoked or expired: the user has to sign in again.
    SignInAgain,
    Other(String),
}

pub async fn token_request(
    client: &reqwest::Client,
    token_url: &str,
    form: &[(&str, &str)],
) -> Result<TokenResponse, TokenFailure> {
    let response = client
        .post(token_url)
        .form(form)
        .send()
        .await
        .map_err(|e| TokenFailure::Other(format!("Couldn't reach the sign-in service: {}", e)))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| TokenFailure::Other(e.to_string()))?;
    if status.is_success() {
        return serde_json::from_str(&body)
            .map_err(|e| TokenFailure::Other(format!("Unexpected sign-in answer: {}", e)));
    }
    match serde_json::from_str::<TokenError>(&body) {
        Ok(err) if err.error == "invalid_grant" => Err(TokenFailure::SignInAgain),
        Ok(err) => Err(TokenFailure::Other(
            err.error_description.unwrap_or(err.error),
        )),
        Err(_) => Err(TokenFailure::Other(format!("Sign-in failed ({})", status))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_the_hash_of_the_verifier() {
        let p = pkce();
        assert_eq!(p.verifier.len(), 43);
        assert_eq!(
            p.challenge,
            URL_SAFE_NO_PAD.encode(Sha256::digest(p.verifier.as_bytes()))
        );
        assert_ne!(pkce().verifier, p.verifier);
        // RFC 7636 appendix B
        let known = URL_SAFE_NO_PAD.encode(Sha256::digest(
            b"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        ));
        assert_eq!(known, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn callbacks_need_the_right_state() {
        assert_eq!(
            parse_callback("/?code=abc&state=s1", "s1"),
            Some(Callback::Code("abc".into()))
        );
        assert_eq!(parse_callback("/?code=abc&state=s2", "s1"), None);
        assert_eq!(parse_callback("/?code=abc", "s1"), None);
        assert_eq!(
            parse_callback("/?error=access_denied&state=s1", "s1"),
            Some(Callback::Denied("access_denied".into()))
        );
        assert_eq!(parse_callback("/favicon.ico", "s1"), None);
        assert_eq!(
            parse_callback("/?code=a%2Fb&state=s1", "s1"),
            Some(Callback::Code("a/b".into()))
        );
    }

    #[tokio::test]
    async fn the_loopback_answers_the_browser_once() {
        let loopback = Loopback::bind().await.unwrap();
        let port = loopback.port;
        let (_cancel_tx, cancel_rx) = oneshot::channel();
        let waiting = tokio::spawn(async move { loopback.wait("st", cancel_rx).await });
        let client = reqwest::Client::new();
        let favicon = client
            .get(format!("http://127.0.0.1:{}/favicon.ico", port))
            .send()
            .await
            .unwrap();
        assert_eq!(favicon.status(), 404);
        let page = client
            .get(format!("http://127.0.0.1:{}/?state=st&code=xyz", port))
            .send()
            .await
            .unwrap();
        assert!(page.text().await.unwrap().contains("close this tab"));
        assert_eq!(waiting.await.unwrap(), Ok(Callback::Code("xyz".into())));
    }

    #[tokio::test]
    async fn sign_in_can_be_cancelled() {
        let loopback = Loopback::bind().await.unwrap();
        let (cancel_tx, cancel_rx) = oneshot::channel();
        cancel_tx.send(()).unwrap();
        assert!(loopback.wait("st", cancel_rx).await.is_err());
    }
}

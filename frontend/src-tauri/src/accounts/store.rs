//! What Swaraloka keeps for each connected account: the app registration the user
//! entered, the refresh token and the account's email. It lives in the system's
//! credential store (macOS Keychain, Windows Credential Manager, the Secret Service on
//! Linux with the kernel keyring as a cache), never in the database or a file.
//!
//! The refresh token has an entry of its own and both entries are stored as UTF-8
//! bytes: Windows Credential Manager holds at most 2560 bytes per entry, and Microsoft
//! refresh tokens can be long.

use serde::{Deserialize, Serialize};

use super::Provider;

const SERVICE: &str = "Swaraloka accounts";

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Saved {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub refresh_token: Option<String>,
    pub email: Option<String>,
}

/// The part of `Saved` kept in the registration entry.
#[derive(Default, Serialize, Deserialize, PartialEq)]
struct Registration {
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    client_secret: Option<String>,
    #[serde(default)]
    email: Option<String>,
}

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name)
        .map_err(|e| format!("Couldn't open the credential store: {}", e))
}

fn refresh_name(provider: Provider) -> String {
    format!("{}.refresh", provider.key())
}

fn read(name: &str) -> Result<Option<Vec<u8>>, String> {
    match entry(name)?.get_secret() {
        Ok(bytes) => Ok(Some(bytes)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Couldn't read the credential store: {}", e)),
    }
}

fn write(name: &str, value: Option<&[u8]>) -> Result<(), String> {
    match value {
        Some(bytes) => entry(name)?
            .set_secret(bytes)
            .map_err(|e| format!("Couldn't save to the credential store: {}", e)),
        None => match entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Couldn't update the credential store: {}", e)),
        },
    }
}

pub fn load(provider: Provider) -> Result<Saved, String> {
    let registration: Registration = read(provider.key())?
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let refresh_token = read(&refresh_name(provider))?
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .filter(|t| !t.is_empty());
    Ok(Saved {
        client_id: registration.client_id,
        client_secret: registration.client_secret,
        refresh_token,
        email: registration.email,
    })
}

pub fn save(provider: Provider, saved: &Saved) -> Result<(), String> {
    let registration = Registration {
        client_id: saved.client_id.clone(),
        client_secret: saved.client_secret.clone(),
        email: saved.email.clone(),
    };
    let json = serde_json::to_vec(&registration).map_err(|e| e.to_string())?;
    write(
        provider.key(),
        (registration != Registration::default()).then_some(json.as_slice()),
    )?;
    write(
        &refresh_name(provider),
        saved.refresh_token.as_deref().map(str::as_bytes),
    )
}

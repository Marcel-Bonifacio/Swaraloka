//! Encrypting the meetings database (transcripts, summaries, notes, settings and keys) with
//! SQLCipher. The 256-bit key is random and kept in the system keychain (macOS Keychain or
//! Windows Credential Manager), never in a file. Turning encryption on or off rewrites the
//! database the next time Swaraloka opens, before anything else reads it.
//!
//! Recordings stay as audio files so they can be played and opened elsewhere; FileVault or
//! BitLocker protects those.

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{ConnectOptions, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// SQLCipher is built in on macOS (Apple's CommonCrypto) and Windows (bundled OpenSSL).
pub const AVAILABLE: bool = cfg!(any(target_os = "macos", target_os = "windows"));

const KEYCHAIN_SERVICE: &str = "Swaraloka";
const KEYCHAIN_ACCOUNT: &str = "meetings-database-key";
const PLAIN_HEADER: &[u8; 16] = b"SQLite format 3\0";

/// What happened when the database was opened, for Settings.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub available: bool,
    pub encrypted: bool,
    /// Set when the last change couldn't be made; the database stays as it was.
    pub error: Option<String>,
    /// Encryption was just turned on or off at this launch.
    pub changed: Option<bool>,
}

static STATUS: Mutex<Option<Status>> = Mutex::new(None);

pub fn status() -> Status {
    STATUS.lock().unwrap().clone().unwrap_or(Status {
        available: AVAILABLE,
        ..Default::default()
    })
}

fn set_status(status: Status) {
    *STATUS.lock().unwrap() = Some(status);
}

/// Whether the file is an encrypted database. A missing or empty file is not.
pub fn is_encrypted(path: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let mut header = [0u8; 16];
    let mut read = 0;
    while read < header.len() {
        match file.read(&mut header[read..])? {
            0 => break,
            n => read += n,
        }
    }
    Ok(read == header.len() && &header != PLAIN_HEADER)
}

/// A new random key, as 64 hex characters.
pub fn new_key() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The value for SQLCipher's `key` pragma: a raw key, so no password stretching is needed.
fn key_pragma(hex: &str) -> String {
    format!("\"x'{hex}'\"")
}

/// Connection options for the meetings database, with the key when it is encrypted.
pub fn options(path: &Path, key: Option<&str>) -> SqliteConnectOptions {
    let mut options = SqliteConnectOptions::new()
        .filename(path)
        .journal_mode(SqliteJournalMode::Wal)
        // Deleted rows are overwritten instead of left in free pages.
        .pragma("secure_delete", "ON");
    if let Some(key) = key {
        // sqlx sends `key` before every other pragma, as SQLCipher requires. sqlx logs the
        // statements it runs, including that pragma, so logging is off for these connections.
        options = options
            .pragma("key", key_pragma(key))
            .log_statements(log::LevelFilter::Off)
            .log_slow_statements(log::LevelFilter::Off, std::time::Duration::from_secs(3600));
    }
    options
}

// --- keychain -------------------------------------------------------------------------

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
        .map_err(|e| format!("The keychain can't be opened: {e}"))
}

pub fn stored_key() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("The key couldn't be read from the keychain: {e}")),
    }
}

fn store_key(key: &str) -> Result<(), String> {
    entry()?
        .set_password(key)
        .map_err(|e| format!("The key couldn't be saved in the keychain: {e}"))
}

fn forget_key() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!(
            "The key couldn't be removed from the keychain: {e}"
        )),
    }
}

const MISSING_KEY: &str =
    "Your meetings are encrypted, but their key is no longer in the keychain, so they can't be opened.";

fn unreadable_key(e: &str) -> String {
    format!(
        "{e}. If Swaraloka asked to use your keychain, choose Allow, then open Swaraloka again."
    )
}

/// Set when the database couldn't be opened because of its key; the app shows it and quits.
static OPEN_ERROR: Mutex<Option<String>> = Mutex::new(None);

pub fn open_error() -> Option<String> {
    OPEN_ERROR.lock().unwrap().clone()
}

// --- rewriting the database -----------------------------------------------------------

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

fn remove_quietly(path: &Path) {
    if let Err(e) = std::fs::remove_file(path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            log::warn!("Couldn't remove {}: {e}", path.display());
        }
    }
}

fn remove_with_journal(path: &Path) {
    remove_quietly(path);
    remove_quietly(&sibling(path, "-wal"));
    remove_quietly(&sibling(path, "-shm"));
}

/// Copies `from` (opened with `from_key`) to a new file `to` with `to_key` (`None` for plain),
/// checks the copy opens and holds the same tables, and leaves `from` untouched.
pub async fn copy(
    from: &Path,
    from_key: Option<&str>,
    to: &Path,
    to_key: Option<&str>,
) -> Result<(), String> {
    remove_with_journal(to);
    let result = async {
        if !from.is_file() {
            return Err(format!("{} is missing", from.display()));
        }
        // The create flag lets ATTACH make the new file; `from` already exists.
        let mut conn = options(from, from_key)
            .create_if_missing(true)
            .connect()
            .await
            .map_err(|e| e.to_string())?;
        // Fold any recent changes into the main file first.
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
        let tables: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master")
            .fetch_one(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
        let target_key = match to_key {
            Some(key) => format!("x'{key}'"),
            None => String::new(),
        };
        sqlx::query("ATTACH DATABASE ? AS target KEY ?")
            .bind(to.to_string_lossy().to_string())
            .bind(&target_key)
            .execute(&mut conn)
            .await
            .map_err(|e| e.to_string())?;
        let exported = sqlx::query("SELECT sqlcipher_export('target')")
            .execute(&mut conn)
            .await;
        let _ = sqlx::query("DETACH DATABASE target")
            .execute(&mut conn)
            .await;
        exported.map_err(|e| e.to_string())?;
        conn.close().await.map_err(|e| e.to_string())?;

        let mut check = options(to, to_key)
            .connect()
            .await
            .map_err(|e| e.to_string())?;
        let ok: String = sqlx::query_scalar("PRAGMA quick_check")
            .fetch_one(&mut check)
            .await
            .map_err(|e| e.to_string())?;
        let copied: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master")
            .fetch_one(&mut check)
            .await
            .map_err(|e| e.to_string())?;
        check.close().await.map_err(|e| e.to_string())?;
        if ok != "ok" || copied != tables {
            return Err(format!(
                "the copy didn't match ({ok}, {copied} of {tables} tables)"
            ));
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        remove_with_journal(to);
    }
    result
}

/// Puts the finished copy in place of the original in one rename, which replaces the target
/// (on Windows too), so there is no moment without a database at `path`. On failure the copy
/// is removed and the original is untouched.
fn swap(path: &Path, copy: &Path) -> Result<(), String> {
    // The original's write-ahead log was folded in and emptied before copying; a leftover
    // -shm or -wal must not be applied to the new file.
    remove_quietly(&sibling(path, "-wal"));
    remove_quietly(&sibling(path, "-shm"));
    if let Err(e) = std::fs::rename(copy, path) {
        remove_with_journal(copy);
        return Err(e.to_string());
    }
    remove_quietly(&sibling(copy, "-wal"));
    remove_quietly(&sibling(copy, "-shm"));
    Ok(())
}

/// Encrypts or decrypts the database at `path` so it matches `want`, and returns the key to
/// open it with. `None` means no choice could be read, so the database stays as it is: a
/// damaged settings file must never decrypt anything. Fails only when an encrypted database
/// can't be opened at all.
pub async fn prepare(path: &Path, want: Option<bool>) -> Result<Option<String>, String> {
    let encrypted = is_encrypted(path).map_err(|e| e.to_string())?;
    let mut status = Status {
        available: AVAILABLE,
        encrypted,
        ..Default::default()
    };

    if !AVAILABLE {
        set_status(status);
        return if encrypted {
            Err("Your meetings are encrypted, and this build of Swaraloka can't open encrypted meetings.".into())
        } else {
            Ok(None)
        };
    }

    let want = want.unwrap_or(encrypted);
    let result = match (encrypted, want) {
        (false, false) => Ok(None),
        (true, true) => match stored_key() {
            Ok(Some(key)) => Ok(Some(key)),
            Ok(None) => Err(MISSING_KEY.to_string()),
            Err(e) => Err(unreadable_key(&e)),
        },
        (false, true) => {
            if !path.exists() {
                // Nothing to encrypt yet; `new` creates the file before calling this.
                Ok(None)
            } else {
                // Reuse a key left by an earlier attempt, so a half-finished run can't strand data.
                let key = match stored_key() {
                    Ok(Some(key)) => Ok(key),
                    Ok(None) => {
                        let key = new_key();
                        store_key(&key).map(|_| key)
                    }
                    Err(e) => Err(e),
                };
                match key {
                    Ok(key) => {
                        let tmp = sibling(path, ".encrypting");
                        match copy(path, None, &tmp, Some(&key))
                            .await
                            .and_then(|_| swap(path, &tmp))
                        {
                            Ok(()) => {
                                status.encrypted = true;
                                status.changed = Some(true);
                                Ok(Some(key))
                            }
                            Err(e) => {
                                status.error =
                                    Some(format!("Your meetings couldn't be encrypted: {e}"));
                                Ok(None)
                            }
                        }
                    }
                    Err(e) => {
                        status.error = Some(e);
                        Ok(None)
                    }
                }
            }
        }
        (true, false) => match stored_key() {
            Ok(None) => Err(MISSING_KEY.to_string()),
            Err(e) => Err(unreadable_key(&e)),
            Ok(Some(key)) => {
                let tmp = sibling(path, ".decrypting");
                match copy(path, Some(&key), &tmp, None)
                    .await
                    .and_then(|_| swap(path, &tmp))
                {
                    Ok(()) => {
                        status.encrypted = false;
                        status.changed = Some(false);
                        if let Err(e) = forget_key() {
                            log::warn!("{e}");
                        }
                        Ok(None)
                    }
                    Err(e) => {
                        status.error = Some(format!("Your meetings couldn't be decrypted: {e}"));
                        Ok(Some(key))
                    }
                }
            }
        },
    };
    if let Err(e) = &result {
        status.error = Some(e.clone());
        *OPEN_ERROR.lock().unwrap() = Some(e.clone());
    }
    set_status(status);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn sample(path: &Path) {
        let mut conn = options(path, None)
            .create_if_missing(true)
            .connect()
            .await
            .unwrap();
        sqlx::query("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO notes (body) VALUES ('synthetic line one'), ('synthetic line two')",
        )
        .execute(&mut conn)
        .await
        .unwrap();
        conn.close().await.unwrap();
    }

    async fn bodies(path: &Path, key: Option<&str>) -> Result<Vec<String>, sqlx::Error> {
        let mut conn = options(path, key).connect().await?;
        let rows = sqlx::query_scalar("SELECT body FROM notes ORDER BY id")
            .fetch_all(&mut conn)
            .await?;
        conn.close().await?;
        Ok(rows)
    }

    struct Capture(Mutex<Vec<String>>);
    impl log::Log for Capture {
        fn enabled(&self, _: &log::Metadata) -> bool {
            true
        }
        fn log(&self, record: &log::Record) {
            self.0.lock().unwrap().push(record.args().to_string());
        }
        fn flush(&self) {}
    }
    static CAPTURE: Capture = Capture(Mutex::new(Vec::new()));

    #[tokio::test]
    async fn the_key_never_reaches_the_log() {
        let _ = log::set_logger(&CAPTURE);
        log::set_max_level(log::LevelFilter::Trace);
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("meetings.sqlite");
        sample(&plain).await;
        let key = new_key();
        let enc = dir.path().join("enc.sqlite");
        copy(&plain, None, &enc, Some(&key)).await.unwrap();
        assert_eq!(bodies(&enc, Some(&key)).await.unwrap().len(), 2);
        let logged = CAPTURE.0.lock().unwrap().join("\n");
        assert!(
            logged.contains("PRAGMA"),
            "statement logging should be on for this test"
        );
        assert!(!logged.contains(&key));
    }

    #[tokio::test]
    async fn an_unknown_choice_leaves_the_database_as_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("meetings.sqlite");
        sample(&plain).await;
        assert_eq!(prepare(&plain, None).await.unwrap(), None);
        assert!(!is_encrypted(&plain).unwrap());
        assert_eq!(bodies(&plain, None).await.unwrap().len(), 2);
    }

    #[test]
    fn keys_are_random_and_hex() {
        let (a, b) = (new_key(), new_key());
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[tokio::test]
    async fn encrypting_and_decrypting_keeps_every_row() {
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("meetings.sqlite");
        sample(&plain).await;
        assert!(!is_encrypted(&plain).unwrap());

        let key = new_key();
        let enc = dir.path().join("meetings.sqlite.encrypting");
        copy(&plain, None, &enc, Some(&key)).await.unwrap();
        swap(&plain, &enc).unwrap();
        assert!(is_encrypted(&plain).unwrap());
        assert!(!std::fs::read(&plain)
            .unwrap()
            .windows(9)
            .any(|w| w == b"synthetic"));
        assert_eq!(
            bodies(&plain, Some(&key)).await.unwrap(),
            ["synthetic line one", "synthetic line two"]
        );
        assert!(bodies(&plain, None).await.is_err());
        assert!(bodies(&plain, Some(&new_key())).await.is_err());

        let dec = dir.path().join("meetings.sqlite.decrypting");
        copy(&plain, Some(&key), &dec, None).await.unwrap();
        swap(&plain, &dec).unwrap();
        assert!(!is_encrypted(&plain).unwrap());
        assert_eq!(bodies(&plain, None).await.unwrap().len(), 2);
        assert!(!dir.path().join("meetings.sqlite.old").exists());
    }

    #[tokio::test]
    async fn a_wrong_key_leaves_the_original_alone() {
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("meetings.sqlite");
        sample(&plain).await;
        let key = new_key();
        let enc = dir.path().join("enc.sqlite");
        copy(&plain, None, &enc, Some(&key)).await.unwrap();

        let out = dir.path().join("out.sqlite");
        assert!(copy(&enc, Some(&new_key()), &out, None).await.is_err());
        assert!(!out.exists());
        assert_eq!(bodies(&enc, Some(&key)).await.unwrap().len(), 2);
    }

    #[test]
    fn missing_and_short_files_are_not_encrypted() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!is_encrypted(&dir.path().join("none")).unwrap());
        std::fs::write(dir.path().join("short"), b"SQL").unwrap();
        assert!(!is_encrypted(&dir.path().join("short")).unwrap());
    }
}

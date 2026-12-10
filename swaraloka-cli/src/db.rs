//! Read-only access to the Swaraloka database.

use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};

/// The app's bundle identifier: its data folder is named after it.
const APP_IDENTIFIER: &str = "io.github.marcel-bonifacio.swaraloka";
const DATABASE_FILE: &str = "meeting_minutes.sqlite";

pub const DEFAULT_LIMIT: i64 = 20;
pub const MAX_LIMIT: i64 = 200;

#[derive(Debug, Serialize, PartialEq)]
pub struct Meeting {
    pub id: String,
    pub title: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct MeetingMatch {
    pub id: String,
    pub title: String,
    pub created_at: String,
    /// "title" or "transcript".
    pub matched: String,
    pub excerpt: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Segment {
    /// Seconds from the start of the recording, when known.
    pub start: Option<f64>,
    pub timestamp: String,
    pub text: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ActionItem {
    pub meeting_id: Option<String>,
    pub meeting_title: Option<String>,
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
    pub done: bool,
}

pub struct Db {
    pool: SqlitePool,
}

/// Where the app keeps its database on this computer.
pub fn default_database_path() -> Result<PathBuf> {
    let data = dirs::data_dir().context("Couldn't find this computer's application data folder")?;
    Ok(data.join(APP_IDENTIFIER).join(DATABASE_FILE))
}

pub fn clamp_limit(limit: Option<i64>) -> i64 {
    limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
}

fn meeting_from_row(r: &sqlx::sqlite::SqliteRow) -> Result<Meeting> {
    Ok(Meeting {
        id: r.try_get("id")?,
        title: r.try_get("title")?,
        created_at: r.try_get("created_at")?,
    })
}

/// SQLite's SQLITE_NOTADB (26): what an encrypted or foreign file looks like without its key.
fn is_not_a_database(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(e) if e.code().as_deref() == Some("26"))
}

impl Db {
    /// Opens the database for reading only. No statement here can change it.
    pub async fn open(path: &Path) -> Result<Self> {
        if !path.is_file() {
            bail!(
                "No Swaraloka database at {}. Open the app once, or pass --db <path>.",
                path.display()
            );
        }
        let options = SqliteConnectOptions::new().filename(path).read_only(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .with_context(|| format!("Couldn't open {}", path.display()))?;
        // SQLite reads the file lazily, so an encrypted database only shows up on the first query.
        if let Err(error) = sqlx::query("SELECT count(*) FROM sqlite_master")
            .fetch_one(&pool)
            .await
        {
            if is_not_a_database(&error) {
                bail!(
                    "{} is encrypted. The command line can't read an encrypted database; \
                     turn encryption off in Swaraloka's Privacy settings to use it.",
                    path.display()
                );
            }
            return Err(error).with_context(|| format!("Couldn't read {}", path.display()));
        }
        Ok(Self { pool })
    }

    pub async fn close(self) {
        self.pool.close().await;
    }

    pub async fn meetings(&self, limit: i64) -> Result<Vec<Meeting>> {
        let rows = sqlx::query(
            "SELECT id, title, CAST(created_at AS TEXT) AS created_at
             FROM meetings ORDER BY created_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(meeting_from_row).collect()
    }

    /// A meeting by id, or by the start of its id when that is unambiguous.
    pub async fn meeting(&self, id: &str) -> Result<Meeting> {
        let id = id.trim();
        if id.is_empty() {
            bail!("Give a meeting id");
        }
        let pattern = format!("{}%", escape_like(id));
        let rows = sqlx::query(
            "SELECT id, title, CAST(created_at AS TEXT) AS created_at FROM meetings
             WHERE id = ?1 OR id LIKE ?2 ESCAPE '\\' ORDER BY (id = ?1) DESC LIMIT 2",
        )
        .bind(id)
        .bind(pattern)
        .fetch_all(&self.pool)
        .await?;
        let Some(first) = rows.first() else {
            bail!("No meeting with id {}", id);
        };
        let first = meeting_from_row(first)?;
        if rows.len() > 1 && first.id != id {
            bail!("More than one meeting id starts with {}", id);
        }
        Ok(first)
    }

    /// The meeting's summary as Markdown, or `None` when it has none yet.
    pub async fn summary(&self, meeting_id: &str) -> Result<Option<String>> {
        let result: Option<Option<String>> =
            sqlx::query_scalar("SELECT result FROM summary_processes WHERE meeting_id = ?")
                .bind(meeting_id)
                .fetch_optional(&self.pool)
                .await?;
        let Some(result) = result.flatten().filter(|r| !r.trim().is_empty()) else {
            return Ok(None);
        };
        match summary_markdown(&result) {
            Some(markdown) => Ok(Some(markdown)),
            // Summaries from older versions are stored in other shapes that only the app reads.
            None => bail!("This meeting's summary is in an older format. Open it in the app."),
        }
    }

    pub async fn transcript(&self, meeting_id: &str) -> Result<Vec<Segment>> {
        let rows = sqlx::query(
            "SELECT transcript, timestamp, audio_start_time FROM transcripts
             WHERE meeting_id = ? ORDER BY audio_start_time IS NULL, audio_start_time, timestamp",
        )
        .bind(meeting_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                Ok(Segment {
                    start: r.try_get("audio_start_time")?,
                    timestamp: r.try_get("timestamp")?,
                    text: r.try_get("transcript")?,
                })
            })
            .collect()
    }

    /// Meetings whose title or transcript contains the text, newest first.
    pub async fn search(&self, query: &str, limit: i64) -> Result<Vec<MeetingMatch>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let pattern = format!("%{}%", escape_like(query));
        let rows = sqlx::query(
            "SELECT m.id, m.title, CAST(m.created_at AS TEXT) AS created_at,
                    (SELECT t.transcript FROM transcripts t
                      WHERE t.meeting_id = m.id AND t.transcript LIKE ?1 ESCAPE '\\'
                      ORDER BY t.audio_start_time LIMIT 1) AS hit
             FROM meetings m
             WHERE m.title LIKE ?1 ESCAPE '\\'
                OR EXISTS (SELECT 1 FROM transcripts t
                            WHERE t.meeting_id = m.id AND t.transcript LIKE ?1 ESCAPE '\\')
             ORDER BY m.created_at DESC LIMIT ?2",
        )
        .bind(pattern)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                let meeting = meeting_from_row(r)?;
                let hit: Option<String> = r.try_get("hit")?;
                let (matched, excerpt) = match hit {
                    Some(text) => ("transcript", excerpt_around(&text, query)),
                    None => ("title", meeting.title.clone()),
                };
                Ok(MeetingMatch {
                    id: meeting.id,
                    title: meeting.title,
                    created_at: meeting.created_at,
                    matched: matched.to_string(),
                    excerpt,
                })
            })
            .collect()
    }

    /// Action items, or `None` when this database is from a version without them.
    /// `done`: `Some(false)` open, `Some(true)` done, `None` all.
    pub async fn action_items(
        &self,
        done: Option<bool>,
        limit: i64,
    ) -> Result<Option<Vec<ActionItem>>> {
        let has_table: Option<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'action_items'",
        )
        .fetch_optional(&self.pool)
        .await?;
        if has_table.is_none() {
            return Ok(None);
        }
        let rows = sqlx::query(
            "SELECT a.meeting_id, m.title AS meeting_title, a.text, a.owner, a.due, a.done
             FROM action_items a LEFT JOIN meetings m ON m.id = a.meeting_id
             WHERE a.dismissed = 0 AND (?1 IS NULL OR a.done = ?1)
             ORDER BY (a.meeting_id IS NULL) DESC, m.created_at DESC, a.meeting_id, a.position
             LIMIT ?2",
        )
        .bind(done)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                Ok(ActionItem {
                    meeting_id: r.try_get("meeting_id")?,
                    meeting_title: r.try_get("meeting_title")?,
                    text: r.try_get("text")?,
                    owner: r.try_get("owner")?,
                    due: r.try_get("due")?,
                    done: r.try_get("done")?,
                })
            })
            .collect::<Result<Vec<_>>>()
            .map(Some)
    }
}

/// A message for the person at the keyboard, for the errors they can do
/// something about.
pub fn explain(error: &anyhow::Error) -> String {
    let text = format!("{:#}", error);
    if text.contains("database is locked") {
        "Swaraloka is saving right now. Try again in a moment.".to_string()
    } else if text.contains("readonly database") {
        "This database can't be read from a folder that is read-only. Copy it somewhere writable and pass --db <path>.".to_string()
    } else {
        text
    }
}

fn escape_like(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// The Markdown of a stored summary, when it has one.
fn summary_markdown(result: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(result).ok()?;
    // Summaries are sometimes stored as a JSON string holding the JSON object.
    let value = match value {
        serde_json::Value::String(inner) => serde_json::from_str(&inner).ok()?,
        other => other,
    };
    let markdown = value.get("markdown")?.as_str()?.trim();
    (!markdown.is_empty()).then(|| markdown.to_string())
}

/// About 60 characters either side of the first match, cut on characters.
fn excerpt_around(text: &str, query: &str) -> String {
    const CONTEXT: usize = 60;
    let chars: Vec<char> = text.chars().collect();
    let lower: Vec<char> = text.to_lowercase().chars().collect();
    let needle: Vec<char> = query.to_lowercase().chars().collect();
    // Lower-casing can change the length of unusual text; then show the start.
    let at = if lower.len() == chars.len() && !needle.is_empty() {
        lower
            .windows(needle.len())
            .position(|w| w == needle.as_slice())
            .unwrap_or(0)
    } else {
        0
    };
    let start = at.saturating_sub(CONTEXT);
    let end = (at + needle.len() + CONTEXT).min(chars.len());
    let mut out: String = chars[start..end].iter().collect();
    if start > 0 {
        out.insert(0, '…');
    }
    if end < chars.len() {
        out.push('…');
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// "[04:05]" from the start of the recording, or "[1:02:03]" past an hour.
pub fn format_time(seconds: f64) -> String {
    let total = seconds.max(0.0) as u64;
    let (h, m, s) = (total / 3600, (total % 3600) / 60, total % 60);
    if h > 0 {
        format!("[{}:{:02}:{:02}]", h, m, s)
    } else {
        format!("[{:02}:{:02}]", m, s)
    }
}

pub fn transcript_text(segments: &[Segment]) -> String {
    segments
        .iter()
        .map(|s| match s.start {
            Some(start) => format!("{} {}", format_time(start), s.text.trim()),
            None => format!("[{}] {}", s.timestamp, s.text.trim()),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A database file with the app's schema and two sample meetings.
    pub async fn sample_db(name: &str) -> (Db, PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "swaraloka-cli-{}-{}.sqlite",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::migrate!("../frontend/src-tauri/migrations")
            .run(&pool)
            .await
            .unwrap();
        for (id, title, at) in [
            ("meeting-aaa1", "Weekly sync", "2026-12-01T10:00:00Z"),
            ("meeting-bbb2", "Design 100% review", "2026-12-05T10:00:00Z"),
        ] {
            sqlx::query(
                "INSERT INTO meetings (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(title)
            .bind(at)
            .bind(at)
            .execute(&pool)
            .await
            .unwrap();
        }
        for (id, text, start) in [
            ("t2", "Ben will check the budget.", Some(7.0)),
            ("t1", "Hello everyone, let's start.", Some(1.0)),
            ("t3", "An older line", None),
        ] {
            sqlx::query(
                "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time)
                 VALUES (?, 'meeting-aaa1', ?, '10:00:05', ?)",
            )
            .bind(id)
            .bind(text)
            .bind(start)
            .execute(&pool)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, result)
             VALUES ('meeting-aaa1', 'completed', 't', 't', ?)",
        )
        .bind(serde_json::json!({ "markdown": "## Decisions\n- Ship it" }).to_string())
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;
        (Db::open(&path).await.unwrap(), path)
    }

    #[tokio::test]
    async fn reads_meetings_summaries_and_transcripts() {
        let (db, path) = sample_db("read").await;
        let meetings = db.meetings(10).await.unwrap();
        assert_eq!(
            meetings
                .iter()
                .map(|m| m.title.as_str())
                .collect::<Vec<_>>(),
            vec!["Design 100% review", "Weekly sync"]
        );
        assert_eq!(db.meetings(1).await.unwrap().len(), 1);

        assert_eq!(
            db.meeting("meeting-aaa1").await.unwrap().title,
            "Weekly sync"
        );
        assert_eq!(
            db.meeting("meeting-b").await.unwrap().title,
            "Design 100% review"
        );
        assert!(db.meeting("meeting-").await.is_err());
        assert!(db.meeting("nope").await.is_err());
        assert!(db.meeting("%").await.is_err());

        assert_eq!(
            db.summary("meeting-aaa1").await.unwrap().as_deref(),
            Some("## Decisions\n- Ship it")
        );
        assert_eq!(db.summary("meeting-bbb2").await.unwrap(), None);
        assert!(db.meeting("  ").await.is_err());

        let transcript = db.transcript("meeting-aaa1").await.unwrap();
        assert_eq!(
            transcript_text(&transcript),
            "[00:01] Hello everyone, let's start.\n[00:07] Ben will check the budget.\n[10:00:05] An older line"
        );
        db.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn search_matches_titles_and_transcripts_literally() {
        let (db, path) = sample_db("search").await;
        let hits = db.search("BUDGET", 10).await.unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].matched, "transcript");
        assert_eq!(hits[0].excerpt, "Ben will check the budget.");
        assert_eq!(db.search("design", 10).await.unwrap()[0].matched, "title");
        // % and _ are plain characters, not wildcards.
        assert_eq!(db.search("100%", 10).await.unwrap().len(), 1);
        assert!(db
            .search("%", 10)
            .await
            .unwrap()
            .iter()
            .all(|h| h.title.contains('%')));
        assert!(db.search("_", 10).await.unwrap().is_empty());
        assert!(db.search("  ", 10).await.unwrap().is_empty());
        db.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn the_database_cannot_be_changed_and_older_ones_still_work() {
        let (db, path) = sample_db("readonly").await;
        assert!(sqlx::query("DELETE FROM meetings")
            .execute(&db.pool)
            .await
            .is_err());
        assert_eq!(db.meetings(10).await.unwrap().len(), 2);
        // Action items written the way the app writes them.
        let writer = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(&path))
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO action_items (id, meeting_id, text, owner, done, source, created_at, updated_at)
             VALUES ('a1', 'meeting-aaa1', 'Send the budget', 'Ben', 0, 'summary', '2026-12-01', '2026-12-01')",
        )
        .execute(&writer)
        .await
        .unwrap();
        writer.close().await;
        let items = db.action_items(None, 10).await.unwrap().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].text, "Send the budget");
        assert_eq!(items[0].meeting_title.as_deref(), Some("Weekly sync"));
        assert!(Db::open(Path::new("/nonexistent/swaraloka.sqlite"))
            .await
            .is_err());
        db.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn odd_rows_are_errors_not_crashes() {
        let (db, path) = sample_db("odd").await;
        db.close().await;
        let options = SqliteConnectOptions::new().filename(&path);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::query("UPDATE meetings SET title = x'00ff' WHERE id = 'meeting-bbb2'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, result)
             VALUES ('meeting-bbb2', 'completed', 't', 't', '{\"summary_json\":[]}')",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;

        let db = Db::open(&path).await.unwrap();
        assert!(db.meetings(10).await.is_err());
        let old = db.summary("meeting-bbb2").await.unwrap_err();
        assert!(old.to_string().contains("older format"), "{old}");
        db.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn helpers() {
        assert_eq!(format_time(245.9), "[04:05]");
        assert_eq!(format_time(3723.0), "[1:02:03]");
        assert_eq!(clamp_limit(None), 20);
        assert_eq!(clamp_limit(Some(0)), 1);
        assert_eq!(clamp_limit(Some(9999)), 200);
        let long = format!("{}needle{}", "a ".repeat(100), " b".repeat(100));
        let excerpt = excerpt_around(&long, "NEEDLE");
        assert!(excerpt.starts_with('…') && excerpt.ends_with('…') && excerpt.contains("needle"));
        assert_eq!(
            excerpt_around("会议 记录 budget", "budget"),
            "会议 记录 budget"
        );
        assert_eq!(summary_markdown(r#"{"markdown":"  "}"#), None);
        assert!(explain(&anyhow::anyhow!(
            "error returned from database: (code: 5) database is locked"
        ))
        .contains("saving"));
        assert_eq!(
            explain(&anyhow::anyhow!("No meeting with id x")),
            "No meeting with id x"
        );
    }
}

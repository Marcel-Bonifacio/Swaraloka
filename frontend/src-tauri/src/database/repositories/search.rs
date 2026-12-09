//! Full-text search across meeting titles, transcripts and summaries.
//!
//! The index (`search_docs` and `search_fts`) and the triggers that keep it
//! current are created by the `add_full_text_search` migration. A meeting
//! matches when every word of the query appears somewhere in it, not
//! necessarily in the same sentence. Words of three or more characters use the
//! full-text index; shorter ones fall back to LIKE.

use sqlx::SqlitePool;

/// Words beyond this many are ignored.
const MAX_TERMS: usize = 8;
/// Most meetings returned, newest first.
const MAX_RESULTS: i64 = 200;
/// Characters of text shown on each side of the first match.
const CONTEXT_CHARS: usize = 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MeetingMatch {
    pub meeting_id: String,
    pub title: String,
    /// Where `context` comes from: "title", "transcript" or "summary".
    pub source: String,
    /// Text around the first match. Empty when only the title matched, since
    /// the title is already shown.
    pub context: String,
    /// The transcript segment's time when `source` is "transcript", else empty.
    pub timestamp: String,
}

/// The query's words, without repeats, at most `MAX_TERMS`.
fn terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for word in query.split_whitespace() {
        if !terms
            .iter()
            .any(|t| t.to_lowercase() == word.to_lowercase())
        {
            terms.push(word.to_string());
        }
        if terms.len() == MAX_TERMS {
            break;
        }
    }
    terms
}

/// SQL condition on a `search_docs` row for one word, and its bound value.
fn condition(term: &str) -> (&'static str, String) {
    if term.chars().count() >= 3 {
        // A quoted FTS5 string matches the text literally; quotes are doubled.
        (
            "id IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?)",
            format!("\"{}\"", term.replace('"', "\"\"")),
        )
    } else {
        // The trigram index needs three characters.
        let escaped = term
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        ("body LIKE ? ESCAPE '\\'", format!("%{escaped}%"))
    }
}

fn search_sql(conditions: &[&str]) -> String {
    let matched = conditions
        .iter()
        .map(|c| format!("SELECT meeting_id FROM search_docs WHERE {c}"))
        .collect::<Vec<_>>()
        .join(" INTERSECT ");
    let hits = conditions
        .iter()
        .map(|c| format!("({c})"))
        .collect::<Vec<_>>()
        .join(" + ");
    // For each meeting, show the piece of text that matches the most words,
    // preferring the summary, then the earliest transcript segment.
    format!(
        "WITH matched AS ({matched}),
         scored AS (
             SELECT id, meeting_id, kind, source_id, body, {hits} AS hits
             FROM search_docs
             WHERE meeting_id IN (SELECT meeting_id FROM matched)
         ),
         ranked AS (
             SELECT *, ROW_NUMBER() OVER (
                 PARTITION BY meeting_id
                 ORDER BY hits DESC,
                          CASE kind WHEN 'summary' THEN 0 WHEN 'transcript' THEN 1 ELSE 2 END,
                          id
             ) AS rn
             FROM scored
             WHERE hits > 0
         )
         SELECT r.meeting_id, m.title, r.kind, r.body, COALESCE(t.timestamp, '')
         FROM ranked r
         JOIN meetings m ON m.id = r.meeting_id
         LEFT JOIN transcripts t ON r.kind = 'transcript' AND t.id = r.source_id
         WHERE r.rn = 1
         ORDER BY m.created_at DESC
         LIMIT {MAX_RESULTS}"
    )
}

/// Meetings that contain every word of `query`, newest first.
pub async fn search_meetings(
    pool: &SqlitePool,
    query: &str,
) -> Result<Vec<MeetingMatch>, sqlx::Error> {
    let terms = terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let (conditions, values): (Vec<&str>, Vec<String>) = terms.iter().map(|t| condition(t)).unzip();
    let sql = search_sql(&conditions);

    // The conditions appear twice: once to find meetings, once to rank text.
    let mut q = sqlx::query_as::<_, (String, String, String, String, String)>(&sql);
    for value in values.iter().chain(values.iter()) {
        q = q.bind(value);
    }
    let rows = q.fetch_all(pool).await?;

    Ok(rows
        .into_iter()
        .map(|(meeting_id, title, source, body, timestamp)| {
            let context = if source == "title" {
                String::new()
            } else {
                context_around_match(&body, &terms, source == "summary")
            };
            MeetingMatch {
                meeting_id,
                title,
                source,
                context,
                timestamp,
            }
        })
        .collect())
}

/// Char index in `chars` where `needle` starts, ignoring case.
fn find_ignoring_case(chars: &[char], needle: &str) -> Option<usize> {
    let needle: Vec<char> = needle.chars().flat_map(char::to_lowercase).collect();
    if needle.is_empty() {
        return None;
    }
    (0..chars.len()).find(|&start| {
        let mut rest = chars[start..].iter().flat_map(|c| c.to_lowercase());
        needle.iter().all(|n| rest.next() == Some(*n))
    })
}

/// Up to `CONTEXT_CHARS` characters on each side of the earliest match of any
/// term, on one line. Starts at the beginning when no term is found as typed
/// (for example when it matched only with accents ignored).
fn context_around_match(body: &str, terms: &[String], is_markdown: bool) -> String {
    let chars: Vec<char> = body.chars().collect();
    let found = terms
        .iter()
        .filter_map(|t| find_ignoring_case(&chars, t).map(|at| (at, t.chars().count())))
        .min();
    let (at, len) = found.unwrap_or((0, 0));
    let start = at.saturating_sub(CONTEXT_CHARS);
    let end = (at + len + CONTEXT_CHARS).min(chars.len());

    let mut text: String = chars[start..end].iter().collect();
    if is_markdown {
        text.retain(|c| !matches!(c, '#' | '*' | '`'));
    }
    let mut context = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if start > 0 {
        context.insert(0, '…');
    }
    if end < chars.len() {
        context.push('…');
    }
    context
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn pool() -> SqlitePool {
        // One connection: each new connection to :memory: is a new database.
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    async fn add_meeting(pool: &SqlitePool, id: &str, title: &str, created_at: &str) {
        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
            .bind(id)
            .bind(title)
            .bind(created_at)
            .bind(created_at)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn add_segment(pool: &SqlitePool, id: &str, meeting_id: &str, text: &str) {
        sqlx::query(
            "INSERT INTO transcripts (id, meeting_id, transcript, timestamp) VALUES (?, ?, ?, '00:01')",
        )
        .bind(id)
        .bind(meeting_id)
        .bind(text)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn ids(pool: &SqlitePool, query: &str) -> Vec<String> {
        search_meetings(pool, query)
            .await
            .unwrap()
            .into_iter()
            .map(|m| m.meeting_id)
            .collect()
    }

    #[tokio::test]
    async fn finds_words_anywhere_in_a_meeting() {
        let pool = pool().await;
        add_meeting(&pool, "a", "Weekly sync", "2026-01-02T10:00:00Z").await;
        add_segment(&pool, "a1", "a", "We moved the launch to March.").await;
        add_segment(&pool, "a2", "a", "The budget is approved.").await;
        add_meeting(&pool, "b", "Budget review", "2026-01-03T10:00:00Z").await;

        // Both words, in different segments.
        assert_eq!(ids(&pool, "launch budget").await, vec!["a"]);
        // Title and transcript, newest first; part of a word, any case.
        assert_eq!(ids(&pool, "BUDG").await, vec!["b", "a"]);
        assert!(ids(&pool, "launch roadmap").await.is_empty());
    }

    #[tokio::test]
    async fn short_words_and_accents() {
        let pool = pool().await;
        add_meeting(&pool, "a", "Planning", "2026-01-02T10:00:00Z").await;
        add_segment(&pool, "a1", "a", "Q3 targets for the café in Zürich.").await;

        assert_eq!(ids(&pool, "q3").await, vec!["a"]);
        assert_eq!(ids(&pool, "cafe zurich").await, vec!["a"]);
        // LIKE wildcards are matched literally.
        assert!(ids(&pool, "%").await.is_empty());
        // FTS5 syntax is matched literally too.
        assert!(ids(&pool, "\"a OR b\" NEAR(").await.is_empty());
    }

    #[tokio::test]
    async fn index_follows_edits_and_deletes() {
        let pool = pool().await;
        add_meeting(&pool, "a", "Standup", "2026-01-02T10:00:00Z").await;
        add_segment(&pool, "a1", "a", "Old wording").await;
        assert_eq!(ids(&pool, "wording").await, vec!["a"]);

        sqlx::query("UPDATE transcripts SET transcript = 'New phrasing' WHERE id = 'a1'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(ids(&pool, "wording").await.is_empty());
        assert_eq!(ids(&pool, "phrasing").await, vec!["a"]);

        sqlx::query("UPDATE meetings SET title = 'Retro' WHERE id = 'a'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(ids(&pool, "standup").await.is_empty());
        assert_eq!(ids(&pool, "retro").await, vec!["a"]);

        sqlx::query("DELETE FROM transcripts WHERE meeting_id = 'a'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM meetings WHERE id = 'a'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(ids(&pool, "retro").await.is_empty());
        let (left,): (i64,) = sqlx::query_as("SELECT count(*) FROM search_docs")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(left, 0);
    }

    #[tokio::test]
    async fn summaries_are_searched_as_markdown_text() {
        let pool = pool().await;
        add_meeting(&pool, "a", "Kickoff", "2026-01-02T10:00:00Z").await;
        sqlx::query(
            "INSERT INTO summary_processes (meeting_id, status, created_at, updated_at, result)
             VALUES ('a', 'completed', 'now', 'now', ?)",
        )
        .bind(r###"{"markdown":"## Decisions\n**Hire** two designers","summary_json":[]}"###)
        .execute(&pool)
        .await
        .unwrap();

        let found = search_meetings(&pool, "designers").await.unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].source, "summary");
        assert_eq!(found[0].context, "Decisions Hire two designers");
        // JSON keys are not indexed.
        assert!(ids(&pool, "summary_json").await.is_empty());
    }

    #[test]
    fn context_is_cut_on_characters_not_bytes() {
        let body = format!("{}Zürich budget{}", "ü".repeat(80), "é".repeat(80));
        let context = context_around_match(&body, &["budget".to_string()], false);
        assert!(context.starts_with('…') && context.ends_with('…'));
        assert!(context.contains("Zürich budget"));
    }

    #[test]
    fn repeated_words_count_once() {
        assert_eq!(terms("plan Plan  launch"), vec!["plan", "launch"]);
    }
}

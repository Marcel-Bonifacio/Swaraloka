//! Ask: answers a question about past meetings from their transcripts and summaries.
//!
//! The passages that match the question best are found in the database (`passages`), then
//! the summary model answers from them and cites them by number. Only the built-in model
//! and Ollama are used, so the question and the meetings stay on this computer.

pub mod passages;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use log::info;
use serde::Serialize;
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool};
use tauri::{AppHandle, Manager, Runtime};
use tokio_util::sync::CancellationToken;

use crate::database::repositories::setting::SettingsRepository;
use crate::state::AppState;
use crate::summary::llm_client::{generate_summary, LLMProvider};
use crate::summary::processor::clean_llm_markdown_detailed;
use passages::{Kind, Passage, Piece};

const MAX_QUESTION_CHARS: usize = 500;
/// Meetings whose passages are read for one question, at most.
const MAX_MEETINGS: i64 = 40;
/// Passages given to the model, at most.
const MAX_PASSAGES: usize = 8;
/// Tokens of passages, at most: more makes a local model slow to answer.
const MAX_PASSAGE_TOKENS: usize = 3_000;

/// The question being answered, so it can be stopped. The number tells questions apart.
static CURRENT: LazyLock<Mutex<Option<(u64, CancellationToken)>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskSource {
    /// The number the answer cites it by.
    pub number: usize,
    pub cited: bool,
    #[serde(flatten)]
    pub passage: Passage,
}

#[derive(Debug, Serialize)]
pub struct AskAnswer {
    /// Empty when no meeting matched the question.
    pub answer: String,
    pub sources: Vec<AskSource>,
}

fn like_clause(qb: &mut QueryBuilder<'_, Sqlite>, column: &str, terms: &[String]) {
    qb.push("(");
    for (i, term) in terms.iter().enumerate() {
        if i > 0 {
            qb.push(" OR ");
        }
        // Terms are letters, digits and apostrophes only, so they hold no LIKE wildcards.
        qb.push(column)
            .push(" LIKE ")
            .push_bind(format!("%{}%", passages::search_fragment(term)));
    }
    qb.push(")");
}

const SUMMARY_MARKDOWN: &str =
    "CASE WHEN json_valid(s.result) THEN json_extract(s.result, '$.markdown') END";

/// The meetings most likely to answer the question: the most transcript lines or a
/// summary that mention its words.
async fn candidate_meetings(
    pool: &SqlitePool,
    terms: &[String],
) -> Result<Vec<String>, sqlx::Error> {
    let mut qb = QueryBuilder::<Sqlite>::new(
        "SELECT meeting_id FROM (SELECT t.meeting_id, COUNT(*) AS hits FROM transcripts t WHERE ",
    );
    like_clause(&mut qb, "t.transcript", terms);
    qb.push(" GROUP BY t.meeting_id UNION ALL SELECT s.meeting_id, 5 AS hits FROM summary_processes s WHERE s.status = 'completed' AND ");
    like_clause(&mut qb, SUMMARY_MARKDOWN, terms);
    qb.push(") GROUP BY meeting_id ORDER BY SUM(hits) DESC LIMIT ")
        .push_bind(MAX_MEETINGS);
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows.iter().map(|r| r.get::<String, _>(0)).collect())
}

/// Every transcript line and summary paragraph of these meetings, in order.
async fn load_pieces(pool: &SqlitePool, ids: &[String]) -> Result<Vec<Piece>, sqlx::Error> {
    let mut qb = QueryBuilder::<Sqlite>::new(
        "SELECT t.meeting_id, m.title, m.created_at, t.transcript, t.audio_start_time \
         FROM transcripts t JOIN meetings m ON m.id = t.meeting_id WHERE t.meeting_id IN (",
    );
    let mut list = qb.separated(", ");
    for id in ids {
        list.push_bind(id.clone());
    }
    qb.push(") ORDER BY t.meeting_id, t.audio_start_time, t.timestamp");
    let mut pieces: Vec<Piece> = qb
        .build()
        .fetch_all(pool)
        .await?
        .iter()
        .map(|r| Piece {
            meeting_id: r.get(0),
            meeting_title: r.get(1),
            meeting_date: r.get(2),
            kind: Kind::Transcript,
            at_seconds: r.get(4),
            text: r.get(3),
        })
        .collect();

    let mut qb = QueryBuilder::<Sqlite>::new("SELECT s.meeting_id, m.title, m.created_at, ");
    qb.push(SUMMARY_MARKDOWN).push(
        " FROM summary_processes s JOIN meetings m ON m.id = s.meeting_id \
         WHERE s.status = 'completed' AND s.meeting_id IN (",
    );
    let mut list = qb.separated(", ");
    for id in ids {
        list.push_bind(id.clone());
    }
    qb.push(")");
    for row in qb.build().fetch_all(pool).await? {
        let Some(markdown) = row.get::<Option<String>, _>(3) else {
            continue;
        };
        for paragraph in passages::summary_paragraphs(&markdown) {
            pieces.push(Piece {
                meeting_id: row.get(0),
                meeting_title: row.get(1),
                meeting_date: row.get(2),
                kind: Kind::Summary,
                at_seconds: None,
                text: paragraph,
            });
        }
    }
    Ok(pieces)
}

/// Tokens of passages the model can take with room left for the question and the answer.
async fn passage_budget(
    provider: &LLMProvider,
    model: &str,
    ollama_endpoint: Option<&str>,
) -> usize {
    let room = match provider {
        LLMProvider::BuiltInAI => crate::summary::summary_engine::models::get_model_by_name(model)
            .map(|def| {
                let tier = crate::memory_tier::active_profile();
                let context = def.context_size.min(tier.summary_context_tokens) as usize;
                context.saturating_sub(tier.summary_max_output_tokens.max(0) as usize)
            })
            .unwrap_or(2_048),
        _ => crate::summary::service::ollama_context_size(model, ollama_endpoint)
            .await
            .unwrap_or(4_096)
            .saturating_sub(1_024),
    };
    room.saturating_sub(400).clamp(600, MAX_PASSAGE_TOKENS)
}

/// Answers a question about past meetings, citing the passages it comes from.
#[tauri::command]
pub async fn api_ask_meetings<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    question: String,
) -> Result<AskAnswer, String> {
    let question = question.trim().to_string();
    if question.is_empty() {
        return Err("Type a question first.".to_string());
    }
    if question.chars().count() > MAX_QUESTION_CHARS {
        return Err(format!(
            "Keep the question under {} characters.",
            MAX_QUESTION_CHARS
        ));
    }
    let terms = passages::query_terms(&question);
    if terms.is_empty() {
        return Err(
            "Add a word or two about what you're looking for, like a name or a topic.".to_string(),
        );
    }

    let pool = state.db_manager.pool();
    let config = SettingsRepository::get_model_config(pool)
        .await
        .map_err(|e| format!("Couldn't read the summary settings: {}", e))?
        .ok_or_else(|| "Choose a summary model in Settings first.".to_string())?;
    let provider = LLMProvider::from_str(&config.provider)?;
    if !matches!(provider, LLMProvider::BuiltInAI | LLMProvider::Ollama) {
        return Err(
            "Answers are worked out on this computer, so they need the built-in summary model or Ollama. \
             Choose one in Settings > Summary."
                .to_string(),
        );
    }
    // The summary model and the speech model are not loaded at the same time.
    if crate::audio::recording_commands::is_recording().await {
        return Err("You can ask once the recording stops.".to_string());
    }

    let ids = candidate_meetings(pool, &terms)
        .await
        .map_err(|e| format!("Couldn't search your meetings: {}", e))?;
    if ids.is_empty() {
        return Ok(AskAnswer {
            answer: String::new(),
            sources: vec![],
        });
    }
    let pieces = load_pieces(pool, &ids)
        .await
        .map_err(|e| format!("Couldn't read your meetings: {}", e))?;
    let ranked = passages::rank(passages::passages(pieces), &terms);
    let budget = passage_budget(&provider, &config.model, config.ollama_endpoint.as_deref()).await;
    let picked = passages::pick(ranked, budget, MAX_PASSAGES);
    if picked.is_empty() {
        return Ok(AskAnswer {
            answer: String::new(),
            sources: vec![],
        });
    }
    info!(
        "Ask: {} passages from {} candidate meetings, budget {} tokens",
        picked.len(),
        ids.len(),
        budget
    );

    // A new question stops the one before it.
    let token = CancellationToken::new();
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    if let Some((_, previous)) = CURRENT
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .replace((id, token.clone()))
    {
        previous.cancel();
    }
    let _builtin = (provider == LLMProvider::BuiltInAI)
        .then(crate::summary::summary_engine::client::SummaryInProgress::begin);
    let app_data_dir = app.path().app_data_dir().ok();
    let result = generate_summary(
        &reqwest::Client::new(),
        &provider,
        &config.model,
        "",
        passages::SYSTEM_PROMPT,
        &passages::prompt(&question, &picked),
        config.ollama_endpoint.as_deref(),
        None,
        None,
        None,
        None,
        app_data_dir.as_ref(),
        Some(&token),
    )
    .await;
    {
        let mut current = CURRENT.lock().unwrap_or_else(|p| p.into_inner());
        if current
            .as_ref()
            .is_some_and(|(current_id, _)| *current_id == id)
        {
            *current = None;
        }
    }
    if token.is_cancelled() {
        return Err("Stopped.".to_string());
    }
    let answer = clean_llm_markdown_detailed(&result?.content).markdown;
    if answer.trim().is_empty() {
        return Err(
            "The summary model gave no answer. Try again or rephrase the question.".to_string(),
        );
    }
    let cited = passages::cited(&answer, picked.len());
    let sources = picked
        .into_iter()
        .enumerate()
        .map(|(i, passage)| AskSource {
            number: i + 1,
            cited: cited.contains(&(i + 1)),
            passage,
        })
        .collect();
    Ok(AskAnswer { answer, sources })
}

/// Stops the answer being worked out, if any.
#[tauri::command]
pub async fn api_ask_cancel() -> Result<(), String> {
    if let Some((_, token)) = CURRENT.lock().unwrap_or_else(|p| p.into_inner()).take() {
        token.cancel();
    }
    Ok(())
}

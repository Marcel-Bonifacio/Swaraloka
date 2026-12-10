//! Speaker names. Live lines are marked as yours or the other people's from which side of
//! the call they came from (`audio::speaker_source`). After a meeting, the voice model groups
//! the other lines by voice ("Speaker 1", "Speaker 2"); naming a group remembers that
//! person's voice, so later meetings recognise them. Everything runs on this computer.

pub mod features;
pub mod grouping;
pub mod model;
pub mod names;

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use sqlx::{Row, SqlitePool};
use tauri::{AppHandle, Emitter, Runtime};

use crate::state::AppState;
use grouping::{blend, centroid, from_blob, plan, to_blob, Who};

static FINDING: AtomicBool = AtomicBool::new(false);

/// The id of you in `people`.
pub const ME: &str = "me";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    downloaded: bool,
    downloading: bool,
    size_bytes: u64,
}

#[tauri::command]
pub async fn speakers_model_status<R: Runtime>(app: AppHandle<R>) -> Result<ModelStatus, String> {
    Ok(ModelStatus {
        downloaded: model::is_downloaded(&app),
        downloading: model::is_downloading(),
        size_bytes: model::MODEL_BYTES,
    })
}

#[derive(Clone, Serialize)]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
}

/// Downloads the voice model. Progress arrives as `speaker-model-progress` events.
#[tauri::command]
pub async fn speakers_download_model<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let emitter = app.clone();
    let last_percent = std::sync::atomic::AtomicU64::new(u64::MAX);
    model::download(&app, move |downloaded, total| {
        let percent = downloaded * 100 / total.max(1);
        if last_percent.swap(percent, Ordering::Relaxed) != percent {
            let _ = emitter.emit(
                "speaker-model-progress",
                DownloadProgress { downloaded, total },
            );
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn speakers_delete_model<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if model::is_downloading() || FINDING.load(Ordering::SeqCst) {
        return Err("The voice model is in use. Try again in a moment.".into());
    }
    model::delete(&app).map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindResult {
    /// Lines long enough to tell whose voice they are.
    lines: usize,
    /// Unnamed voices found.
    speakers: usize,
    /// Voices recognised as people named before.
    recognised: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpeakersUpdated {
    meeting_id: String,
}

struct Line {
    id: String,
    start: f64,
    end: f64,
}

/// Groups a meeting's lines by voice from its saved audio. Your microphone lines and lines
/// already given a name are left as they are.
#[tauri::command]
pub async fn api_find_speakers<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting_id: String,
) -> Result<FindResult, String> {
    if crate::audio::recording_commands::is_recording().await {
        return Err("Speakers can be found once the recording stops.".into());
    }
    if !model::is_downloaded(&app) {
        return Err("Download the voice model in Settings › Transcription first.".into());
    }
    if FINDING.swap(true, Ordering::SeqCst) {
        return Err("Already finding speakers. Try again when it's done.".into());
    }
    let result = match model::model_path(&app) {
        Ok(path) => find_speakers(path, state.db_manager.pool(), &meeting_id).await,
        Err(e) => Err(e),
    };
    FINDING.store(false, Ordering::SeqCst);
    let result = result.map_err(|e| e.to_string())?;
    let _ = app.emit("speakers-updated", SpeakersUpdated { meeting_id });
    Ok(result)
}

async fn find_speakers(
    model_path: std::path::PathBuf,
    pool: &SqlitePool,
    meeting_id: &str,
) -> anyhow::Result<FindResult> {
    let folder: Option<String> =
        sqlx::query_scalar("SELECT folder_path FROM meetings WHERE id = ?")
            .bind(meeting_id)
            .fetch_optional(pool)
            .await?
            .flatten();
    let folder = folder.ok_or_else(|| anyhow::anyhow!("This meeting has no saved audio."))?;
    let audio_path = crate::audio::retranscription::find_audio_file(std::path::Path::new(&folder))
        .map_err(|_| anyhow::anyhow!("This meeting has no saved audio."))?;

    let rows = sqlx::query(
        "SELECT id, audio_start_time, audio_end_time FROM transcripts
         WHERE meeting_id = ? AND speaker_id IS NULL AND COALESCE(speaker, '') <> 'mic'
           AND audio_start_time IS NOT NULL AND audio_end_time IS NOT NULL
         ORDER BY audio_start_time",
    )
    .bind(meeting_id)
    .fetch_all(pool)
    .await?;
    let lines: Vec<Line> = rows
        .iter()
        .map(|r| Line {
            id: r.get("id"),
            start: r.get::<f64, _>("audio_start_time"),
            end: r.get::<f64, _>("audio_end_time"),
        })
        .filter(|l| l.end - l.start >= 1.0)
        .collect();

    let people_rows = sqlx::query("SELECT id, voice FROM people WHERE voice IS NOT NULL")
        .fetch_all(pool)
        .await?;
    let people: Vec<(String, Vec<f32>)> = people_rows
        .iter()
        .filter_map(|r| {
            let blob: Vec<u8> = r.get("voice");
            Some((r.get("id"), from_blob(&blob)?))
        })
        .collect();

    let spans: Vec<(f64, f64)> = lines.iter().map(|l| (l.start, l.end)).collect();
    let people_voices: Vec<Vec<f32>> = people.iter().map(|(_, v)| v.clone()).collect();
    // Decoding, the voice model and grouping are CPU work, kept off the async runtime.
    let (voices, decided): (Vec<Option<Vec<f32>>>, Vec<Who>) =
        tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
            let audio = crate::audio::decoder::decode_audio_file(&audio_path)?.to_whisper_format();
            let mut voice_model = model::VoiceModel::load(&model_path)?;
            let voices = spans
                .iter()
                .map(|&(start, end)| {
                    let from = ((start * 16_000.0) as usize).min(audio.len());
                    let to = ((end * 16_000.0) as usize).min(audio.len());
                    voice_model.voice(&audio[from..to])
                })
                .collect::<anyhow::Result<Vec<_>>>()?;
            let heard: Vec<(Vec<f32>, f32)> = spans
                .iter()
                .zip(&voices)
                .filter_map(|(&(start, end), v)| Some((v.clone()?, (end - start) as f32)))
                .collect();
            let line_voices: Vec<Vec<f32>> = heard.iter().map(|(v, _)| v.clone()).collect();
            let lengths: Vec<f32> = heard.iter().map(|(_, l)| *l).collect();
            let decided = plan(&line_voices, &lengths, &people_voices);
            Ok((voices, decided))
        })
        .await??;

    let mut kept: Vec<(&Line, Vec<f32>)> = vec![];
    for (line, voice) in lines.iter().zip(voices) {
        if let Some(voice) = voice {
            kept.push((line, voice));
        }
    }

    let mut tx = pool.begin().await?;
    // Earlier unnamed groups are replaced by this run. Lines named while it ran keep their name.
    sqlx::query(
        "UPDATE transcripts SET speaker_group = NULL WHERE meeting_id = ? AND speaker_id IS NULL",
    )
    .bind(meeting_id)
    .execute(&mut *tx)
    .await?;
    let mut speakers = std::collections::HashSet::new();
    let mut recognised = std::collections::HashSet::new();
    for ((line, voice), who) in kept.iter().zip(&decided) {
        let (person, group) = match who {
            Who::Person(p) => {
                recognised.insert(*p);
                (Some(people[*p].0.clone()), None)
            }
            Who::Speaker(n) => {
                speakers.insert(*n);
                (None, Some(*n))
            }
        };
        sqlx::query(
            "UPDATE transcripts SET voice = ?, speaker_id = ?, speaker_group = ?
             WHERE id = ? AND speaker_id IS NULL",
        )
        .bind(to_blob(voice))
        .bind(person)
        .bind(group)
        .bind(&line.id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    log::info!(
        "Speakers found: {} lines, {} unnamed voices, {} recognised",
        kept.len(),
        speakers.len(),
        recognised.len()
    );
    Ok(FindResult {
        lines: kept.len(),
        speakers: speakers.len(),
        recognised: recognised.len(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    id: String,
    name: String,
    /// Whether their voice is known, so later meetings can recognise them.
    knows_voice: bool,
    /// Lines they said, across all meetings.
    lines: i64,
}

#[tauri::command]
pub async fn api_list_people(state: tauri::State<'_, AppState>) -> Result<Vec<Person>, String> {
    list_people(state.db_manager.pool())
        .await
        .map_err(|e| e.to_string())
}

async fn list_people(pool: &SqlitePool) -> Result<Vec<Person>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT p.id, p.name, p.voice IS NOT NULL AS knows_voice,
                (SELECT COUNT(*) FROM transcripts t WHERE t.speaker_id = p.id)
                + CASE WHEN p.id = 'me' THEN (SELECT COUNT(*) FROM transcripts t
                    WHERE t.speaker_id IS NULL AND t.speaker = 'mic') ELSE 0 END AS lines
         FROM people p
         ORDER BY p.id <> 'me', p.name COLLATE NOCASE",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| Person {
            id: r.get("id"),
            name: r.get("name"),
            knows_voice: r.get::<i64, _>("knows_voice") != 0,
            lines: r.get("lines"),
        })
        .collect())
}

/// The person with this name, created if new. Names are matched ignoring case.
async fn person_named(tx: &mut sqlx::SqliteConnection, name: &str) -> Result<String, sqlx::Error> {
    if let Some(id) =
        sqlx::query_scalar::<_, String>("SELECT id FROM people WHERE name = ? COLLATE NOCASE")
            .bind(name)
            .fetch_optional(&mut *tx)
            .await?
    {
        return Ok(id);
    }
    let id = format!("person-{}", uuid::Uuid::new_v4());
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("INSERT INTO people (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .bind(&id)
        .bind(name)
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
    Ok(id)
}

/// The lines a name is given to: an unnamed voice in a meeting, one person's lines in a
/// meeting, or one line.
enum Target {
    Group(i64),
    Person(String),
    Line(String),
}

impl Target {
    fn filter(&self) -> &'static str {
        match self {
            Target::Group(_) => "meeting_id = ? AND speaker_group = ? AND speaker_id IS NULL",
            Target::Person(_) => "meeting_id = ? AND speaker_id = ?",
            Target::Line(_) => "meeting_id = ? AND id = ?",
        }
    }

    fn bind<'q>(
        &'q self,
        query: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
        meeting_id: &'q str,
    ) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>> {
        let query = query.bind(meeting_id);
        match self {
            Target::Group(g) => query.bind(*g),
            Target::Person(id) | Target::Line(id) => query.bind(id.as_str()),
        }
    }
}

/// Names an unnamed voice in a meeting (`group`), everything one person said in a meeting
/// (`person_id`, to fix a wrong match), or one line (`transcript_id`). An empty name takes the
/// name away from a line or a person's lines, so they show the side of the call they came
/// from. Naming teaches Swaraloka the person's voice.
#[tauri::command]
pub async fn api_name_speaker<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    meeting_id: String,
    group: Option<i64>,
    person_id: Option<String>,
    transcript_id: Option<String>,
    name: String,
) -> Result<(), String> {
    let target = match (group, person_id, transcript_id) {
        (Some(g), None, None) => Target::Group(g),
        (None, Some(id), None) => Target::Person(id),
        (None, None, Some(id)) => Target::Line(id),
        _ => return Err("Choose a speaker or a line to name.".into()),
    };
    name_speaker(state.db_manager.pool(), &meeting_id, &target, &name)
        .await
        .map_err(|e| e.to_string())?;
    let _ = app.emit("speakers-updated", SpeakersUpdated { meeting_id });
    Ok(())
}

async fn name_speaker(
    pool: &SqlitePool,
    meeting_id: &str,
    target: &Target,
    name: &str,
) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;
    let Some(name) = names::clean_name(name) else {
        if matches!(target, Target::Group(_)) {
            anyhow::bail!("Type a name.");
        }
        let sql = format!(
            "UPDATE transcripts SET speaker_id = NULL, speaker_group = NULL WHERE {}",
            target.filter()
        );
        target
            .bind(sqlx::query(&sql), meeting_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(());
    };

    let person = person_named(&mut *tx, &name).await?;
    let select = format!(
        "SELECT voice, speaker_id, audio_start_time, audio_end_time FROM transcripts WHERE {}",
        target.filter()
    );
    let rows = target
        .bind(sqlx::query(&select), meeting_id)
        .fetch_all(&mut *tx)
        .await?;
    if rows.is_empty() {
        anyhow::bail!("Those lines aren't in this meeting any more.");
    }
    // Lines that already belong to this person don't count their voice again.
    let heard: Vec<(Vec<f32>, f32)> = rows
        .iter()
        .filter(|r| r.get::<Option<String>, _>("speaker_id").as_deref() != Some(person.as_str()))
        .filter_map(|r| {
            let blob: Option<Vec<u8>> = r.get("voice");
            let start: Option<f64> = r.get("audio_start_time");
            let end: Option<f64> = r.get("audio_end_time");
            let length = (end.unwrap_or(0.0) - start.unwrap_or(0.0)).max(0.1) as f32;
            Some((from_blob(&blob?)?, length))
        })
        .collect();

    let update = format!(
        "UPDATE transcripts SET speaker_id = ?, speaker_group = NULL WHERE {}",
        target.filter()
    );
    target
        .bind(sqlx::query(&update).bind(person.as_str()), meeting_id)
        .execute(&mut *tx)
        .await?;

    if !heard.is_empty() {
        let new = centroid(heard.iter().map(|(v, l)| (v.as_slice(), *l)));
        let old = sqlx::query("SELECT voice, voice_lines FROM people WHERE id = ?")
            .bind(&person)
            .fetch_one(&mut *tx)
            .await?;
        let old_voice: Option<Vec<u8>> = old.get("voice");
        let old_lines: i64 = old.get("voice_lines");
        let old_voice = old_voice.as_deref().and_then(from_blob);
        let voice = blend(
            old_voice.as_deref().map(|v| (v, old_lines.max(0) as u32)),
            &new,
            heard.len() as u32,
        );
        sqlx::query("UPDATE people SET voice = ?, voice_lines = voice_lines + ?, updated_at = ? WHERE id = ?")
            .bind(to_blob(&voice))
            .bind(heard.len() as i64)
            .bind(chrono::Utc::now().to_rfc3339())
            .bind(&person)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[tauri::command]
pub async fn api_rename_person(
    state: tauri::State<'_, AppState>,
    id: String,
    name: String,
) -> Result<(), String> {
    let name = names::clean_name(&name).ok_or("Type a name.")?;
    let pool = state.db_manager.pool();
    let taken: Option<String> =
        sqlx::query_scalar("SELECT id FROM people WHERE name = ? COLLATE NOCASE AND id <> ?")
            .bind(&name)
            .bind(&id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
    if taken.is_some() {
        return Err(format!("Someone is already called {name}."));
    }
    let done = sqlx::query("UPDATE people SET name = ?, updated_at = ? WHERE id = ?")
        .bind(&name)
        .bind(chrono::Utc::now().to_rfc3339())
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    if done.rows_affected() == 0 {
        return Err("That person no longer exists.".into());
    }
    Ok(())
}

/// Forgets a person and their voice. Their lines go back to showing the side of the call
/// they came from. You can't be deleted, but your voice can be forgotten.
#[tauri::command]
pub async fn api_delete_person(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = state.db_manager.pool();
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    if id == ME {
        sqlx::query("UPDATE people SET voice = NULL, voice_lines = 0 WHERE id = ?")
            .bind(ME)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    } else {
        sqlx::query("UPDATE transcripts SET speaker_id = NULL WHERE speaker_id = ?")
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        sqlx::query("DELETE FROM people WHERE id = ?")
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())
}

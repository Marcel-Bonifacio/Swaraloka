//! Folders for organizing meetings in the sidebar.
//!
//! A folder can sit inside another folder, and a meeting is in at most one
//! folder (`meetings.folder_id`, NULL for the top level). This is unrelated to
//! `meetings.folder_path`, the recording's folder on disk.

use std::collections::HashMap;

use chrono::Utc;
use serde::Serialize;
use sqlx::{FromRow, SqliteConnection, SqlitePool};

/// Longest folder name, in characters.
pub const MAX_FOLDER_NAME: usize = 80;
/// Most levels of folders, counting the top level as 1.
pub const MAX_FOLDER_DEPTH: usize = 8;
/// Most meetings moved in one call.
pub const MAX_MEETINGS_PER_MOVE: usize = 1000;

#[derive(Debug, Clone, Serialize, FromRow, PartialEq)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub created_at: String,
}

/// A meeting as the sidebar lists it.
#[derive(Debug, Clone, FromRow)]
pub struct MeetingListRow {
    pub id: String,
    pub title: String,
    pub created_at: crate::database::models::DateTimeUtc,
    pub folder_id: Option<String>,
    /// End of the last transcript segment, in seconds from the start of the recording.
    pub duration: Option<f64>,
}

#[derive(Debug, PartialEq)]
pub enum FolderError {
    Invalid(String),
    NotFound,
    Db(String),
}

impl std::fmt::Display for FolderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FolderError::Invalid(message) => write!(f, "{}", message),
            FolderError::NotFound => write!(f, "That folder no longer exists."),
            FolderError::Db(message) => write!(f, "Database error: {}", message),
        }
    }
}

impl From<sqlx::Error> for FolderError {
    fn from(e: sqlx::Error) -> Self {
        FolderError::Db(e.to_string())
    }
}

/// Trims a folder name and checks it. Control characters are removed.
pub fn clean_folder_name(name: &str) -> Result<String, FolderError> {
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    let name = name.trim();
    if name.is_empty() {
        return Err(FolderError::Invalid("Add a name.".to_string()));
    }
    if name.chars().count() > MAX_FOLDER_NAME {
        return Err(FolderError::Invalid(format!(
            "Use a name of up to {} characters.",
            MAX_FOLDER_NAME
        )));
    }
    Ok(name.to_string())
}

/// Each folder's parent, by id.
type Parents = HashMap<String, Option<String>>;

/// Levels from the top down to `id`: 1 for a top-level folder.
fn depth_of(parents: &Parents, id: &str) -> usize {
    let mut depth = 0;
    let mut current = Some(id.to_string());
    while let Some(folder) = current {
        depth += 1;
        if depth > parents.len() + 1 {
            break; // A cycle in stored data; stop rather than loop forever.
        }
        current = parents.get(&folder).cloned().flatten();
    }
    depth
}

/// Levels from `id` down to its deepest subfolder: 1 when it has none.
fn height_of(parents: &Parents, id: &str) -> usize {
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for (child, parent) in parents {
        if let Some(parent) = parent {
            children
                .entry(parent.as_str())
                .or_default()
                .push(child.as_str());
        }
    }
    let mut height = 0;
    let mut level = vec![id];
    while !level.is_empty() && height <= parents.len() {
        height += 1;
        level = level
            .iter()
            .flat_map(|f| children.get(f).cloned().unwrap_or_default())
            .collect();
    }
    height
}

/// True when `new_parent` is `folder` itself or one of its subfolders.
fn is_inside(parents: &Parents, folder: &str, new_parent: &str) -> bool {
    let mut current = Some(new_parent.to_string());
    let mut steps = 0;
    while let Some(f) = current {
        if f == folder {
            return true;
        }
        steps += 1;
        if steps > parents.len() {
            return true; // A cycle in stored data: refuse the move.
        }
        current = parents.get(&f).cloned().flatten();
    }
    false
}

/// Checks that `folder` (None when creating a new one) can be put inside `new_parent`.
fn check_placement(
    parents: &Parents,
    folder: Option<&str>,
    new_parent: Option<&str>,
) -> Result<(), FolderError> {
    let Some(new_parent) = new_parent else {
        return Ok(()); // The top level always works.
    };
    if !parents.contains_key(new_parent) {
        return Err(FolderError::NotFound);
    }
    if let Some(folder) = folder {
        if is_inside(parents, folder, new_parent) {
            return Err(FolderError::Invalid(
                "A folder can't go inside itself or one of its own folders.".to_string(),
            ));
        }
    }
    let height = folder.map(|f| height_of(parents, f)).unwrap_or(1);
    if depth_of(parents, new_parent) + height > MAX_FOLDER_DEPTH {
        return Err(FolderError::Invalid(format!(
            "Folders can be nested up to {} levels.",
            MAX_FOLDER_DEPTH
        )));
    }
    Ok(())
}

async fn load_parents(conn: &mut SqliteConnection) -> Result<Parents, sqlx::Error> {
    let rows: Vec<(String, Option<String>)> = sqlx::query_as("SELECT id, parent_id FROM folders")
        .fetch_all(conn)
        .await?;
    Ok(rows.into_iter().collect())
}

pub struct FolderRepository;

impl FolderRepository {
    pub async fn list(pool: &SqlitePool) -> Result<Vec<Folder>, FolderError> {
        Ok(sqlx::query_as::<_, Folder>(
            "SELECT id, name, parent_id, created_at FROM folders ORDER BY name COLLATE NOCASE, created_at",
        )
        .fetch_all(pool)
        .await?)
    }

    pub async fn create(
        pool: &SqlitePool,
        name: &str,
        parent_id: Option<&str>,
    ) -> Result<Folder, FolderError> {
        let name = clean_folder_name(name)?;
        let mut tx = pool.begin().await?;
        let parents = load_parents(&mut tx).await?;
        check_placement(&parents, None, parent_id)?;
        let folder = Folder {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            parent_id: parent_id.map(str::to_string),
            created_at: Utc::now().to_rfc3339(),
        };
        sqlx::query("INSERT INTO folders (id, name, parent_id, created_at) VALUES (?, ?, ?, ?)")
            .bind(&folder.id)
            .bind(&folder.name)
            .bind(&folder.parent_id)
            .bind(&folder.created_at)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(folder)
    }

    pub async fn rename(pool: &SqlitePool, id: &str, name: &str) -> Result<(), FolderError> {
        let name = clean_folder_name(name)?;
        let result = sqlx::query("UPDATE folders SET name = ? WHERE id = ?")
            .bind(&name)
            .bind(id)
            .execute(pool)
            .await?;
        if result.rows_affected() == 0 {
            return Err(FolderError::NotFound);
        }
        Ok(())
    }

    /// Moves a folder, with everything in it, inside `parent_id` (None: the top level).
    pub async fn move_folder(
        pool: &SqlitePool,
        id: &str,
        parent_id: Option<&str>,
    ) -> Result<(), FolderError> {
        let mut tx = pool.begin().await?;
        let parents = load_parents(&mut tx).await?;
        if !parents.contains_key(id) {
            return Err(FolderError::NotFound);
        }
        check_placement(&parents, Some(id), parent_id)?;
        sqlx::query("UPDATE folders SET parent_id = ? WHERE id = ?")
            .bind(parent_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Deletes a folder. Its meetings and subfolders move to the folder that held it,
    /// so no meeting is ever deleted with a folder.
    pub async fn delete(pool: &SqlitePool, id: &str) -> Result<(), FolderError> {
        let mut tx = pool.begin().await?;
        let parent: Option<(Option<String>,)> =
            sqlx::query_as("SELECT parent_id FROM folders WHERE id = ?")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        let Some((parent,)) = parent else {
            return Err(FolderError::NotFound);
        };
        sqlx::query("UPDATE folders SET parent_id = ? WHERE parent_id = ?")
            .bind(&parent)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE meetings SET folder_id = ? WHERE folder_id = ?")
            .bind(&parent)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM folders WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Puts meetings in a folder (None: the top level). Returns how many moved.
    pub async fn move_meetings(
        pool: &SqlitePool,
        meeting_ids: &[String],
        folder_id: Option<&str>,
    ) -> Result<u64, FolderError> {
        if meeting_ids.len() > MAX_MEETINGS_PER_MOVE {
            return Err(FolderError::Invalid(format!(
                "Move up to {} meetings at a time.",
                MAX_MEETINGS_PER_MOVE
            )));
        }
        let mut tx = pool.begin().await?;
        if let Some(folder_id) = folder_id {
            let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM folders WHERE id = ?")
                .bind(folder_id)
                .fetch_optional(&mut *tx)
                .await?;
            if exists.is_none() {
                return Err(FolderError::NotFound);
            }
        }
        let mut moved = 0;
        for meeting_id in meeting_ids {
            moved += sqlx::query("UPDATE meetings SET folder_id = ? WHERE id = ?")
                .bind(folder_id)
                .bind(meeting_id)
                .execute(&mut *tx)
                .await?
                .rows_affected();
        }
        tx.commit().await?;
        Ok(moved)
    }

    /// Every meeting, newest first, with its folder and length.
    pub async fn list_meetings(pool: &SqlitePool) -> Result<Vec<MeetingListRow>, sqlx::Error> {
        sqlx::query_as::<_, MeetingListRow>(
            "SELECT m.id, m.title, m.created_at, m.folder_id, d.duration
             FROM meetings m
             LEFT JOIN (
                 SELECT meeting_id, MAX(audio_end_time) AS duration
                 FROM transcripts GROUP BY meeting_id
             ) d ON d.meeting_id = m.id
             ORDER BY m.created_at DESC",
        )
        .fetch_all(pool)
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    fn parents(pairs: &[(&str, Option<&str>)]) -> Parents {
        pairs
            .iter()
            .map(|(id, parent)| (id.to_string(), parent.map(str::to_string)))
            .collect()
    }

    async fn pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .unwrap();
        for sql in [
            include_str!("../../../migrations/20250916100000_initial_schema.sql"),
            include_str!("../../../migrations/20251006000000_add_audio_sync_fields.sql"),
            include_str!("../../../migrations/20261212000000_add_folders.sql"),
        ] {
            sqlx::raw_sql(sql).execute(&pool).await.unwrap();
        }
        for (id, created) in [
            ("m1", "2026-12-01T10:00:00Z"),
            ("m2", "2026-12-02T10:00:00Z"),
        ] {
            sqlx::query(
                "INSERT INTO meetings (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(format!("Meeting {}", id))
            .bind(created)
            .bind(created)
            .execute(&pool)
            .await
            .unwrap();
        }
        pool
    }

    #[test]
    fn names_are_trimmed_and_checked() {
        assert_eq!(clean_folder_name("  Clients \n").unwrap(), "Clients");
        assert_eq!(clean_folder_name("A\u{0}B").unwrap(), "AB");
        assert!(clean_folder_name("   ").is_err());
        assert!(clean_folder_name(&"x".repeat(81)).is_err());
        assert!(clean_folder_name(&"é".repeat(80)).is_ok());
    }

    #[test]
    fn a_folder_cannot_go_inside_itself() {
        let p = parents(&[("a", None), ("b", Some("a")), ("c", Some("b"))]);
        assert!(check_placement(&p, Some("a"), Some("c")).is_err());
        assert!(check_placement(&p, Some("a"), Some("a")).is_err());
        assert!(check_placement(&p, Some("c"), Some("a")).is_ok());
        assert!(check_placement(&p, Some("c"), None).is_ok());
        assert_eq!(
            check_placement(&p, None, Some("missing")),
            Err(FolderError::NotFound)
        );
    }

    #[test]
    fn nesting_is_limited() {
        let mut pairs: Vec<(String, Option<String>)> = vec![("f1".into(), None)];
        for i in 2..=MAX_FOLDER_DEPTH {
            pairs.push((format!("f{}", i), Some(format!("f{}", i - 1))));
        }
        let p: Parents = pairs.into_iter().collect();
        let deepest = format!("f{}", MAX_FOLDER_DEPTH);
        assert!(check_placement(&p, None, Some(&deepest)).is_err());
        assert!(check_placement(&p, None, Some("f7")).is_ok());
        // f2 holds 7 levels; moving it under f2's sibling level is fine, under f3.. is a cycle,
        // and a new top-level folder holding it would go one level too deep.
        let p2 = {
            let mut p2 = p.clone();
            p2.insert("top".into(), None);
            p2
        };
        assert!(check_placement(&p2, Some("f2"), Some("top")).is_ok());
        assert_eq!(height_of(&p, "f2"), MAX_FOLDER_DEPTH - 1);
    }

    #[test]
    fn a_cycle_in_stored_data_does_not_hang() {
        let p = parents(&[("a", Some("b")), ("b", Some("a")), ("c", None)]);
        assert!(check_placement(&p, Some("c"), Some("a")).is_err());
        assert!(depth_of(&p, "a") <= p.len() + 2);
    }

    #[tokio::test]
    async fn folders_nest_rename_and_move() {
        let pool = pool().await;
        let work = FolderRepository::create(&pool, " Work ", None)
            .await
            .unwrap();
        let clients = FolderRepository::create(&pool, "Clients", Some(&work.id))
            .await
            .unwrap();
        assert_eq!(work.name, "Work");
        FolderRepository::rename(&pool, &clients.id, "Customers")
            .await
            .unwrap();
        assert!(
            FolderRepository::move_folder(&pool, &work.id, Some(&clients.id))
                .await
                .is_err()
        );
        FolderRepository::move_folder(&pool, &clients.id, None)
            .await
            .unwrap();
        let list = FolderRepository::list(&pool).await.unwrap();
        assert_eq!(
            list.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
            ["Customers", "Work"]
        );
        assert!(list.iter().all(|f| f.parent_id.is_none()));
        assert_eq!(
            FolderRepository::rename(&pool, "nope", "X").await,
            Err(FolderError::NotFound)
        );
    }

    #[tokio::test]
    async fn deleting_a_folder_keeps_its_meetings() {
        let pool = pool().await;
        let work = FolderRepository::create(&pool, "Work", None).await.unwrap();
        let inner = FolderRepository::create(&pool, "Inner", Some(&work.id))
            .await
            .unwrap();
        let deeper = FolderRepository::create(&pool, "Deeper", Some(&inner.id))
            .await
            .unwrap();
        let moved = FolderRepository::move_meetings(
            &pool,
            &["m1".into(), "m2".into(), "gone".into()],
            Some(&inner.id),
        )
        .await
        .unwrap();
        assert_eq!(moved, 2);

        FolderRepository::delete(&pool, &inner.id).await.unwrap();
        let meetings = FolderRepository::list_meetings(&pool).await.unwrap();
        assert_eq!(meetings.len(), 2);
        assert!(meetings
            .iter()
            .all(|m| m.folder_id.as_deref() == Some(work.id.as_str())));
        let folders = FolderRepository::list(&pool).await.unwrap();
        let deeper = folders.iter().find(|f| f.id == deeper.id).unwrap();
        assert_eq!(deeper.parent_id.as_deref(), Some(work.id.as_str()));

        FolderRepository::delete(&pool, &work.id).await.unwrap();
        let meetings = FolderRepository::list_meetings(&pool).await.unwrap();
        assert!(meetings.iter().all(|m| m.folder_id.is_none()));
        assert_eq!(
            FolderRepository::move_meetings(&pool, &["m1".into()], Some("gone")).await,
            Err(FolderError::NotFound)
        );
    }

    #[tokio::test]
    async fn meeting_list_has_folder_and_length() {
        let pool = pool().await;
        for (id, end) in [("t1", Some(30.5)), ("t2", Some(125.0)), ("t3", None)] {
            sqlx::query(
                "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_end_time) VALUES (?, 'm1', 'x', '00:00', ?)",
            )
            .bind(id)
            .bind(end)
            .execute(&pool)
            .await
            .unwrap();
        }
        let meetings = FolderRepository::list_meetings(&pool).await.unwrap();
        assert_eq!(
            meetings.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["m2", "m1"]
        );
        assert_eq!(meetings[1].duration, Some(125.0));
        assert_eq!(meetings[0].duration, None);
    }
}

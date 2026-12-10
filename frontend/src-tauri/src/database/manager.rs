use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{migrate::MigrateDatabase, ConnectOptions, Connection, Result, Sqlite, SqlitePool, Transaction};
use std::fs;
use std::path::Path;
use tauri::Manager;

#[derive(Clone)]
pub struct DatabaseManager {
    pool: SqlitePool,
}

impl DatabaseManager {
    /// Opens the meetings database. `encrypt` says whether it should be encrypted (`None`:
    /// leave it as it is); an unencrypted database is encrypted (or the reverse) first.
    pub async fn new(tauri_db_path: &str, backend_db_path: &str, encrypt: Option<bool>) -> Result<Self> {
        if let Some(parent_dir) = Path::new(tauri_db_path).parent() {
            if !parent_dir.exists() {
                fs::create_dir_all(parent_dir).map_err(|e| sqlx::Error::Io(e))?;
            }
        }

        if !Path::new(tauri_db_path).exists() {
            if Path::new(backend_db_path).exists() {
                log::info!(
                    "Copying database from {} to {}",
                    backend_db_path,
                    tauri_db_path
                );
                fs::copy(backend_db_path, tauri_db_path).map_err(|e| sqlx::Error::Io(e))?;
            } else {
                log::info!("Creating database at {}", tauri_db_path);
                Sqlite::create_database(tauri_db_path).await?;
            }
        }

        let key = crate::privacy::encryption::prepare(Path::new(tauri_db_path), encrypt)
            .await
            .map_err(|e| sqlx::Error::Configuration(e.into()))?;
        let pool = SqlitePool::connect_with(crate::privacy::encryption::options(
            Path::new(tauri_db_path),
            key.as_deref(),
        ))
        .await?;

        if let Err(e) = sqlx::migrate!("./migrations").run(&pool).await {
            // Close before returning so a failed import can delete the files
            // (Windows cannot delete a database file that is still open).
            pool.close().await;
            return Err(e.into());
        }
        crate::privacy::note_encryption_change(&pool).await;

        Ok(DatabaseManager { pool })
    }

    // NOTE: So for the first time users they needs to start the application
    // after they can just delete the existing .sqlite file and then copy the existing .db file to
    // the current app dir, So the system detects legacy db and copy it and starts with that data
    // (Newly created .sqlite with the copied content from .db)
    pub async fn new_from_app_handle(app_handle: &tauri::AppHandle) -> Result<Self> {
        // Resolve the app's data directory
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");
        if !app_data_dir.exists() {
            fs::create_dir_all(&app_data_dir).map_err(|e| sqlx::Error::Io(e))?;
        }

        // Define database paths
        let tauri_db_path = app_data_dir
            .join("meeting_minutes.sqlite")
            .to_string_lossy()
            .to_string();
        // Legacy backend DB path (for auto-migration if exists)
        let backend_db_path = app_data_dir
            .join("meeting_minutes.db")
            .to_string_lossy()
            .to_string();

        // WAL file paths for defensive cleanup
        let wal_path = app_data_dir.join("meeting_minutes.sqlite-wal");
        let shm_path = app_data_dir.join("meeting_minutes.sqlite-shm");

        log::info!("Tauri DB path: {}", tauri_db_path);
        let encrypt = crate::privacy::load(app_handle).encrypt_meetings;
        log::info!("Legacy backend DB path: {}", backend_db_path);

        // Try to open database with defensive WAL handling
        match Self::new(&tauri_db_path, &backend_db_path, encrypt).await {
            Ok(db_manager) => {
                log::info!("Database opened successfully");
                Ok(db_manager)
            }
            Err(e) => {
                // Check if error is due to corrupted WAL file
                let error_msg = e.to_string();
                if error_msg.contains("malformed") || error_msg.contains("corrupt") {
                    log::warn!("Database appears corrupted, likely due to orphaned WAL file. Attempting recovery...");
                    log::warn!("Error details: {}", error_msg);

                    // Delete potentially corrupted WAL/SHM files
                    if wal_path.exists() {
                        match fs::remove_file(&wal_path) {
                            Ok(_) => log::info!("Removed orphaned WAL file: {:?}", wal_path),
                            Err(e) => log::warn!("Failed to remove WAL file: {}", e),
                        }
                    }
                    if shm_path.exists() {
                        match fs::remove_file(&shm_path) {
                            Ok(_) => log::info!("Removed orphaned SHM file: {:?}", shm_path),
                            Err(e) => log::warn!("Failed to remove SHM file: {}", e),
                        }
                    }

                    // Retry connection without WAL files
                    log::info!("Retrying database connection after WAL cleanup...");
                    match Self::new(&tauri_db_path, &backend_db_path, encrypt).await {
                        Ok(db_manager) => {
                            log::info!("Database opened successfully after WAL recovery");
                            Ok(db_manager)
                        }
                        Err(retry_err) => {
                            log::error!("Database connection failed even after WAL cleanup: {}", retry_err);
                            Err(retry_err)
                        }
                    }
                } else {
                    // Not a WAL-related error, propagate original error
                    log::error!("Database connection failed: {}", error_msg);
                    Err(e)
                }
            }
        }
    }

    /// Check if this is the first launch (sqlite database doesn't exist yet)
    pub async fn is_first_launch(app_handle: &tauri::AppHandle) -> Result<bool> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");

        let tauri_db_path = app_data_dir.join("meeting_minutes.sqlite");

        Ok(!tauri_db_path.exists())
    }

    /// Import a legacy database from the specified path and initialize
    pub async fn import_legacy_database(
        app_handle: &tauri::AppHandle,
        legacy_db_path: &str,
    ) -> Result<Self> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .expect("failed to get app data dir");

        if !app_data_dir.exists() {
            fs::create_dir_all(&app_data_dir).map_err(|e| sqlx::Error::Io(e))?;
        }

        // Copy legacy database to app data directory as meeting_minutes.db
        let target_legacy_path = app_data_dir.join("meeting_minutes.db");
        let copied = Path::new(legacy_db_path) != target_legacy_path.as_path();
        let had_db = app_data_dir.join("meeting_minutes.sqlite").exists();

        let result: Result<Self> = async {
            // Copying a file onto itself would truncate it, so skip the copy when the
            // legacy database already sits at the target path.
            if copied {
                log::info!(
                    "Copying legacy database from {} to {}",
                    legacy_db_path,
                    target_legacy_path.display()
                );

                // Leftovers from an earlier attempt would make VACUUM INTO fail.
                for name in ["meeting_minutes.db", "meeting_minutes.db-wal", "meeting_minutes.db-shm"] {
                    let _ = fs::remove_file(app_data_dir.join(name));
                }

                // Snapshot through SQLite instead of copying files: VACUUM INTO reads the source
                // in one transaction (including any -wal content), so a database that another
                // app still has open is copied consistently. The source is opened read-only.
                let mut source = SqliteConnectOptions::new()
                    .filename(legacy_db_path)
                    .read_only(true)
                    .connect()
                    .await?;
                let target_str = target_legacy_path.to_string_lossy().to_string();
                let snapshot = sqlx::query("VACUUM INTO ?")
                    .bind(&target_str)
                    .execute(&mut source)
                    .await;
                source.close().await?;
                snapshot?;
            }

            // Now use the standard initialization which will detect and migrate the legacy db
            Self::new_from_app_handle(app_handle).await
        }
        .await;

        // If the import failed (for example a database from a newer Meetily with
        // migrations this build lacks), remove the copies so a fresh start still works.
        if result.is_err() && copied && !had_db {
            for name in [
                "meeting_minutes.sqlite",
                "meeting_minutes.sqlite-wal",
                "meeting_minutes.sqlite-shm",
                "meeting_minutes.db",
                "meeting_minutes.db-wal",
                "meeting_minutes.db-shm",
            ] {
                let path = app_data_dir.join(name);
                if let Err(e) = fs::remove_file(&path) {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        log::error!(
                            "Failed to remove {} after a failed import: {}",
                            path.display(),
                            e
                        );
                    }
                }
            }
        }

        result
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn with_transaction<T, F, Fut>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&mut Transaction<'_, Sqlite>) -> Fut,
        Fut: std::future::Future<Output = Result<T>>,
    {
        let mut tx = self.pool.begin().await?;
        let result = f(&mut tx).await;

        match result {
            Ok(val) => {
                tx.commit().await?;
                Ok(val)
            }
            Err(err) => {
                tx.rollback().await?;
                Err(err)
            }
        }
    }

    /// Cleanup database connection and checkpoint WAL
    /// This should be called on application shutdown to ensure:
    /// - All WAL changes are written to the main database file
    /// - The .wal and .shm files are deleted
    /// - Connection pool is gracefully closed
    pub async fn cleanup(&self) -> Result<()> {
        log::info!("Starting database cleanup...");

        // Force checkpoint of WAL to main database file and remove WAL file
        // TRUNCATE mode: checkpoints all pages AND deletes the WAL file
        match sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&self.pool)
            .await
        {
            Ok(_) => log::info!("WAL checkpoint completed successfully"),
            Err(e) => log::warn!("WAL checkpoint failed (non-fatal): {}", e),
        }

        // Close the connection pool gracefully
        self.pool.close().await;
        log::info!("Database connection pool closed");

        Ok(())
    }
}

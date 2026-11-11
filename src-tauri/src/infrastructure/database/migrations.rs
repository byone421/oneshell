use super::{db_error, Database};
use crate::domain::ssh::{Result, SshError};

impl Database {
    pub(super) async fn migrate(&self) -> Result<()> {
        // Serialize migration writers and commit schema plus version together.
        let mut tx = self
            .pool
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(db_error)?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
        match version {
            0 => {
                // Also adopts the unversioned schema from phases 2–5 without rewriting user rows.
                for statement in [
                    "CREATE TABLE IF NOT EXISTS servers (id TEXT PRIMARY KEY, config TEXT NOT NULL)",
                    "CREATE TABLE IF NOT EXISTS host_keys (host TEXT NOT NULL, port INTEGER NOT NULL, key_json TEXT NOT NULL, PRIMARY KEY(host, port))",
                    "CREATE TABLE IF NOT EXISTS credential_cleanup (reference TEXT PRIMARY KEY)",
                    "CREATE TABLE IF NOT EXISTS transfer_history (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, data TEXT NOT NULL)",
                    "CREATE TABLE IF NOT EXISTS connection_history (id TEXT PRIMARY KEY, connected_at INTEGER NOT NULL, data TEXT NOT NULL)",
                ] {
                    sqlx::query(statement).execute(&mut *tx).await.map_err(db_error)?;
                }
                Self::initialize_groups(&mut tx).await?;
                sqlx::query("PRAGMA user_version = 1")
                    .execute(&mut *tx)
                    .await
                    .map_err(db_error)?;
            }
            1 => (),
            _ => {
                tracing::error!(version, "Database schema is newer than this application");
                return Err(SshError::DatabaseError);
            }
        }
        tx.commit().await.map_err(db_error)
    }
}

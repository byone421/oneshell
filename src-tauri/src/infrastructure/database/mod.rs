use crate::domain::ssh::*;
use async_trait::async_trait;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    Row, SqlitePool,
};
use std::{path::Path, str::FromStr, time::Duration};
mod connection_history;
mod groups;
mod migrations;
#[cfg(test)]
mod tests;

pub struct Database {
    pool: SqlitePool,
}

impl Database {
    pub async fn open(path: &Path) -> Result<Self> {
        let options = SqliteConnectOptions::from_str("sqlite:")
            .map_err(|_| SshError::DatabaseError)?
            .filename(path)
            .create_if_missing(true)
            .busy_timeout(Duration::from_secs(5))
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(if path == Path::new(":memory:") { 1 } else { 4 })
            .connect_with(options)
            .await
            .map_err(db_error)?;
        let database = Self { pool };
        database.migrate().await?;
        // Recover ALL unfinished rows, including those beyond the UI's 100-row history window.
        sqlx::query("UPDATE transfer_history SET data = json_set(data, '$.status', 'failed', '$.speed', 0, '$.error', ?) WHERE json_extract(data, '$.status') IN ('queued', 'running')")
            .bind("应用上次退出时传输未完成，请重新发起传输")
            .execute(&database.pool).await.map_err(db_error)?;
        Ok(database)
    }
}

fn db_error(error: sqlx::Error) -> SshError {
    tracing::error!(%error, "SQLite operation failed");
    SshError::DatabaseError
}

#[async_trait]
impl crate::domain::sftp::TransferHistory for Database {
    async fn save_transfer(&self, transfer: &crate::domain::sftp::Transfer) -> Result<()> {
        let data = serde_json::to_string(transfer).map_err(|_| SshError::DatabaseError)?;
        sqlx::query("INSERT INTO transfer_history(id, updated_at, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data = excluded.data")
            .bind(&transfer.transfer_id).bind(transfer.updated_at as i64).bind(data)
            .execute(&self.pool).await.map_err(db_error)?;
        Ok(())
    }
    async fn list_transfers(&self) -> Result<Vec<crate::domain::sftp::Transfer>> {
        sqlx::query(
            "SELECT data FROM transfer_history ORDER BY updated_at DESC, rowid DESC LIMIT 100",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?
        .into_iter()
        .map(|row| serde_json::from_str(row.get("data")).map_err(|_| SshError::DatabaseError))
        .collect()
    }
}

#[async_trait]
impl ServerRepository for Database {
    async fn get(&self, id: &str) -> Result<Server> {
        let row = sqlx::query("SELECT config FROM servers WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?
            .ok_or(SshError::ServerNotFound)?;
        serde_json::from_str(row.get("config")).map_err(|_| SshError::DatabaseError)
    }
    async fn list(&self) -> Result<Vec<Server>> {
        sqlx::query("SELECT config FROM servers ORDER BY rowid")
            .fetch_all(&self.pool)
            .await
            .map_err(db_error)?
            .into_iter()
            .map(|row| serde_json::from_str(row.get("config")).map_err(|_| SshError::DatabaseError))
            .collect()
    }
    async fn save(&self, server: &Server) -> Result<()> {
        let config = serde_json::to_string(server).map_err(|_| SshError::DatabaseError)?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        if let Some(group_id) = &server.group_id {
            let exists: i64 =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_groups WHERE id = ?)")
                    .bind(group_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(db_error)?;
            if exists == 0 {
                return Err(SshError::InvalidInput(
                    "分组已被删除，请重新选择分组。".into(),
                ));
            }
        }
        sqlx::query("INSERT INTO servers(id, config) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config")
            .bind(&server.id).bind(config).execute(&mut *tx).await.map_err(db_error)?;
        for reference in &server.pending_credential_deletions {
            sqlx::query("INSERT OR IGNORE INTO credential_cleanup(reference) VALUES (?)")
                .bind(reference)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        for reference in [&server.credential_ref, &server.passphrase_ref]
            .into_iter()
            .flatten()
        {
            sqlx::query("DELETE FROM credential_cleanup WHERE reference = ?")
                .bind(reference)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        tx.commit().await.map_err(db_error)?;
        Ok(())
    }
    async fn reorder(&self, ids: Vec<String>) -> Result<Vec<Server>> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        for (sort_order, id) in ids.iter().enumerate() {
            let row = sqlx::query("SELECT config FROM servers WHERE id = ?")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_error)?
                .ok_or(SshError::ServerNotFound)?;
            let mut server: Server = serde_json::from_str(row.get("config")).map_err(|_| SshError::DatabaseError)?;
            server.sort_order = sort_order as i32;
            let config = serde_json::to_string(&server).map_err(|_| SshError::DatabaseError)?;
            sqlx::query("UPDATE servers SET config = ? WHERE id = ?")
                .bind(config)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        tx.commit().await.map_err(db_error)?;
        self.list().await
    }
    async fn delete(&self, id: &str) -> Result<()> {
        sqlx::query("DELETE FROM servers WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }
    async fn queue_credential_cleanup(&self, reference: &str) -> Result<()> {
        sqlx::query("INSERT OR IGNORE INTO credential_cleanup(reference) VALUES (?)")
            .bind(reference)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }
    async fn pending_credential_cleanup(&self) -> Result<Vec<String>> {
        Ok(sqlx::query("SELECT reference FROM credential_cleanup")
            .fetch_all(&self.pool)
            .await
            .map_err(db_error)?
            .into_iter()
            .map(|r| r.get("reference"))
            .collect())
    }
    async fn finish_credential_cleanup(&self, reference: &str) -> Result<()> {
        sqlx::query("DELETE FROM credential_cleanup WHERE reference = ?")
            .bind(reference)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }
}

#[async_trait]
impl HostKeyRepository for Database {
    async fn forget(&self, key: &HostKey) -> Result<()> {
        sqlx::query("DELETE FROM host_keys WHERE host = ? AND port = ? AND key_json = ?")
            .bind(&key.host)
            .bind(key.port)
            .bind(serde_json::to_string(key).map_err(|_| SshError::DatabaseError)?)
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }
    async fn get_host_key(&self, host: &str, port: u16) -> Result<Option<HostKey>> {
        let row = sqlx::query("SELECT key_json FROM host_keys WHERE host = ? AND port = ?")
            .bind(host)
            .bind(port)
            .fetch_optional(&self.pool)
            .await
            .map_err(db_error)?;
        row.map(|r| serde_json::from_str(r.get("key_json")).map_err(|_| SshError::DatabaseError))
            .transpose()
    }
    async fn trust(&self, key: &HostKey) -> Result<()> {
        sqlx::query("INSERT INTO host_keys(host, port, key_json) VALUES (?, ?, ?) ON CONFLICT(host, port) DO NOTHING")
            .bind(&key.host).bind(key.port).bind(serde_json::to_string(key).map_err(|_| SshError::DatabaseError)?)
            .execute(&self.pool).await.map_err(db_error)?;
        match self.get_host_key(&key.host, key.port).await? {
            Some(saved) if saved.matches(key) => Ok(()),
            _ => Err(SshError::HostKeyMismatch),
        }
    }
}

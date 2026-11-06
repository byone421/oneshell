use super::{db_error, Database};
use crate::domain::{
    connection_history::*,
    ssh::{Result, SshError},
};
use async_trait::async_trait;
use sqlx::Row;

#[async_trait]
impl ConnectionHistory for Database {
    async fn record(&self, record: &ConnectionRecord) -> Result<()> {
        let data = serde_json::to_string(record).map_err(|_| SshError::DatabaseError)?;
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        sqlx::query(
            "INSERT OR IGNORE INTO connection_history(id, connected_at, data) VALUES (?, ?, ?)",
        )
        .bind(&record.id)
        .bind(record.connected_at as i64)
        .bind(data)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        sqlx::query("DELETE FROM connection_history WHERE id NOT IN (SELECT id FROM connection_history ORDER BY connected_at DESC, rowid DESC LIMIT 100)")
            .execute(&mut *tx).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(())
    }

    async fn list(&self) -> Result<Vec<ConnectionRecord>> {
        sqlx::query(
            "SELECT data FROM connection_history ORDER BY connected_at DESC, rowid DESC LIMIT 100",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)?
        .into_iter()
        .map(|row| serde_json::from_str(row.get("data")).map_err(|_| SshError::DatabaseError))
        .collect()
    }

    async fn clear(&self) -> Result<()> {
        sqlx::query("DELETE FROM connection_history")
            .execute(&self.pool)
            .await
            .map_err(db_error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(index: u64) -> ConnectionRecord {
        ConnectionRecord {
            id: index.to_string(),
            server_id: "same-server".into(),
            server_name: "原服务器名称".into(),
            host: "example.com".into(),
            port: 22,
            username: "test".into(),
            connected_at: index / 2,
        }
    }

    #[tokio::test]
    async fn history_keeps_latest_100_distinct_sessions_and_clear_survives_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.db");
        let db = Database::open(&path).await.unwrap();
        for i in 0..105 {
            ConnectionHistory::record(&db, &record(i)).await.unwrap();
        }
        ConnectionHistory::record(&db, &record(104)).await.unwrap();
        let records = ConnectionHistory::list(&db).await.unwrap();
        assert_eq!(records.len(), 100);
        assert_eq!(records.first().unwrap().id, "104");
        assert_eq!(records.last().unwrap().id, "5");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM connection_history")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(count, 100);
        db.pool.close().await;
        let reopened = Database::open(&path).await.unwrap();
        assert_eq!(ConnectionHistory::list(&reopened).await.unwrap().len(), 100);
        ConnectionHistory::clear(&reopened).await.unwrap();
        reopened.pool.close().await;
        let cleared = Database::open(&path).await.unwrap();
        assert!(ConnectionHistory::list(&cleared).await.unwrap().is_empty());
        ConnectionHistory::record(&cleared, &record(200))
            .await
            .unwrap();
        assert_eq!(ConnectionHistory::list(&cleared).await.unwrap().len(), 1);
        cleared.pool.close().await;
    }
}

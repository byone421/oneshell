use super::{db_error, Database};
use crate::domain::{
    server_group::{GroupInput, ServerGroup, ServerGroupRepository},
    ssh::{Result, SshError},
};
use async_trait::async_trait;
use sqlx::{sqlite::SqliteRow, Row};

impl Database {
    pub(super) async fn initialize_groups(
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    ) -> Result<()> {
        let exists: i64 = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'server_groups')")
            .fetch_one(&mut **tx).await.map_err(db_error)?;
        sqlx::query("CREATE TABLE IF NOT EXISTS server_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, color TEXT NOT NULL, sort_order INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))")
            .execute(&mut **tx).await.map_err(db_error)?;
        if exists == 0 {
            // Seed once when upgrading existing installations; deleted defaults stay deleted.
            sqlx::query("INSERT INTO server_groups(id, name, color, sort_order) VALUES ('production', '生产环境', '#f59e0b', 0), ('personal', '个人设备', '#3b82f6', 1)")
                .execute(&mut **tx).await.map_err(db_error)?;
            sqlx::query("UPDATE servers SET config = json_set(config, '$.groupId', NULL) WHERE json_extract(config, '$.groupId') IS NOT NULL AND json_extract(config, '$.groupId') NOT IN (SELECT id FROM server_groups)")
                .execute(&mut **tx).await.map_err(db_error)?;
        }
        Ok(())
    }
}

fn group(row: SqliteRow) -> ServerGroup {
    ServerGroup {
        id: row.get("id"),
        name: row.get("name"),
        color: row.get("color"),
        sort_order: row.get("sort_order"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}
fn group_error(error: sqlx::Error) -> SshError {
    if error
        .as_database_error()
        .is_some_and(|e| e.is_unique_violation())
    {
        SshError::InvalidInput("分组名称已存在。".into())
    } else {
        db_error(error)
    }
}

#[async_trait]
impl ServerGroupRepository for Database {
    async fn list_groups(&self) -> Result<Vec<ServerGroup>> {
        Ok(
            sqlx::query("SELECT * FROM server_groups ORDER BY sort_order, rowid")
                .fetch_all(&self.pool)
                .await
                .map_err(db_error)?
                .into_iter()
                .map(group)
                .collect(),
        )
    }
    async fn create_group(&self, input: GroupInput) -> Result<ServerGroup> {
        let row = sqlx::query("INSERT INTO server_groups(id, name, color, sort_order) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM server_groups)) RETURNING *")
            .bind(uuid::Uuid::new_v4().to_string()).bind(input.name).bind(input.color)
            .fetch_one(&self.pool).await.map_err(group_error)?;
        Ok(group(row))
    }
    async fn update_group(&self, id: &str, input: GroupInput) -> Result<ServerGroup> {
        let row = sqlx::query("UPDATE server_groups SET name = ?, color = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? RETURNING *")
            .bind(input.name).bind(input.color).bind(id).fetch_optional(&self.pool).await.map_err(group_error)?
            .ok_or_else(|| SshError::InvalidInput("分组不存在，请刷新后重试。".into()))?;
        Ok(group(row))
    }
    async fn delete_group(&self, id: &str) -> Result<()> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        // A single transaction preserves every config field, including credential references.
        sqlx::query("UPDATE servers SET config = json_set(config, '$.groupId', NULL, '$.updatedAt', strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE json_extract(config, '$.groupId') = ?")
            .bind(id).execute(&mut *tx).await.map_err(db_error)?;
        sqlx::query("DELETE FROM server_groups WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }
    async fn reorder_groups(&self, ids: Vec<String>) -> Result<Vec<ServerGroup>> {
        let mut tx = self.pool.begin().await.map_err(db_error)?;
        let current: Vec<String> =
            sqlx::query_scalar("SELECT id FROM server_groups ORDER BY sort_order, rowid")
                .fetch_all(&mut *tx)
                .await
                .map_err(db_error)?;
        let mut expected = current.clone();
        let mut supplied = ids.clone();
        expected.sort();
        supplied.sort();
        if expected != supplied {
            return Err(SshError::InvalidInput(
                "分组列表已发生变化，请刷新后重试。".into(),
            ));
        }
        for (order, id) in ids.iter().enumerate() {
            sqlx::query("UPDATE server_groups SET sort_order = ? WHERE id = ?")
                .bind(order as i64)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
        let rows = sqlx::query("SELECT * FROM server_groups ORDER BY sort_order, rowid")
            .fetch_all(&mut *tx)
            .await
            .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(rows.into_iter().map(group).collect())
    }
}

#[cfg(test)]
mod tests;

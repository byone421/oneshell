use crate::domain::ssh::{Result, SshError};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerGroup {
    pub id: String,
    pub name: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupInput {
    pub name: String,
    pub color: String,
}

impl GroupInput {
    pub fn validate(mut self) -> Result<Self> {
        self.name = self.name.trim().into();
        if self.name.is_empty()
            || self.name.chars().count() > 50
            || self.name.chars().any(char::is_control)
        {
            return Err(SshError::InvalidInput(
                "分组名称需为 1–50 个字符，不能包含控制字符。".into(),
            ));
        }
        if self.name == "未分组" {
            return Err(SshError::InvalidInput("“未分组”为系统保留名称。".into()));
        }
        if self.color.len() != 7
            || !self.color.starts_with('#')
            || !self.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(SshError::InvalidInput("请选择有效的分组颜色。".into()));
        }
        self.color.make_ascii_lowercase();
        Ok(self)
    }
}

#[async_trait]
pub trait ServerGroupRepository: Send + Sync {
    async fn list_groups(&self) -> Result<Vec<ServerGroup>>;
    async fn create_group(&self, input: GroupInput) -> Result<ServerGroup>;
    async fn update_group(&self, id: &str, input: GroupInput) -> Result<ServerGroup>;
    async fn reorder_groups(&self, ids: Vec<String>) -> Result<Vec<ServerGroup>>;
    /// Delete the group and move its servers to ungrouped atomically; preserve credentials.
    async fn delete_group(&self, id: &str) -> Result<()>;
}

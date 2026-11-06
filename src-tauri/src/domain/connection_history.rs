use super::ssh::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionRecord {
    pub id: String,
    pub server_id: String,
    pub server_name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub connected_at: u64,
}

#[async_trait]
pub trait ConnectionHistory: Send + Sync {
    async fn record(&self, record: &ConnectionRecord) -> Result<()>;
    async fn list(&self) -> Result<Vec<ConnectionRecord>>;
    async fn clear(&self) -> Result<()>;
}

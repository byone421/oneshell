use crate::domain::ssh::Result;
use async_trait::async_trait;
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceUnit {
    pub name: String,
    pub load: String,
    pub active: String,
    pub sub: String,
    pub description: String,
}

#[async_trait]
pub trait ServiceManager: Send + Sync {
    async fn list(&self, session_id: &str) -> Result<Vec<ServiceUnit>>;
    async fn act(&self, session_id: &str, action: &str, service: &str) -> Result<()>;
    async fn logs(&self, session_id: &str, service: &str) -> Result<String>;
}

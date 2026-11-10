use crate::domain::{
    server_group::{GroupInput, ServerGroup, ServerGroupRepository},
    ssh::Result,
};
use std::sync::Arc;

pub struct GroupApplication {
    pub groups: Arc<dyn ServerGroupRepository>,
}
impl GroupApplication {
    pub async fn list(&self) -> Result<Vec<ServerGroup>> {
        self.groups.list_groups().await
    }
    pub async fn create(&self, input: GroupInput) -> Result<ServerGroup> {
        self.groups.create_group(input.validate()?).await
    }
    pub async fn update(&self, id: &str, input: GroupInput) -> Result<ServerGroup> {
        self.groups.update_group(id, input.validate()?).await
    }
    pub async fn delete(&self, id: &str) -> Result<()> {
        self.groups.delete_group(id).await
    }
    pub async fn reorder(&self, ids: Vec<String>) -> Result<Vec<ServerGroup>> {
        self.groups.reorder_groups(ids).await
    }
}

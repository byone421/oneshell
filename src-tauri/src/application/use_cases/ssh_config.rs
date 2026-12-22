use crate::domain::ssh::*;
use std::sync::Arc;

pub struct SshConfigApplication {
    pub servers: Arc<dyn ServerRepository>,
    pub config: Arc<dyn SshConfigStore>,
}

impl SshConfigApplication {
    pub async fn import(&self) -> Result<SshConfigImportResult> {
        let imported = self.config.import_default().await?;
        for server in &imported.servers { self.servers.save(server).await?; }
        Ok(imported)
    }

    pub async fn export(&self) -> Result<()> {
        self.config.export_default(self.servers.list().await?).await
    }
}

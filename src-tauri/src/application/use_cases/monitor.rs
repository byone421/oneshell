use crate::domain::{
    monitor::*,
    ssh::{Result, SshError},
};
use std::sync::Arc;

pub struct MonitorApplication {
    pub monitors: Arc<dyn Monitors>,
}
impl MonitorApplication {
    pub async fn start(
        &self,
        session_id: &str,
        monitor_id: &str,
        output: Arc<dyn MonitorOutput>,
    ) -> Result<()> {
        if session_id.is_empty() || uuid::Uuid::parse_str(monitor_id).is_err() {
            return Err(SshError::InvalidInput("无效的监控任务标识".into()));
        }
        self.monitors.start(session_id, monitor_id, output).await
    }
    pub async fn stop(&self, monitor_id: &str) -> Result<()> {
        self.monitors.stop(monitor_id).await
    }
}

use crate::domain::{
    services::systemd::*,
    ssh::{Result, SshError},
};
use std::sync::Arc;

pub struct ServicesApplication {
    pub services: Arc<dyn ServiceManager>,
}

impl ServicesApplication {
    pub async fn list(&self, session_id: &str) -> Result<Vec<ServiceUnit>> {
        if session_id.is_empty() {
            return Err(SshError::InvalidInput("会话 ID 无效".into()));
        }
        self.services.list(session_id).await
    }

    fn validate_service(session_id: &str, service: &str) -> Result<()> {
        if session_id.is_empty()
            || !service.ends_with(".service")
            || service.len() > 255
            || service.starts_with('-')
            || !service
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.@:-\\".contains(&byte))
            || !service.split('\\').skip(1).all(|part| {
                part.as_bytes().get(..3).is_some_and(|escape| {
                    escape[0] == b'x' && escape[1..].iter().all(u8::is_ascii_hexdigit)
                })
            })
        {
            return Err(SshError::InvalidInput("服务操作参数无效".into()));
        }
        Ok(())
    }

    pub async fn act(&self, session_id: &str, action: &str, service: &str) -> Result<()> {
        Self::validate_service(session_id, service)?;
        if !matches!(action, "start" | "stop" | "restart") {
            return Err(SshError::InvalidInput("服务操作参数无效".into()));
        }
        self.services.act(session_id, action, service).await
    }

    pub async fn logs(&self, session_id: &str, service: &str) -> Result<String> {
        Self::validate_service(session_id, service)?;
        self.services.logs(session_id, service).await
    }
}

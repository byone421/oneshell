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

    pub async fn act(&self, session_id: &str, action: &str, service: &str) -> Result<()> {
        if session_id.is_empty()
            || !matches!(action, "start" | "stop" | "restart")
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
        self.services.act(session_id, action, service).await
    }
}

use super::{host_key, session::Session};
use crate::domain::ssh::*;
use std::sync::Arc;

pub struct Handler {
    pub host: String,
    pub port: u16,
    pub session: Arc<Session>,
    pub hosts: Arc<dyn HostKeyRepository>,
}

impl russh::client::Handler for Handler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &russh::keys::PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let result = async {
            let presented = host_key::from_public_key(&self.host, self.port, &key.public_key())?;
            let saved = self.hosts.get_host_key(&self.host, self.port).await?;
            let trusted = host_key::verify(saved.as_ref(), &presented)?;
            if !trusted {
                self.session.inner.lock().await.info.host_key = Some(presented);
                // The manager publishes only after this rejected handshake ends.
            }
            Ok::<_, SshError>(trusted)
        }
        .await;
        match result {
            Ok(trusted) => Ok(trusted),
            Err(error) => {
                self.session.inner.lock().await.info.error = Some(error);
                Ok(false)
            }
        }
    }
}

use super::{host_key, session::Session};
use crate::domain::ssh::*;
use std::sync::Arc;
use tokio::io::copy_bidirectional;
use tokio::net::TcpStream;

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

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<russh::client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> std::result::Result<(), Self::Error> {
        let target = {
            let forwardings = self.session.forwardings.lock().await;
            forwardings.values().find(|forward| {
                forward.status == "running"
                    && forward.kind == ForwardKind::Remote
                    && forward.bind_address == connected_address
                    && u32::from(forward.bind_port) == connected_port
            }).and_then(|forward| Some((forward.destination_host.clone()?, forward.destination_port?)))
        };
        let Some((host, port)) = target else {
            reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await;
            return Ok(());
        };
        reply.accept().await;
        let mut remote = channel.into_stream();
        let mut local = TcpStream::connect((host.as_str(), port)).await.map_err(russh::Error::IO)?;
        let _ = copy_bidirectional(&mut remote, &mut local).await;
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<russh::client::Msg>,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> std::result::Result<(), Self::Error> {
        let Some(socket) = std::env::var_os("SSH_AUTH_SOCK") else {
            reply.reject(russh::ChannelOpenFailure::AdministrativelyProhibited).await;
            return Ok(());
        };
        reply.accept().await;
        let mut remote = channel.into_stream();
        #[cfg(unix)]
        let mut agent = match tokio::net::UnixStream::connect(socket).await { Ok(stream) => stream, Err(error) => { return Err(russh::Error::IO(error)); } };
        #[cfg(windows)]
        let mut agent = match tokio::net::windows::named_pipe::ClientOptions::new().open(socket) { Ok(stream) => stream, Err(error) => { return Err(russh::Error::IO(error)); } };
        #[cfg(not(any(unix, windows)))]
        { let _ = socket; return Ok(()); }
        let _ = tokio::io::copy_bidirectional(&mut remote, &mut agent).await;
        Ok(())
    }
}

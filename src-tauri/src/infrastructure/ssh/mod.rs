pub mod client;
pub mod config;
pub mod handler;
pub mod host_key;
#[cfg(test)]
mod live_terminal_test;
pub mod session;
pub mod session_manager;
pub mod terminal;
#[cfg(test)]
mod tests;
mod transport;

pub struct TauriSshEvents(pub tauri::AppHandle);
impl crate::domain::ssh::SshEvents for TauriSshEvents {
    fn emit(&self, event: &str, session: &crate::domain::ssh::SshSession) {
        use tauri::Emitter;
        if let Err(error) = self.0.emit(event, session) {
            tracing::warn!(%error, "SSH event delivery failed");
        }
    }
}

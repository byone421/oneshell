use crate::domain::ssh::*;

pub fn from_public_key(host: &str, port: u16, key: &russh::keys::PublicKey) -> Result<HostKey> {
    Ok(HostKey {
        host: host.into(),
        port,
        algorithm: key.algorithm().to_string(),
        fingerprint: key
            .fingerprint(russh::keys::ssh_key::HashAlg::Sha256)
            .to_string(),
        public_key: key.to_openssh().map_err(|_| SshError::InternalError)?,
    })
}

pub fn verify(saved: Option<&HostKey>, presented: &HostKey) -> Result<bool> {
    match saved {
        None => Ok(false),
        Some(key) if key.matches(presented) => Ok(true),
        Some(_) => Err(SshError::HostKeyMismatch),
    }
}

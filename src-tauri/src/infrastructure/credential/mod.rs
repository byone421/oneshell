use crate::domain::ssh::{CredentialStore, Result, SshError};
use async_trait::async_trait;
use zeroize::Zeroizing;

pub struct OsCredentialStore;
const SERVICE: &str = "com.oneshell.app";

fn error(error: keyring::Error) -> SshError {
    match error {
        keyring::Error::NoEntry => SshError::CredentialMissing,
        _ => SshError::CredentialUnavailable,
    }
}

#[async_trait]
impl CredentialStore for OsCredentialStore {
    async fn read(&self, reference: &str) -> Result<Zeroizing<String>> {
        let reference = reference.to_owned();
        tokio::task::spawn_blocking(move || {
            keyring::Entry::new(SERVICE, &reference)
                .map_err(error)?
                .get_password()
                .map(Zeroizing::new)
                .map_err(error)
        })
        .await
        .map_err(|_| SshError::InternalError)?
    }
    async fn write(&self, reference: &str, secret: Zeroizing<String>) -> Result<()> {
        let reference = reference.to_owned();
        tokio::task::spawn_blocking(move || {
            keyring::Entry::new(SERVICE, &reference)
                .map_err(error)?
                .set_password(&secret)
                .map_err(error)
        })
        .await
        .map_err(|_| SshError::InternalError)?
    }
    async fn delete(&self, reference: &str) -> Result<()> {
        let reference = reference.to_owned();
        tokio::task::spawn_blocking(move || {
            match keyring::Entry::new(SERVICE, &reference)
                .map_err(error)?
                .delete_credential()
            {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(error(e)),
            }
        })
        .await
        .map_err(|_| SshError::InternalError)?
    }
}

#[cfg(all(test, any(target_os = "windows", target_os = "macos")))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn native_keyring_create_read_update_delete() {
        let reference = format!("test:{}", uuid::Uuid::new_v4());
        let store = OsCredentialStore;
        let result: Result<()> = async {
            assert!(matches!(
                store.read(&reference).await,
                Err(SshError::CredentialMissing)
            ));
            store
                .write(&reference, Zeroizing::new("test-first".into()))
                .await?;
            assert_eq!(store.read(&reference).await?.as_str(), "test-first");
            store
                .write(&reference, Zeroizing::new("test-second".into()))
                .await?;
            assert_eq!(store.read(&reference).await?.as_str(), "test-second");
            store.delete(&reference).await?;
            store.delete(&reference).await?;
            assert!(matches!(
                store.read(&reference).await,
                Err(SshError::CredentialMissing)
            ));
            Ok(())
        }
        .await;
        let _ = store.delete(&reference).await;
        result.unwrap();
    }
}

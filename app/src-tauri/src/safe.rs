//! The vault as the app uses it: opened with the key from the system's key store, and closed when locked.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use authenticator_core::{Vault, VaultKey};
use zeroize::Zeroizing;

use crate::keys::KeyStore;

const KEY: &str = "vault key";
const FILE: &str = "vault.db";

pub struct Safe {
    folder: PathBuf,
    keys: Arc<KeyStore>,
    vault: Mutex<Option<Vault>>,
}

impl Safe {
    pub fn new(folder: PathBuf, keys: Arc<KeyStore>) -> Self {
        Self { folder, keys, vault: Mutex::new(None) }
    }

    pub fn is_open(&self) -> bool {
        self.hold().is_some()
    }

    /// Opens the vault, making one the first time.
    pub fn open(&self) -> Result<(), String> {
        let mut vault = self.hold();
        if vault.is_none() {
            let opened = Vault::open(&self.folder.join(FILE), &self.key()?).map_err(|e| e.to_string())?;
            opened.empty_old_trash(now()).map_err(|e| e.to_string())?;
            *vault = Some(opened);
        }
        Ok(())
    }

    pub fn close(&self) {
        *self.hold() = None;
    }

    /// Runs something with the open vault. Nothing runs while it is locked.
    pub fn with<T>(&self, work: impl FnOnce(&mut Vault) -> Result<T, String>) -> Result<T, String> {
        let mut vault = self.hold();
        work(vault.as_mut().ok_or("Envi Authenticator is locked.")?)
    }

    fn key(&self) -> Result<VaultKey, String> {
        if let Some(saved) = self.keys.read(KEY)?.map(Zeroizing::new) {
            let bytes = saved.as_slice().try_into().map_err(|_| "The saved vault key is damaged.")?;
            return Ok(VaultKey::from_bytes(bytes));
        }
        // A vault without its key must never be answered with a new key: that would hide the loss.
        if self.folder.join(FILE).exists() {
            return Err(
                "Your codes are here, but the key that opens them is missing from this system's key store.".into()
            );
        }
        let key = VaultKey::random();
        self.keys.write(KEY, key.bytes())?;
        Ok(key)
    }

    fn hold(&self) -> MutexGuard<'_, Option<Vault>> {
        self.vault.lock().expect("no code panics while it holds the vault")
    }
}

/// The app's folder, readable only by this user.
pub fn make_folder(folder: &Path) -> std::io::Result<()> {
    fs::create_dir_all(folder)?;
    #[cfg(unix)]
    fs::set_permissions(folder, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use authenticator_core::Account;

    #[test]
    fn opens_again_with_the_same_key() {
        let dir = tempfile::tempdir().unwrap();
        let safe = || Safe::new(dir.path().into(), Arc::new(KeyStore::Folder(dir.path().into())));
        let first = safe();
        assert!(first.with(|_| Ok(())).is_err(), "locked until opened");
        first.open().unwrap();
        let account = Account::from_link("otpauth://totp/ada?secret=JBSWY3DPEHPK3PXP").unwrap();
        first.with(|v| v.add(&account).map_err(|e| e.to_string())).unwrap();
        first.close();
        assert!(!first.is_open());

        let second = safe();
        second.open().unwrap();
        assert_eq!(second.with(|v| v.list().map_err(|e| e.to_string())).unwrap().len(), 1);
    }

    #[test]
    fn a_lost_key_is_reported_and_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let safe = Safe::new(dir.path().into(), Arc::new(KeyStore::Folder(dir.path().into())));
        safe.open().unwrap();
        safe.close();
        fs::remove_file(dir.path().join(KEY)).unwrap();
        assert!(safe.open().unwrap_err().contains("missing"));
        assert!(!dir.path().join(KEY).exists());
    }
}

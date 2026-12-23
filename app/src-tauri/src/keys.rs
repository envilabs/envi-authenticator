//! Where the vault key and the sign-in live: the system's own key store.

use std::path::PathBuf;

const SERVICE: &str = "Envi Authenticator";

pub enum KeyStore {
    System,
    /// Plain files in a throwaway folder, so tests and development never touch anyone's real keys.
    Folder(PathBuf),
}

impl KeyStore {
    /// Reads one entry. `Ok(None)` means it was never saved, which is different from being refused.
    pub fn read(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        match self {
            Self::System => match entry(name)?.get_secret() {
                Ok(secret) => Ok(Some(secret)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(refused(&e)),
            },
            Self::Folder(folder) => match std::fs::read(folder.join(name)) {
                Ok(secret) => Ok(Some(secret)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(e.to_string()),
            },
        }
    }

    pub fn write(&self, name: &str, secret: &[u8]) -> Result<(), String> {
        match self {
            Self::System => entry(name)?.set_secret(secret).map_err(|e| refused(&e)),
            Self::Folder(folder) => std::fs::write(folder.join(name), secret).map_err(|e| e.to_string()),
        }
    }

    pub fn delete(&self, name: &str) -> Result<(), String> {
        match self {
            Self::System => match entry(name)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(refused(&e)),
            },
            Self::Folder(folder) => match std::fs::remove_file(folder.join(name)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            },
        }
    }
}

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(|e| refused(&e))
}

fn refused(e: &keyring::Error) -> String {
    format!("Your system's key store didn't answer: {e}")
}

#[cfg(test)]
mod tests {
    use super::*;

    // Writes to the real key store, under a name the app never uses. Our checks on GitHub run it on every system:
    // cargo test -p envi-authenticator the_system_keeps_a_key -- --ignored
    #[test]
    #[ignore = "touches the system's key store"]
    fn the_system_keeps_a_key() {
        let (keys, name) = (KeyStore::System, "test key");
        keys.delete(name).unwrap();
        assert_eq!(keys.read(name), Ok(None));
        for secret in [[0; 32], [255; 32]] {
            keys.write(name, &secret).unwrap();
            assert_eq!(keys.read(name), Ok(Some(secret.to_vec())));
        }
        keys.delete(name).unwrap();
        assert_eq!(keys.read(name), Ok(None));
    }
}

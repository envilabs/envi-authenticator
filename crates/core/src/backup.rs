//! The backup file: every account in one file, locked with a password the person chose.

use std::fmt;

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305};
use data_encoding::BASE64;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::account::Account;
use crate::vault::{Written, random, seal, unseal};

const KIND: &str = "Envi Authenticator backup";
/// Anyone who gets the file can guess passwords as fast as their computer allows, so each guess is made slow.
/// 64 MB of memory, three rounds.
pub(crate) const COST: Cost = Cost { memory: 64 * 1024, rounds: 3 };
/// A file made to ask for more than this is not one of ours.
const HIGHEST: Cost = Cost { memory: 256 * 1024, rounds: 10 };
const SHORTEST_PASSWORD: usize = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Cost {
    memory: u32,
    rounds: u32,
}

#[derive(Serialize, Deserialize)]
struct File {
    kind: String,
    version: u32,
    cost: Cost,
    salt: String,
    sealed: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackupError {
    ShortPassword,
    NotABackup,
    TooNew,
    /// A wrong password and a changed file look the same, by design.
    WrongPassword,
}

impl fmt::Display for BackupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ShortPassword => write!(f, "Use at least {SHORTEST_PASSWORD} characters."),
            Self::NotABackup => f.write_str("This backup file is damaged."),
            Self::TooNew => f.write_str("This backup needs a newer version of Envi Authenticator."),
            Self::WrongPassword => f.write_str("That password doesn't open this backup."),
        }
    }
}

impl std::error::Error for BackupError {}

/// What a password turns into. The app keeps this instead of the password, so it can update the file by itself.
#[derive(Zeroize, ZeroizeOnDrop)]
pub struct BackupKey {
    salt: [u8; 16],
    key: [u8; 32],
}

impl BackupKey {
    /// Starts a new backup. Slow on purpose.
    pub fn new(password: &str) -> Result<Self, BackupError> {
        if password.chars().count() < SHORTEST_PASSWORD {
            return Err(BackupError::ShortPassword);
        }
        let salt = random();
        Ok(Self { salt, key: stretch(password, &salt, COST).ok_or(BackupError::NotABackup)? })
    }

    /// For the system's key store.
    pub fn bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new([self.salt.as_slice(), &self.key].concat())
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let (salt, key) = bytes.split_first_chunk()?;
        Some(Self { salt: *salt, key: key.try_into().ok()? })
    }

    /// The whole file, ready to be written.
    pub fn seal<'a>(&self, accounts: impl Iterator<Item = &'a Account>) -> Vec<u8> {
        let accounts: Vec<_> = accounts.map(Written::new).collect();
        let plain = Zeroizing::new(serde_json::to_vec(&accounts).expect("accounts are always valid JSON"));
        let sealed = seal(&XChaCha20Poly1305::new((&self.key).into()), &label(COST, &self.salt), &plain);
        let file = File {
            kind: KIND.into(),
            version: 1,
            cost: COST,
            salt: BASE64.encode(&self.salt),
            sealed: BASE64.encode(&sealed),
        };
        serde_json::to_vec_pretty(&file).expect("a backup is always valid JSON")
    }

    pub fn open(file: &[u8], password: &str) -> Result<Vec<Account>, BackupError> {
        let (file, salt) = read(file)?;
        let sealed = BASE64.decode(file.sealed.as_bytes()).map_err(|_| BackupError::NotABackup)?;
        let key = Zeroizing::new(stretch(password, &salt, file.cost).ok_or(BackupError::NotABackup)?);
        let plain = unseal(&XChaCha20Poly1305::new((&*key).into()), &label(file.cost, &salt), &sealed)
            .ok_or(BackupError::WrongPassword)?;
        let accounts: Vec<Written> = serde_json::from_slice(&plain).map_err(|_| BackupError::NotABackup)?;
        accounts.into_iter().map(Written::read).collect::<Option<_>>().ok_or(BackupError::NotABackup)
    }
}

/// True for our own backup files, whether or not they can still be opened.
pub fn is_backup(file: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct Kind {
        kind: String,
    }
    serde_json::from_slice::<Kind>(file).is_ok_and(|f| f.kind == KIND)
}

/// True when this file was made with this key. Two computers told to use one file would otherwise take turns
/// wiping each other's codes.
pub fn same_backup(file: &[u8], key: &BackupKey) -> bool {
    read(file).is_ok_and(|(_, salt)| salt == key.salt)
}

fn read(file: &[u8]) -> Result<(File, [u8; 16]), BackupError> {
    if !is_backup(file) {
        return Err(BackupError::NotABackup);
    }
    #[derive(Deserialize)]
    struct Made {
        version: u32,
    }
    let made: Made = serde_json::from_slice(file).map_err(|_| BackupError::NotABackup)?;
    if made.version != 1 {
        return Err(BackupError::TooNew);
    }
    let file: File = serde_json::from_slice(file).map_err(|_| BackupError::NotABackup)?;
    if file.cost.memory > HIGHEST.memory || file.cost.rounds > HIGHEST.rounds {
        return Err(BackupError::NotABackup);
    }
    let salt = BASE64.decode(file.salt.as_bytes()).ok().and_then(|s| s.try_into().ok());
    Ok((file, salt.ok_or(BackupError::NotABackup)?))
}

pub(crate) fn stretch(password: &str, salt: &[u8; 16], cost: Cost) -> Option<[u8; 32]> {
    let cost = Params::new(cost.memory, cost.rounds, 1, Some(32)).ok()?;
    let mut key = [0; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, cost)
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .ok()?;
    Some(key)
}

/// Goes into the seal, so nobody can change these parts of the file without it being noticed.
fn label(cost: Cost, salt: &[u8; 16]) -> Vec<u8> {
    format!("envi-authenticator backup v1 {} {} {}", cost.memory, cost.rounds, BASE64.encode(salt)).into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Site;

    const PASSWORD: &str = "correct horse battery";

    fn accounts() -> Vec<Account> {
        let mut first =
            Account::from_link("otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP&issuer=GitHub&digits=8").unwrap();
        first.sites = vec![Site::new("github.com").unwrap()];
        let second = Account::from_link("otpauth://totp/zo%C3%AB?secret=GEZDGNBV&algorithm=SHA256&period=60").unwrap();
        vec![first, second]
    }

    #[test]
    fn comes_back_whole() {
        let key = BackupKey::new(PASSWORD).unwrap();
        let file = key.seal(accounts().iter());
        assert!(is_backup(&file));
        assert_eq!(BackupKey::open(&file, PASSWORD).unwrap(), accounts());

        // The app updates the file later with only what it kept.
        let kept = BackupKey::from_bytes(&key.bytes()).unwrap();
        let newer = kept.seal(accounts()[..1].iter());
        assert_eq!(BackupKey::open(&newer, PASSWORD).unwrap(), accounts()[..1]);
        assert!(same_backup(&newer, &key));
        assert!(!same_backup(&newer, &BackupKey::new(PASSWORD).unwrap()));
    }

    #[test]
    fn shows_nothing_without_the_password() {
        let file = BackupKey::new(PASSWORD).unwrap().seal(accounts().iter());
        let text = String::from_utf8(file.clone()).unwrap();
        for word in ["GitHub", "github.com", "ada", "JBSWY3DPEHPK3PXP", PASSWORD] {
            assert!(!text.contains(word), "{word}");
        }
        assert_eq!(BackupKey::open(&file, "correct horse batterY"), Err(BackupError::WrongPassword));
        assert_eq!(BackupKey::new("short").err(), Some(BackupError::ShortPassword));
    }

    #[test]
    fn notices_a_changed_file() {
        let file = BackupKey::new(PASSWORD).unwrap().seal(accounts().iter());
        let change = |from: &str, to: &str| {
            let text = String::from_utf8(file.clone()).unwrap();
            assert!(text.contains(from), "{from}");
            BackupKey::open(text.replacen(from, to, 1).as_bytes(), PASSWORD).unwrap_err()
        };
        assert_eq!(change("\"rounds\": 3", "\"rounds\": 2"), BackupError::WrongPassword);
        assert_eq!(change("\"rounds\": 3", "\"rounds\": 4000000"), BackupError::NotABackup);
        assert_eq!(change("\"memory\": 65536", "\"memory\": 4294967295"), BackupError::NotABackup);
        assert_eq!(change("\"version\": 1", "\"version\": 2"), BackupError::TooNew);
        assert_eq!(change("\"sealed\": \"", "\"sealed\": \"!"), BackupError::NotABackup);
        assert_eq!(change("\"salt\": \"", "\"salt\": \"AAAA"), BackupError::NotABackup);
        assert_eq!(BackupKey::open(&file[..file.len() / 2], PASSWORD), Err(BackupError::NotABackup));
        assert_eq!(BackupKey::open(b"", PASSWORD), Err(BackupError::NotABackup));
    }

    /// Made by the first version of this file format. If this fails, old backups no longer open.
    #[test]
    fn opens_the_first_backups_ever_made() {
        let file = include_bytes!("../test/first.envibackup");
        assert_eq!(BackupKey::open(file, PASSWORD).unwrap(), accounts());
    }

    #[test]
    #[ignore = "writes the file the test above reads; only for a new format"]
    fn write_the_first_backup() {
        let file = BackupKey::new(PASSWORD).unwrap().seal(accounts().iter());
        std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/test/first.envibackup"), file).unwrap();
    }
}

use std::fmt;
use std::path::Path;

use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::account::Account;
use crate::code::{Algorithm, SetupKey};
use crate::site::Site;

const NONCE: usize = 24;
/// Removed accounts can be brought back for this long.
const TRASH_SECONDS: u64 = 30 * 24 * 60 * 60;

/// The random key that locks every item. The system's key store keeps it, never the vault file.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct VaultKey([u8; 32]);

impl VaultKey {
    pub fn random() -> Self {
        Self(random())
    }

    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    /// The raw key, for handing to the system's key store.
    pub fn bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl fmt::Debug for VaultKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("VaultKey(hidden)")
    }
}

/// A random name for an item, the same on every device.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Id(String);

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Clone, Debug)]
pub struct Item {
    pub id: Id,
    pub account: Account,
}

#[derive(Debug)]
pub enum VaultError {
    WrongKey,
    /// An item was changed, swapped or damaged outside the app.
    Damaged(Id),
    NotFound,
    /// The file was made by a newer version of the app.
    TooNew,
    Storage(rusqlite::Error),
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WrongKey => f.write_str("This key doesn't open the vault."),
            Self::Damaged(id) => write!(f, "Item {id} was changed outside the app and can't be trusted."),
            Self::NotFound => f.write_str("That account isn't in the vault."),
            Self::TooNew => f.write_str("This vault needs a newer version of Envi Authenticator."),
            Self::Storage(e) => write!(f, "The vault file can't be used: {e}"),
        }
    }
}

impl std::error::Error for VaultError {}

impl From<rusqlite::Error> for VaultError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Storage(e)
    }
}

/// The accounts on this computer. Each one is locked separately, so the file shows how many there are but not
/// what they are.
pub struct Vault {
    file: Connection,
    lock: XChaCha20Poly1305,
}

impl Vault {
    /// Opens the vault, or starts an empty one if the file isn't there.
    pub fn open(path: &Path, key: &VaultKey) -> Result<Self, VaultError> {
        let mut file = Connection::open(path)?;
        file.busy_timeout(std::time::Duration::from_secs(5))?;
        let lock = XChaCha20Poly1305::new((&key.0).into());

        let setup = file.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let format: u32 = setup.pragma_query_value(None, "user_version", |r| r.get(0))?;
        match format {
            0 => {
                setup.execute_batch(
                    "CREATE TABLE items (
                        id TEXT PRIMARY KEY,
                        version INTEGER NOT NULL,
                        sealed BLOB NOT NULL,
                        removed_at INTEGER
                     ) STRICT;
                     CREATE TABLE key_check (sealed BLOB NOT NULL) STRICT;
                     PRAGMA user_version = 1;",
                )?;
                setup.execute("INSERT INTO key_check VALUES (?1)", [seal(&lock, b"key check", b"ok")])?;
            }
            1 => {
                let check: Vec<u8> = setup.query_row("SELECT sealed FROM key_check", [], |r| r.get(0))?;
                unseal(&lock, b"key check", &check).ok_or(VaultError::WrongKey)?;
            }
            _ => return Err(VaultError::TooNew),
        }
        setup.commit()?;
        Ok(Self { file, lock })
    }

    pub fn add(&self, account: &Account) -> Result<Id, VaultError> {
        let id = Id(random::<16>().iter().map(|b| format!("{b:02x}")).collect());
        self.file.execute(
            "INSERT INTO items (id, version, sealed) VALUES (?1, 1, ?2)",
            params![id.0, self.lock_account(&id, 1, account)],
        )?;
        Ok(id)
    }

    pub fn change(&mut self, id: &Id, account: &Account) -> Result<(), VaultError> {
        let change = self.file.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version: i64 = change
            .query_row("SELECT version FROM items WHERE id = ?1 AND removed_at IS NULL", [&id.0], |r| r.get(0))
            .optional()?
            .ok_or(VaultError::NotFound)?;
        let sealed = seal(&self.lock, &label(id, version + 1), &write(account));
        change
            .execute("UPDATE items SET version = ?2, sealed = ?3 WHERE id = ?1", params![id.0, version + 1, sealed])?;
        change.commit()?;
        Ok(())
    }

    /// Every account, sorted by name. One damaged item stops the list, so nobody relies on a vault that was
    /// tampered with without knowing.
    pub fn list(&self) -> Result<Vec<Item>, VaultError> {
        self.read("removed_at IS NULL")
    }

    /// Accounts removed in the last 30 days.
    pub fn trash(&self) -> Result<Vec<Item>, VaultError> {
        self.read("removed_at IS NOT NULL")
    }

    pub fn remove(&self, id: &Id, now: u64) -> Result<(), VaultError> {
        let n = self.file.execute(
            "UPDATE items SET removed_at = ?2 WHERE id = ?1 AND removed_at IS NULL",
            params![id.0, now as i64],
        )?;
        if n == 1 { Ok(()) } else { Err(VaultError::NotFound) }
    }

    pub fn restore(&self, id: &Id) -> Result<(), VaultError> {
        let n = self
            .file
            .execute("UPDATE items SET removed_at = NULL WHERE id = ?1 AND removed_at IS NOT NULL", [&id.0])?;
        if n == 1 { Ok(()) } else { Err(VaultError::NotFound) }
    }

    /// Deletes accounts that have been in the trash for more than 30 days.
    pub fn empty_old_trash(&self, now: u64) -> Result<usize, VaultError> {
        let before = now.saturating_sub(TRASH_SECONDS) as i64;
        Ok(self.file.execute("DELETE FROM items WHERE removed_at < ?1", [before])?)
    }

    fn read(&self, which: &str) -> Result<Vec<Item>, VaultError> {
        let mut rows = self.file.prepare(&format!("SELECT id, version, sealed FROM items WHERE {which}"))?;
        let rows = rows.query_map([], |r| Ok((Id(r.get(0)?), r.get::<_, i64>(1)?, r.get::<_, Vec<u8>>(2)?)))?;
        let mut items = vec![];
        for row in rows {
            let (id, version, sealed) = row?;
            let account = unseal(&self.lock, &label(&id, version), &sealed)
                .and_then(|plain| read(&plain))
                .ok_or_else(|| VaultError::Damaged(id.clone()))?;
            items.push(Item { id, account });
        }
        items.sort_by_cached_key(|i| (i.account.issuer.to_lowercase(), i.account.name.to_lowercase(), i.id.0.clone()));
        Ok(items)
    }

    fn lock_account(&self, id: &Id, version: i64, account: &Account) -> Vec<u8> {
        seal(&self.lock, &label(id, version), &write(account))
    }
}

/// How an account is written inside its sealed box, here and in a backup.
#[derive(Serialize, Deserialize)]
pub(crate) struct Written {
    issuer: String,
    name: String,
    sites: Vec<Site>,
    key: Zeroizing<String>,
    algorithm: Algorithm,
    digits: u32,
    period: u64,
}

impl Written {
    pub(crate) fn new(a: &Account) -> Self {
        Self {
            issuer: a.issuer.clone(),
            name: a.name.clone(),
            sites: a.sites.clone(),
            key: a.key.reveal(),
            algorithm: a.algorithm,
            digits: a.digits,
            period: a.period,
        }
    }

    pub(crate) fn read(self) -> Option<Account> {
        Some(Account {
            key: SetupKey::from_base32(&self.key)?,
            issuer: self.issuer,
            name: self.name,
            sites: self.sites,
            algorithm: self.algorithm,
            digits: self.digits,
            period: self.period,
        })
    }
}

fn write(a: &Account) -> Zeroizing<Vec<u8>> {
    Zeroizing::new(serde_json::to_vec(&Written::new(a)).expect("an account is always valid JSON"))
}

fn read(plain: &[u8]) -> Option<Account> {
    serde_json::from_slice::<Written>(plain).ok()?.read()
}

/// Goes into the seal of every item. An item moved to another id or version no longer opens.
fn label(id: &Id, version: i64) -> Vec<u8> {
    format!("envi-authenticator item v1 {id} {version}").into_bytes()
}

pub(crate) fn seal(lock: &XChaCha20Poly1305, label: &[u8], plain: &[u8]) -> Vec<u8> {
    let nonce: [u8; NONCE] = random();
    let locked = lock
        .encrypt(&XNonce::from(nonce), Payload { msg: plain, aad: label })
        .expect("an account is far below the size limit");
    [nonce.as_slice(), &locked].concat()
}

pub(crate) fn unseal(lock: &XChaCha20Poly1305, label: &[u8], sealed: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let (nonce, locked) = sealed.split_first_chunk::<NONCE>()?;
    lock.decrypt(&XNonce::from(*nonce), Payload { msg: locked, aad: label }).ok().map(Zeroizing::new)
}

pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system can always give random bytes");
    bytes
}

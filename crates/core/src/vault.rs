use std::fmt;
use std::path::Path;

use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use rusqlite::{Connection, MAIN_DB, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::account::Account;
use crate::code::{Algorithm, SetupKey};
use crate::site::Site;
use crate::sync::{SyncKey, Synced};

const NONCE: usize = 24;
/// Removed accounts can be brought back for this long.
const TRASH_SECONDS: u64 = 30 * 24 * 60 * 60;

/// What syncing needs to know about each item:
/// - `changed_at`: when it was last changed, on whichever computer did that.
/// - `edit` and `sent`: the number of the newest change here, and of the last one the server got.
/// - `base` and `seen`: the version the server has now, and the highest one this computer ever saw.
/// - `gone`: deleted for good, with only the news of it left to send.
const ADD_SYNC: &str = "
    ALTER TABLE items ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN edit INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE items ADD COLUMN sent INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN base INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN seen INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN gone INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE sync (name TEXT NOT NULL, place INTEGER NOT NULL) STRICT;
    PRAGMA user_version = 2;";

/// Every change to an item says so. A change made after seeing another always counts as later, even when this
/// computer's clock is behind.
const TOUCH: &str = "edit = edit + 1, changed_at = max(?4, changed_at + 1)";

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

/// Something to send to the person's other computers.
#[derive(Debug)]
pub struct Change {
    pub id: String,
    /// The version this one replaces on the server. 0 means it isn't there yet.
    pub base: i64,
    pub version: i64,
    pub sealed: String,
    edit: i64,
}

/// Something another computer sent.
#[derive(Debug, Deserialize)]
pub struct Incoming {
    pub id: String,
    pub version: i64,
    pub sealed: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Received {
    /// The list looks different now.
    pub changed: bool,
    /// Items that didn't open with the sync key. They are left out.
    pub unreadable: usize,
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
        Self::set_up(Connection::open(path)?, key)
    }

    /// The same vault without a file, for browsers. `copy` is what `copy()` returned before.
    pub fn open_copy(copy: Option<&[u8]>, key: &VaultKey) -> Result<Self, VaultError> {
        let mut file = Connection::open_in_memory()?;
        if let Some(copy) = copy {
            file.deserialize_read_exact(MAIN_DB, copy, copy.len(), false)?;
        }
        Self::set_up(file, key)
    }

    /// The whole file. Everything private in it is locked with the vault key.
    pub fn copy(&mut self) -> Result<Vec<u8>, VaultError> {
        Ok(self.file.serialize(MAIN_DB)?.to_vec())
    }

    fn set_up(mut file: Connection, key: &VaultKey) -> Result<Self, VaultError> {
        file.busy_timeout(std::time::Duration::from_secs(5))?;
        let lock = XChaCha20Poly1305::new((&key.0).into());

        let setup = file.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let format: u32 = setup.pragma_query_value(None, "user_version", |r| r.get(0))?;
        match format {
            0 => {
                setup.execute_batch(&format!(
                    "CREATE TABLE items (
                        id TEXT PRIMARY KEY,
                        version INTEGER NOT NULL,
                        sealed BLOB NOT NULL,
                        removed_at INTEGER
                     ) STRICT;
                     CREATE TABLE key_check (sealed BLOB NOT NULL) STRICT;
                     {ADD_SYNC}"
                ))?;
                setup.execute("INSERT INTO key_check VALUES (?1)", [seal(&lock, b"key check", b"ok")])?;
            }
            1 | 2 => {
                let check: Vec<u8> = setup.query_row("SELECT sealed FROM key_check", [], |r| r.get(0))?;
                unseal(&lock, b"key check", &check).ok_or(VaultError::WrongKey)?;
                if format == 1 {
                    setup.execute_batch(ADD_SYNC)?;
                }
            }
            _ => return Err(VaultError::TooNew),
        }
        setup.commit()?;
        Ok(Self { file, lock })
    }

    pub fn add(&self, account: &Account) -> Result<Id, VaultError> {
        let id = Id(random::<16>().iter().map(|b| format!("{b:02x}")).collect());
        self.file.execute(
            "INSERT INTO items (id, version, sealed, changed_at) VALUES (?1, 1, ?2, ?3)",
            params![id.0, self.lock_account(&id, 1, account), now() as i64],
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
        change.execute(
            &format!("UPDATE items SET version = ?2, sealed = ?3, {TOUCH} WHERE id = ?1"),
            params![id.0, version + 1, sealed, now() as i64],
        )?;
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
        self.read("removed_at IS NOT NULL AND NOT gone")
    }

    pub fn remove(&self, id: &Id, now: u64) -> Result<(), VaultError> {
        let changed = self.file.execute(
            &format!("UPDATE items SET removed_at = ?2, {TOUCH} WHERE id = ?1 AND removed_at IS NULL"),
            params![id.0, now as i64, 0, self::now() as i64],
        )?;
        if changed == 1 { Ok(()) } else { Err(VaultError::NotFound) }
    }

    pub fn restore(&self, id: &Id) -> Result<(), VaultError> {
        let changed = self.file.execute(
            &format!(
                "UPDATE items SET removed_at = NULL, {TOUCH} WHERE id = ?1 AND removed_at IS NOT NULL AND NOT gone"
            ),
            params![id.0, 0, 0, now() as i64],
        )?;
        if changed == 1 { Ok(()) } else { Err(VaultError::NotFound) }
    }

    /// Deletes accounts that have been in the trash for more than 30 days.
    pub fn empty_old_trash(&self, now: u64) -> Result<usize, VaultError> {
        let before = now.saturating_sub(TRASH_SECONDS) as i64;
        // Other computers have to hear about the ones they know, so an empty row stays until that is done.
        let known = self.file.execute(
            &format!(
                "UPDATE items SET gone = 1, sealed = x'', {TOUCH} WHERE removed_at < ?1 AND NOT gone AND base > 0"
            ),
            params![before, 0, 0, self::now() as i64],
        )?;
        Ok(known + self.file.execute("DELETE FROM items WHERE removed_at < ?1 AND NOT gone", [before])?)
    }

    /// How far this vault has read this set of synced codes. Joining another set starts from the beginning.
    pub fn sync_place(&mut self, name: &str) -> Result<i64, VaultError> {
        let known: Option<(String, i64)> =
            self.file.query_row("SELECT name, place FROM sync", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        if let Some((known, place)) = known
            && known == name
        {
            return Ok(place);
        }
        self.forget_sync()?;
        self.file.execute("INSERT INTO sync VALUES (?1, 0)", [name])?;
        Ok(0)
    }

    /// Codes stay here, but nothing remembers that they were ever synced.
    pub fn forget_sync(&mut self) -> Result<(), VaultError> {
        let forget = self.file.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        forget.execute_batch(
            "DELETE FROM sync; DELETE FROM items WHERE gone; UPDATE items SET base = 0, seen = 0, sent = 0;",
        )?;
        forget.commit()?;
        Ok(())
    }

    /// Everything the other computers haven't been sent yet.
    pub fn changes(&self, key: &SyncKey) -> Result<Vec<Change>, VaultError> {
        let mut rows = self.file.prepare(
            "SELECT id, version, sealed, removed_at, gone, changed_at, base, seen, edit FROM items WHERE edit != sent",
        )?;
        let mut rows = rows.query([])?;
        let mut changes = vec![];
        while let Some(r) = rows.next()? {
            let (id, gone) = (Id(r.get(0)?), r.get::<_, bool>(4)?);
            let account = if gone {
                None
            } else {
                Some(Written::new(&self.open_account(&id, r.get(1)?, &r.get::<_, Vec<u8>>(2)?)?))
            };
            let item = Synced { account, removed_at: r.get(3)?, changed_at: r.get(5)? };
            let (base, seen): (i64, i64) = (r.get(6)?, r.get(7)?);
            let version = base.max(seen) + 1;
            let sealed = key.seal(&id, version, &item);
            changes.push(Change { id: id.0, base, version, sealed, edit: r.get(8)? });
        }
        Ok(changes)
    }

    /// The server has this change. If the item was changed again meanwhile, that is still to be sent.
    pub fn sent(&self, change: &Change) -> Result<(), VaultError> {
        self.file.execute(
            "UPDATE items SET base = ?2, seen = ?2, sent = ?3 WHERE id = ?1",
            params![change.id, change.version, change.edit],
        )?;
        self.file.execute("DELETE FROM items WHERE gone AND edit = sent", [])?;
        Ok(())
    }

    /// Takes in what other computers changed. When both sides changed an item, the later change wins.
    pub fn receive(&mut self, key: &SyncKey, items: &[Incoming], place: i64) -> Result<Received, VaultError> {
        // The same code may have been added on both computers before they knew of each other.
        let mut alone = self.read("removed_at IS NULL AND base = 0")?;
        let mut done = Received::default();
        let lock = self.lock.clone();
        let take = self.file.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        for item in items {
            let id = Id(item.id.clone());
            let here = take
                .query_row("SELECT version, changed_at, seen, edit != sent FROM items WHERE id = ?1", [&id.0], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, bool>(3)?))
                })
                .optional()?;
            let (version, changed_at, seen, unsent) = here.unwrap_or((0, 0, 0, false));
            if item.version == seen {
                continue;
            }
            if item.version < seen {
                // The server went back in time. What is here is newer, so send it again.
                take.execute("UPDATE items SET base = ?2, sent = edit - 1 WHERE id = ?1", params![id.0, item.version])?;
                continue;
            }
            let new = key.open(&id, item.version, &item.sealed);
            let valid = item.id.len() == 32 && item.id.bytes().all(|b| b.is_ascii_hexdigit());
            let Some(new) = new.filter(|_| valid) else {
                done.unreadable += 1;
                continue;
            };
            if unsent && changed_at > new.changed_at {
                take.execute("UPDATE items SET base = ?2, seen = ?2 WHERE id = ?1", params![id.0, item.version])?;
                continue;
            }
            let account = match new.account.map(Written::read) {
                Some(None) => {
                    done.unreadable += 1;
                    continue;
                }
                account => account.flatten(),
            };
            let Some(account) = account else {
                done.changed |= take.execute("DELETE FROM items WHERE id = ?1", [&id.0])? > 0;
                continue;
            };
            if new.removed_at.is_none()
                && let Some(i) = alone.iter().position(|a| a.id != id && a.account.same_key(&account))
            {
                take.execute("DELETE FROM items WHERE id = ?1", [&alone.swap_remove(i).id.0])?;
            }
            take.execute(
                "INSERT INTO items (id, version, sealed, removed_at, changed_at, base, seen, edit, sent)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, 1, 1)
                 ON CONFLICT (id) DO UPDATE SET version = ?2, sealed = ?3, removed_at = ?4, changed_at = ?5, base = ?6,
                   seen = ?6, sent = edit, gone = 0",
                params![
                    id.0,
                    version + 1,
                    seal(&lock, &label(&id, version + 1), &write(&account)),
                    new.removed_at,
                    new.changed_at,
                    item.version
                ],
            )?;
            done.changed = true;
        }
        take.execute("UPDATE sync SET place = ?1", [place])?;
        take.commit()?;
        Ok(done)
    }

    fn read(&self, which: &str) -> Result<Vec<Item>, VaultError> {
        let mut rows = self.file.prepare(&format!("SELECT id, version, sealed FROM items WHERE {which}"))?;
        let rows = rows.query_map([], |r| Ok((Id(r.get(0)?), r.get::<_, i64>(1)?, r.get::<_, Vec<u8>>(2)?)))?;
        let mut items = vec![];
        for row in rows {
            let (id, version, sealed) = row?;
            let account = self.open_account(&id, version, &sealed)?;
            items.push(Item { id, account });
        }
        items.sort_by_cached_key(|i| (i.account.issuer.to_lowercase(), i.account.name.to_lowercase(), i.id.0.clone()));
        Ok(items)
    }

    fn open_account(&self, id: &Id, version: i64, sealed: &[u8]) -> Result<Account, VaultError> {
        unseal(&self.lock, &label(id, version), sealed)
            .and_then(|plain| read(&plain))
            .ok_or_else(|| VaultError::Damaged(id.clone()))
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

/// Seconds since 1970. The standard clock doesn't exist in browsers, and `web_time` is the same one elsewhere.
pub fn now() -> u64 {
    web_time::SystemTime::now().duration_since(web_time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system can always give random bytes");
    bytes
}

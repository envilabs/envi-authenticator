//! The core of Envi Authenticator for browsers. It runs in a worker of its own, away from the page.
//!
//! JavaScript around it (`web/src/core.ts`) does what Rust can't do here: it keeps the locked vault in the browser's
//! storage and talks to the sync server. Everything goes in and out as JSON, and no setup key ever comes out, except
//! in `export`.

use authenticator_core::{
    Account, Change, Details, Drafts, Id, Incoming, Item, Join, PasswordKeys, Shown, SignInKey, SyncKey, Vault,
    VaultError, VaultKey, now, read_qr,
};
use serde::Serialize;
use serde_json::json;
use wasm_bindgen::prelude::wasm_bindgen;
use zeroize::Zeroizing;

type Told<T> = Result<T, String>;

/// Made before leaving for the sign-in page. It has to be locked before it is kept.
#[wasm_bindgen]
pub fn sign_in_key() -> Vec<u8> {
    SignInKey::random().bytes().to_vec()
}

/// The half of it that the sign-in page gets.
#[wasm_bindgen]
pub fn sign_in_public(key: Vec<u8>) -> Option<String> {
    Some(SignInKey::from_bytes(&Zeroizing::new(key))?.public())
}

/// The keys that the person's password made, which have to be locked too. Nothing when they aren't for this browser.
#[wasm_bindgen]
pub fn password_keys(key: Vec<u8>, sealed: &str, links: Vec<String>, email: &str) -> Option<Vec<u8>> {
    let key = SignInKey::from_bytes(&Zeroizing::new(key))?;
    Some(key.open(sealed, &links, email)?.bytes().to_vec())
}

#[wasm_bindgen]
pub struct Safe {
    vault: Vault,
    key: VaultKey,
    sync: Option<SyncKey>,
    drafts: Drafts,
    /// Made, but not in use until the person has saved its recovery key.
    new: Option<SyncKey>,
    join: Option<Join>,
    sending: Vec<Change>,
}

#[wasm_bindgen]
impl Safe {
    /// `keys` is what `keys()` returned before, and `copy` what `copy()` did. Without both, it starts empty.
    #[wasm_bindgen(constructor)]
    pub fn new(keys: Option<Vec<u8>>, copy: Option<Vec<u8>>) -> Told<Safe> {
        let (key, sync) = match keys.map(Zeroizing::new) {
            Some(keys) => {
                let (key, sync) = keys.split_first_chunk().ok_or("The saved key is damaged.")?;
                let sync = match sync {
                    [] => None,
                    sync => Some(SyncKey::from_bytes(sync).ok_or("The saved key is damaged.")?),
                };
                (VaultKey::from_bytes(*key), sync)
            }
            // A vault without its key must never be answered with a new key: that would hide the loss.
            None if copy.is_some() => return Err("Your codes are here, but the key that opens them is missing.".into()),
            None => (VaultKey::random(), None),
        };
        let vault = Vault::open_copy(copy.as_deref(), &key).map_err(text)?;
        vault.empty_old_trash(now()).map_err(text)?;
        Ok(Self { vault, key, sync, drafts: Drafts::default(), new: None, join: None, sending: vec![] })
    }

    /// The keys that open everything. They have to be locked before they are kept.
    pub fn keys(&self) -> Vec<u8> {
        let mut keys = self.key.bytes().to_vec();
        if let Some(sync) = &self.sync {
            keys.extend_from_slice(&sync.bytes());
        }
        keys
    }

    /// The vault, ready to be kept. It is locked already.
    pub fn copy(&mut self) -> Told<Vec<u8>> {
        self.vault.copy().map_err(text)
    }

    /// Another tab changed the vault.
    pub fn reload(&mut self, copy: &[u8]) -> Told<()> {
        self.vault = Vault::open_copy(Some(copy), &self.key).map_err(text)?;
        Ok(())
    }

    // --- codes -------------------------------------------------------------------

    pub fn codes(&self) -> Told<String> {
        let shown: Vec<_> = self.items()?.iter().map(|i| Shown::new(i.id.to_string(), &i.account, now())).collect();
        Ok(write(&shown))
    }

    pub fn read_text(&mut self, given: String) -> Told<String> {
        let saved = self.accounts()?;
        self.drafts.read_text(&Zeroizing::new(given), &saved, now()).map(|r| write(&r))
    }

    pub fn read_file(&mut self, bytes: Vec<u8>) -> Told<String> {
        let saved = self.accounts()?;
        self.drafts.read_file(&Zeroizing::new(bytes), &saved, now()).map(|r| write(&r))
    }

    /// Looks for setup QR codes in a grey picture. Nothing found is no error, because a camera keeps trying.
    pub fn read_picture(&mut self, width: usize, height: usize, picture: Vec<u8>) -> Told<Option<String>> {
        let links = Zeroizing::new(read_qr(width, height, picture).join("\n"));
        if links.is_empty() {
            return Ok(None);
        }
        let saved = self.accounts()?;
        self.drafts.read_links(&links, &saved, now()).map(|r| Some(write(&r)))
    }

    pub fn open_backup(&mut self, password: String) -> Told<String> {
        let saved = self.accounts()?;
        self.drafts.open_backup(&Zeroizing::new(password), &saved, now()).map(|r| write(&r))
    }

    pub fn drafts(&self) -> String {
        write(&self.drafts.shown(now()))
    }

    pub fn forget_drafts(&mut self) {
        self.drafts.clear();
    }

    pub fn save(&mut self, details: &str) -> Told<String> {
        let accounts = self.drafts.named(&read::<Vec<Details>>(details)?)?;
        let ids: Vec<_> = accounts
            .iter()
            .map(|a| self.vault.add(a).map(|id| id.to_string()))
            .collect::<Result<_, _>>()
            .map_err(text)?;
        self.drafts.clear();
        Ok(write(&ids))
    }

    pub fn edit(&mut self, id: &str, details: &str) -> Told<()> {
        let items = self.items()?;
        let mut item = items.into_iter().find(|i| i.id.to_string() == id).ok_or("That account isn't here any more.")?;
        read::<Details>(details)?.apply(&mut item.account)?;
        self.vault.change(&item.id, &item.account).map_err(text)
    }

    pub fn remove(&self, id: &str) -> Told<()> {
        self.vault.remove(&name(id)?, now()).map_err(text)
    }

    pub fn restore(&self, id: &str) -> Told<()> {
        self.vault.restore(&name(id)?).map_err(text)
    }

    pub fn trash(&self) -> Told<String> {
        let show = |i: &Item| json!({ "id": i.id.to_string(), "issuer": i.account.issuer, "name": i.account.name });
        Ok(write(&self.vault.trash().map_err(text)?.iter().map(show).collect::<Vec<_>>()))
    }

    /// Every setup key as plain text, for moving to another app.
    pub fn export(&self) -> Told<String> {
        let accounts = self.accounts()?;
        if accounts.is_empty() {
            return Err("There are no codes to export yet.".into());
        }
        Ok(accounts.iter().map(|a| format!("{}\n", *a.link())).collect())
    }

    // --- sync --------------------------------------------------------------------

    pub fn syncs(&self) -> bool {
        self.sync.is_some()
    }

    /// The first device: makes the key that locks synced codes, and the recovery key that opens it.
    pub fn sync_first(&mut self) -> String {
        let key = SyncKey::random();
        let (code, copy) = key.recovery();
        let made = json!({ "recoveryKey": *code, "name": key.name(), "recovery": copy });
        self.new = Some(key);
        made.to_string()
    }

    /// The recovery key is saved and the server knows this set of codes.
    pub fn sync_started(&mut self) -> Told<()> {
        self.sync = Some(self.new.take().ok_or("This took too long. Go back and try again.")?);
        Ok(())
    }

    /// Asks to join the person's other devices.
    pub fn sync_join(&mut self) -> String {
        let join = Join::new();
        let made = json!({ "code": *join.code, "id": join.request, "proof": join.check });
        self.join = Some(join);
        made.to_string()
    }

    pub fn sync_joined(&mut self, answer: &str) -> Told<()> {
        let key = self.join.as_ref().and_then(|j| j.open(answer));
        self.sync = Some(key.ok_or("The answer couldn't be read. Go back to get a new code.")?);
        self.join = None;
        Ok(())
    }

    pub fn sync_recover(&mut self, name: &str, copy: &str, code: String) -> Told<()> {
        let key = SyncKey::from_recovery(name, copy, &Zeroizing::new(code));
        self.sync = Some(key.ok_or("That recovery key doesn't open your codes. It has 24 letters and digits.")?);
        Ok(())
    }

    /// False when these keys don't open it.
    pub fn sync_by_password(&mut self, name: &str, copy: &str, keys: Vec<u8>) -> bool {
        let keys = PasswordKeys::from_bytes(&Zeroizing::new(keys));
        let key = keys.and_then(|keys| SyncKey::from_password(name, copy, &keys));
        self.sync = key.or(self.sync.take());
        self.sync.as_ref().is_some_and(|key| key.name() == name)
    }

    /// A copy of the sync key for the password to open, or nothing when the server's copy is good.
    pub fn sync_password_copy(&self, keys: Vec<u8>, copy: Option<String>) -> Told<Option<String>> {
        let keys = PasswordKeys::from_bytes(&Zeroizing::new(keys)).ok_or("The saved key is damaged.")?;
        let key = self.key()?;
        Ok(key.needs_password_copy(&keys, copy.as_deref()).then(|| key.password_copy(&keys)))
    }

    /// The answer for a waiting device, or nothing when the code isn't for that one.
    pub fn sync_answer(&self, id: &str, proof: &str, code: &str) -> Option<String> {
        self.sync.as_ref()?.answer(id, proof, code)
    }

    pub fn sync_recovery(&self) -> Told<String> {
        let (code, copy) = self.key()?.recovery();
        Ok(json!({ "recoveryKey": *code, "recovery": copy }).to_string())
    }

    pub fn sync_name(&self) -> Option<String> {
        self.sync.as_ref().map(SyncKey::name)
    }

    /// Codes stay, but nothing here syncs any more.
    pub fn sync_forget(&mut self) -> Told<()> {
        self.sync = None;
        self.vault.forget_sync().map_err(text)
    }

    pub fn sync_place(&mut self) -> Told<f64> {
        let name = self.key()?.name();
        Ok(self.vault.sync_place(&name).map_err(text)? as f64)
    }

    pub fn sync_receive(&mut self, items: &str, place: f64) -> Told<String> {
        let items: Vec<Incoming> = read(items)?;
        let key = self.key()?.clone();
        let done = self.vault.receive(&key, &items, place as i64).map_err(text)?;
        Ok(json!({ "changed": done.changed, "unreadable": done.unreadable }).to_string())
    }

    /// Up to `most` changes the server hasn't got yet.
    pub fn sync_changes(&mut self, most: usize) -> Told<String> {
        self.sending = self.vault.changes(self.key()?).map_err(text)?;
        self.sending.truncate(most);
        let show = |c: &Change| json!({ "id": c.id, "base": c.base, "version": c.version, "sealed": c.sealed });
        Ok(write(&self.sending.iter().map(show).collect::<Vec<_>>()))
    }

    /// The server took the last changes, except these.
    pub fn sync_sent(&mut self, refused: &str) -> Told<()> {
        let refused: Vec<String> = read(refused)?;
        for change in self.sending.drain(..).filter(|c| !refused.contains(&c.id)) {
            self.vault.sent(&change).map_err(text)?;
        }
        Ok(())
    }

    fn key(&self) -> Told<&SyncKey> {
        self.sync.as_ref().ok_or_else(|| "Sync isn't on here.".into())
    }

    fn items(&self) -> Told<Vec<Item>> {
        self.vault.list().map_err(text)
    }

    fn accounts(&self) -> Told<Vec<Account>> {
        Ok(self.items()?.into_iter().map(|i| i.account).collect())
    }
}

fn text(problem: VaultError) -> String {
    problem.to_string()
}

fn write(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("what we show is always valid JSON")
}

fn read<T: serde::de::DeserializeOwned>(given: &str) -> Told<T> {
    serde_json::from_str(given).map_err(|_| "That couldn't be read.".into())
}

fn name(id: &str) -> Told<Id> {
    read(&write(&id))
}

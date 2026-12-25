//! Locks codes for the trip between someone's computers. The server only ever holds what comes out of here.
//!
//! One random key locks everything that is synced. Three things can carry it to another computer: the key that the
//! Envi password makes (`unlock.rs`), the recovery key, and the short code a new computer shows. The last two are random
//! codes that people read and type.

use std::fmt;

use chacha20poly1305::{KeyInit, XChaCha20Poly1305};
use data_encoding::{BASE64, HEXLOWER};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::backup::{COST, stretch};
use crate::unlock::PasswordKeys;
use crate::vault::{Id, Written, random, seal, unseal};

/// Letters and digits that can't be mistaken for each other. 32 of them, so each carries five bits.
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// 60 random bits. Each guess also costs 64 MB and three rounds of Argon2id.
const JOIN_CODE: usize = 12;
/// 120 random bits, because this one stays on the server for years.
const RECOVERY_KEY: usize = 24;
/// Sealed items are padded to a multiple of this, so their size doesn't hint at a name.
const PAD: usize = 512;

/// The key that locks synced codes, and which set of codes it belongs to. The name isn't secret.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct SyncKey {
    name: [u8; 16],
    key: [u8; 32],
}

impl fmt::Debug for SyncKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SyncKey(hidden)")
    }
}

impl SyncKey {
    pub fn random() -> Self {
        Self { name: random(), key: random() }
    }

    pub fn name(&self) -> String {
        HEXLOWER.encode(&self.name)
    }

    /// For the system's key store.
    pub fn bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new([self.name.as_slice(), &self.key].concat())
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let (name, key) = bytes.split_first_chunk()?;
        Some(Self { name: *name, key: key.try_into().ok()? })
    }

    /// Makes a recovery key, and the locked copy of this key that it opens. The server keeps the copy.
    pub fn recovery(&self) -> (Zeroizing<String>, String) {
        let (code, salt) = (new_code(RECOVERY_KEY), random::<16>());
        let lock = lock(&code, &salt).expect("our own cost is valid");
        let sealed = seal(&lock, &recovery_label(&self.name()), &self.bytes());
        (code, BASE64.encode(&[salt.as_slice(), &sealed].concat()))
    }

    /// `None` when the recovery key is wrong.
    pub fn from_recovery(name: &str, copy: &str, code: &str) -> Option<Self> {
        let copy = BASE64.decode(copy.as_bytes()).ok()?;
        let (salt, sealed) = copy.split_first_chunk()?;
        let key = Self::from_bytes(&unseal(&lock(&clean(code, RECOVERY_KEY)?, salt)?, &recovery_label(name), sealed)?)?;
        (key.name() == name).then_some(key)
    }

    /// The locked copy of this key that the Envi password opens. The server keeps it.
    pub fn password_copy(&self, keys: &PasswordKeys) -> String {
        BASE64.encode(&seal(&keys.newest(), &password_label(&self.name()), &self.bytes()))
    }

    /// `None` when the copy was made with a password that these keys don't know.
    pub fn from_password(name: &str, copy: &str, keys: &PasswordKeys) -> Option<Self> {
        let copy = BASE64.decode(copy.as_bytes()).ok()?;
        let key = Self::from_bytes(&keys.locks().find_map(|lock| unseal(&lock, &password_label(name), &copy))?)?;
        (key.name() == name).then_some(key)
    }

    /// True when the server's copy is missing, or was made before the last password change.
    pub fn needs_password_copy(&self, keys: &PasswordKeys, copy: Option<&str>) -> bool {
        let open =
            |copy: &str| unseal(&keys.newest(), &password_label(&self.name()), &BASE64.decode(copy.as_bytes()).ok()?);
        copy.and_then(open).is_none_or(|bytes| *bytes != *self.bytes())
    }

    /// Answers a new computer. `None` when the code doesn't belong to this request.
    pub fn answer(&self, request: &str, check: &str, code: &str) -> Option<String> {
        let lock = join_lock(request, &clean(code, JOIN_CODE)?)?;
        unseal(&lock, &join_label(request, "check"), &BASE64.decode(check.as_bytes()).ok()?)?;
        Some(BASE64.encode(&seal(&lock, &join_label(request, "answer"), &self.bytes())))
    }

    fn lock(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new((&self.key).into())
    }

    pub(crate) fn seal(&self, id: &Id, version: i64, item: &Synced) -> String {
        let mut plain = Zeroizing::new(serde_json::to_vec(item).expect("an item is always valid JSON"));
        // Spaces after JSON change nothing when it is read.
        let padded = plain.len().next_multiple_of(PAD);
        plain.resize(padded, b' ');
        BASE64.encode(&seal(&self.lock(), &self.label(id, version), &plain))
    }

    pub(crate) fn open(&self, id: &Id, version: i64, sealed: &str) -> Option<Synced> {
        let plain = unseal(&self.lock(), &self.label(id, version), &BASE64.decode(sealed.as_bytes()).ok()?)?;
        serde_json::from_slice(&plain).ok()
    }

    /// Goes into every seal, so the server can't swap two items or pass off an old one as new.
    fn label(&self, id: &Id, version: i64) -> Vec<u8> {
        format!("envi-authenticator sync v1 {} {id} {version}", self.name()).into_bytes()
    }
}

/// A new computer asking to join. The code never goes to the server, so the server can neither open the answer nor
/// make one up.
pub struct Join {
    pub request: String,
    pub code: Zeroizing<String>,
    /// Lets the other computer notice a typing mistake.
    pub check: String,
    lock: XChaCha20Poly1305,
}

impl Join {
    pub fn new() -> Self {
        let (request, code) = (HEXLOWER.encode(&random::<16>()), new_code(JOIN_CODE));
        let lock = join_lock(&request, &code).expect("our own cost is valid");
        let check = BASE64.encode(&seal(&lock, &join_label(&request, "check"), b"ok"));
        Self { request, code, check, lock }
    }

    pub fn open(&self, answer: &str) -> Option<SyncKey> {
        let answer = BASE64.decode(answer.as_bytes()).ok()?;
        SyncKey::from_bytes(&unseal(&self.lock, &join_label(&self.request, "answer"), &answer)?)
    }
}

impl Default for Join {
    fn default() -> Self {
        Self::new()
    }
}

/// What is inside a synced item. Without an account it was deleted for good.
#[derive(Serialize, Deserialize)]
pub(crate) struct Synced {
    pub account: Option<Written>,
    pub removed_at: Option<i64>,
    pub changed_at: i64,
}

fn recovery_label(name: &str) -> Vec<u8> {
    format!("envi-authenticator recovery v1 {name}").into_bytes()
}

fn password_label(name: &str) -> Vec<u8> {
    format!("envi-authenticator password v1 {name}").into_bytes()
}

fn join_label(request: &str, part: &str) -> Vec<u8> {
    format!("envi-authenticator join v1 {request} {part}").into_bytes()
}

fn join_lock(request: &str, code: &str) -> Option<XChaCha20Poly1305> {
    lock(code, &HEXLOWER.decode(request.as_bytes()).ok()?.try_into().ok()?)
}

fn lock(code: &str, salt: &[u8; 16]) -> Option<XChaCha20Poly1305> {
    let key = Zeroizing::new(stretch(&code.replace('-', ""), salt, COST)?);
    Some(XChaCha20Poly1305::new((&*key).into()))
}

/// Random letters in groups of four.
fn new_code(length: usize) -> Zeroizing<String> {
    let bytes = Zeroizing::new(random::<RECOVERY_KEY>());
    let mut code = Zeroizing::new(String::new());
    for (i, byte) in bytes[..length].iter().enumerate() {
        if i > 0 && i % 4 == 0 {
            code.push('-');
        }
        // 256 is a multiple of 32, so every letter is equally likely.
        code.push(LETTERS[usize::from(byte % 32)].into());
    }
    code
}

/// Reads a code the way people type it: any case, any spacing, and the letters we never use taken for the digits
/// they look like.
fn clean(code: &str, length: usize) -> Option<Zeroizing<String>> {
    let mut clean = Zeroizing::new(String::new());
    for letter in code.chars().filter(|c| !c.is_whitespace() && *c != '-') {
        clean.push(match letter.to_ascii_uppercase() {
            'I' | 'L' => '1',
            'O' => '0',
            other if other.is_ascii() && LETTERS.contains(&(other as u8)) => other,
            _ => return None,
        });
    }
    (clean.len() == length).then_some(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_recovery_key_brings_the_sync_key_back() {
        let key = SyncKey::random();
        let (code, copy) = key.recovery();
        assert_eq!(code.len(), 29, "{}", code.len());
        let sloppy = code.to_lowercase().replace('-', "  ").replace('1', "l").replace('0', "o");
        assert_eq!(SyncKey::from_recovery(&key.name(), &copy, &sloppy).unwrap().bytes(), key.bytes());

        assert!(SyncKey::from_recovery(&SyncKey::random().name(), &copy, &code).is_none(), "another set of codes");
        let (other, _) = key.recovery();
        assert!(SyncKey::from_recovery(&key.name(), &copy, &other).is_none());
        assert!(SyncKey::from_recovery(&key.name(), &copy, "").is_none());
        assert!(SyncKey::from_recovery(&key.name(), "AAAA", &code).is_none());
    }

    /// Writes an example for the phone app's tests: `cargo test -p authenticator-core writes_an_example -- --ignored`
    #[test]
    #[ignore = "only for making the example again"]
    fn writes_an_example() {
        use data_encoding::BASE64URL_NOPAD;
        let key = SyncKey { name: [5; 16], key: [6; 32] };
        let mut account =
            crate::Account::from_link("otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP&issuer=GitHub").unwrap();
        account.sites = crate::usual_site("GitHub").into_iter().collect();
        let id: Id = serde_json::from_str("\"00112233445566778899aabbccddeeff\"").unwrap();
        let item = Synced { account: Some(Written::new(&account)), removed_at: None, changed_at: 1_700_000_000 };
        let (code, copy) = key.recovery();
        let join = Join::new();
        let example = serde_json::json!({
            "key": BASE64URL_NOPAD.encode(&key.bytes()), "name": key.name(),
            "item": { "id": id, "version": 3, "sealed": key.seal(&id, 3, &item) },
            "password": key.password_copy(&PasswordKeys::from_bytes(&[3; 32]).unwrap()),
            "recovery": { "code": *code, "copy": copy },
            "join": { "request": join.request, "check": join.check, "code": *join.code },
        });
        std::fs::write("test/sync.json", serde_json::to_string_pretty(&example).unwrap() + "\n").unwrap();
    }

    #[test]
    fn the_password_brings_the_sync_key_back_even_after_it_changed() {
        let keys =
            |list: &[u8]| PasswordKeys::from_bytes(&list.iter().flat_map(|n| [*n; 32]).collect::<Vec<_>>()).unwrap();
        let (key, old) = (SyncKey::random(), keys(&[1]));
        let copy = key.password_copy(&old);
        let open = |keys: &PasswordKeys| SyncKey::from_password(&key.name(), &copy, keys).map(|k| k.bytes());
        assert_eq!(open(&old).unwrap(), key.bytes());
        assert!(!key.needs_password_copy(&old, Some(&copy)));

        // Changed twice since: the oldest key still opens it, and then it is locked with the newest.
        let changed = keys(&[3, 2, 1]);
        assert_eq!(open(&changed).unwrap(), key.bytes());
        assert!(key.needs_password_copy(&changed, Some(&copy)));
        assert!(!key.needs_password_copy(&keys(&[3]), Some(&key.password_copy(&changed))));

        assert!(open(&keys(&[9])).is_none(), "another password");
        assert!(SyncKey::from_password(&SyncKey::random().name(), &copy, &old).is_none(), "another set of codes");
        assert!(key.needs_password_copy(&old, None));
        assert!(key.needs_password_copy(&old, Some("nonsense")));
        assert!(key.needs_password_copy(&old, Some(&SyncKey::random().password_copy(&old))));
    }

    #[test]
    fn a_new_computer_joins_with_the_code_on_its_screen() {
        let (key, join) = (SyncKey::random(), Join::new());
        assert_eq!(join.code.len(), 14);
        let answer = key.answer(&join.request, &join.check, &join.code).unwrap();
        assert_eq!(join.open(&answer).unwrap().bytes(), key.bytes());

        // Without the code nobody can make an answer, not even by handing back what was sent.
        assert!(join.open(&join.check).is_none());
        let other = Join::new();
        assert!(key.answer(&join.request, &join.check, &other.code).is_none());
        assert!(join.open(&key.answer(&other.request, &other.check, &other.code).unwrap()).is_none());
        assert!(key.answer("nonsense", &join.check, &join.code).is_none());
        assert!(key.answer(&join.request, &join.check, "ABCD-EFGH").is_none());
    }
}

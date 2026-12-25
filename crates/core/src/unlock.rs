//! Opens synced codes with the Envi password. The app never sees the password.
//!
//! Envi's sign-in page turns the password into several keys in the browser. One of them is only for Authenticator, and
//! the page locks it so that only the app that started this sign-in can open it. Envi's servers pass the box on and
//! can't open it. The page's half is `client/keys.ts` in Envi Auth, and `test/unlock.json` was made with it.

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use chacha20poly1305::XChaCha20Poly1305;
use data_encoding::BASE64URL_NOPAD;
use hkdf::Hkdf;
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::vault::random;

const KEY: usize = 32;

/// Made for one sign-in. Its public half goes to the sign-in page.
pub struct SignInKey(StaticSecret);

impl SignInKey {
    pub fn random() -> Self {
        Self(random().into())
    }

    /// A browser leaves the page to sign in, so it has to keep this until it is back.
    pub fn bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.0.as_bytes().to_vec())
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        Some(Self(<[u8; KEY]>::try_from(bytes).ok()?.into()))
    }

    pub fn public(&self) -> String {
        BASE64URL_NOPAD.encode(PublicKey::from(&self.0).as_bytes())
    }

    /// Opens what the sign-in page made for this person. `links` lead back to the keys of their older passwords.
    pub fn open(&self, sealed: &str, links: &[String], email: &str) -> Option<PasswordKeys> {
        let sealed = BASE64URL_NOPAD.decode(sealed.as_bytes()).ok()?;
        let (theirs, sealed) = sealed.split_first_chunk::<KEY>()?;
        let shared = self.0.diffie_hellman(&PublicKey::from(*theirs));
        if !shared.was_contributory() {
            return None;
        }
        let salt = [theirs.as_slice(), PublicKey::from(&self.0).as_bytes()].concat();
        let mut lock = Zeroizing::new([0; KEY]);
        Hkdf::<Sha256>::new(Some(&salt), shared.as_bytes()).expand(b"envi/seal/v1", &mut *lock).ok()?;
        let mut keys = PasswordKeys(open(&lock, sealed, &format!("unlock|authenticator|{email}"))?.to_vec());
        for link in links {
            let last = keys.0.last_chunk::<KEY>()?;
            let link = BASE64URL_NOPAD.decode(link.as_bytes()).ok();
            // A broken link only hides older passwords.
            let Some(older) = link.and_then(|l| open(last, &l, &format!("key-link|authenticator|{email}"))) else {
                break;
            };
            keys.0 = [Zeroizing::new(std::mem::take(&mut keys.0)).as_slice(), older.as_slice()].concat();
        }
        Some(keys)
    }
}

/// The key the person's password makes, then the ones from their older passwords.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct PasswordKeys(Vec<u8>);

impl PasswordKeys {
    pub fn bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.0.clone())
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        (!bytes.is_empty() && bytes.len().is_multiple_of(KEY)).then(|| Self(bytes.to_vec()))
    }

    pub(crate) fn newest(&self) -> XChaCha20Poly1305 {
        self.locks().next().expect("there is always one")
    }

    pub(crate) fn locks(&self) -> impl Iterator<Item = XChaCha20Poly1305> {
        self.0.as_chunks::<KEY>().0.iter().map(|key| XChaCha20Poly1305::new(key.into()))
    }
}

fn open(key: &[u8; KEY], sealed: &[u8], label: &str) -> Option<Zeroizing<[u8; KEY]>> {
    let (nonce, sealed) = sealed.split_first_chunk::<12>()?;
    let payload = Payload { msg: sealed, aad: label.as_bytes() };
    let plain = Zeroizing::new(Aes256Gcm::new(key.into()).decrypt(&Nonce::from(*nonce), payload).ok()?);
    Some(Zeroizing::new(plain.as_slice().try_into().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Example {
        secret: String,
        public: String,
        email: String,
        sealed: String,
        links: Vec<String>,
        keys: Vec<String>,
    }

    fn example() -> (SignInKey, Example) {
        let e: Example = serde_json::from_str(include_str!("../test/unlock.json")).unwrap();
        (SignInKey::from_bytes(&BASE64URL_NOPAD.decode(e.secret.as_bytes()).unwrap()).unwrap(), e)
    }

    #[test]
    fn opens_what_the_sign_in_page_makes() {
        let (key, e) = example();
        assert_eq!(key.public(), e.public);
        let keys = key.open(&e.sealed, &e.links, &e.email).unwrap();
        let said: Vec<_> = keys.0.chunks(KEY).map(|k| BASE64URL_NOPAD.encode(k)).collect();
        assert_eq!(said, e.keys);
        assert_eq!(PasswordKeys::from_bytes(&keys.bytes()).unwrap().0, keys.0);
    }

    #[test]
    fn nothing_else_opens_it() {
        let (key, mut e) = example();
        assert!(SignInKey::random().open(&e.sealed, &e.links, &e.email).is_none(), "another sign-in");
        assert!(key.open(&e.sealed, &e.links, "bob@example.com").is_none(), "another person");
        assert!(key.open("", &[], &e.email).is_none());
        // A key that would make the shared secret known to everyone.
        let mut box_ = BASE64URL_NOPAD.decode(e.sealed.as_bytes()).unwrap();
        box_[..KEY].fill(0);
        assert!(key.open(&BASE64URL_NOPAD.encode(&box_), &[], &e.email).is_none());
        // A broken link leaves the newest key working.
        e.links.swap(0, 1);
        assert_eq!(key.open(&e.sealed, &e.links, &e.email).unwrap().0.len(), KEY);
        assert!(PasswordKeys::from_bytes(&[]).is_none() && PasswordKeys::from_bytes(&[1; 33]).is_none());
    }
}

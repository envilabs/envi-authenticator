//! Opens the password-locked exports of Ente Auth and Proton Authenticator. Their formats come from their own open
//! source code. What comes out is their unlocked export, which `import.rs` reads.

use std::fmt;

use aes_gcm::Aes256Gcm;
use argon2::{Algorithm, Argon2, Block, Params, Version};
use chacha20::cipher::{Array, KeyIvInit, StreamCipher, StreamCipherSeek};
use chacha20::{R20, hchacha};
use chacha20poly1305::KeyInit;
use chacha20poly1305::aead::{Aead, Payload};
use data_encoding::BASE64;
use poly1305::Poly1305;
use serde::Deserialize;
use zeroize::Zeroizing;

/// As much as Ente itself asks for: 1 GB of memory, four rounds. With less memory it uses more rounds.
const MOST_MEMORY: u64 = 1 << 30;
const MOST_WORK: u64 = MOST_MEMORY * 4;

#[derive(Deserialize)]
#[serde(untagged)]
pub enum ForeignExport {
    #[serde(rename_all = "camelCase")]
    Ente {
        version: u32,
        kdf_params: EnteCost,
        encrypted_data: String,
        encryption_nonce: String,
    },
    Proton {
        version: u32,
        salt: String,
        content: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnteCost {
    mem_limit: u64,
    ops_limit: u32,
    salt: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ForeignError {
    Damaged,
    TooNew,
    /// Phones can't always spare what Ente's lock needs.
    Memory,
    WrongPassword,
}

impl fmt::Display for ForeignError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Damaged => "That export is damaged. Export it again from the other app.",
            Self::TooNew => "The other app has a newer kind of export. Export it again without a password.",
            Self::Memory => "This device doesn't have enough memory to open it. Use a computer, or export it again without a password.",
            Self::WrongPassword => "That password doesn't open this export.",
        })
    }
}

impl std::error::Error for ForeignError {}

impl ForeignExport {
    pub fn read(file: &str) -> Option<Self> {
        serde_json::from_str(file).ok()
    }

    /// The app it came from, as people know it.
    pub fn app(&self) -> &'static str {
        match self {
            Self::Ente { .. } => "Ente Auth",
            Self::Proton { .. } => "Proton Authenticator",
        }
    }

    /// Slow on purpose: that is what protects the file from guessing.
    pub fn open(&self, password: &str) -> Result<Zeroizing<String>, ForeignError> {
        let plain = match self {
            Self::Ente { version: 1, kdf_params: cost, encrypted_data, encryption_nonce } => {
                let work = cost.mem_limit.checked_mul(cost.ops_limit.into());
                if cost.mem_limit > MOST_MEMORY || work.is_none_or(|w| w > MOST_WORK) {
                    return Err(ForeignError::Damaged);
                }
                let memory = (cost.mem_limit / 1024) as u32;
                let key = stretch(password, &bytes(&cost.salt)?, memory, cost.ops_limit)?;
                let header = bytes(encryption_nonce)?.try_into().map_err(|_| ForeignError::Damaged)?;
                open_stream(&key, &header, &bytes(encrypted_data)?)
            }
            Self::Proton { version: 1, salt, content } => {
                let key = stretch(password, &bytes(salt)?, 19 * 1024, 2)?;
                let content = bytes(content)?;
                let (nonce, locked) = content.split_first_chunk::<12>().ok_or(ForeignError::Damaged)?;
                let payload = Payload { msg: locked, aad: b"proton.authenticator.export.v1" };
                Aes256Gcm::new((&*key).into()).decrypt(&(*nonce).into(), payload).ok().map(Zeroizing::new)
            }
            _ => return Err(ForeignError::TooNew),
        };
        let plain = plain.ok_or(ForeignError::WrongPassword)?;
        std::str::from_utf8(&plain).map(|text| Zeroizing::new(text.into())).map_err(|_| ForeignError::Damaged)
    }
}

fn bytes(text: &str) -> Result<Vec<u8>, ForeignError> {
    BASE64.decode(text.as_bytes()).map_err(|_| ForeignError::Damaged)
}

fn stretch(password: &str, salt: &[u8], memory: u32, rounds: u32) -> Result<Zeroizing<[u8; 32]>, ForeignError> {
    let cost = Params::new(memory, rounds, 1, Some(32)).map_err(|_| ForeignError::Damaged)?;
    // Asked for first, because running out of memory would otherwise end the app.
    let mut blocks: Vec<Block> = vec![];
    blocks.try_reserve_exact(cost.block_count()).map_err(|_| ForeignError::Memory)?;
    blocks.resize(cost.block_count(), Block::default());
    let mut key = Zeroizing::new([0; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, cost)
        .hash_password_into_with_memory(password.as_bytes(), salt, &mut *key, &mut blocks)
        .map_err(|_| ForeignError::Damaged)?;
    Ok(key)
}

/// Opens a libsodium "secretstream" that holds one message. `None` when the password is wrong.
fn open_stream(key: &[u8; 32], header: &[u8; 24], sealed: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let (body, seal) = sealed.split_last_chunk::<16>()?;
    let (tag, locked) = body.split_first()?;
    let (first, rest) = header.split_first_chunk::<16>()?;
    let key = hchacha::<R20>(key.into(), first.into());
    // The message counter, which starts at 1, then the rest of the header.
    let mut nonce = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    nonce[4..].copy_from_slice(rest);
    let mut stream = chacha20::ChaCha20::new(&key, &Array::from(nonce));

    let mut seal_key = Zeroizing::new([0; 32]);
    stream.apply_keystream(&mut *seal_key);
    // The tag takes a whole block, of which only its first byte is kept.
    let mut block = [0; 64];
    block[0] = *tag;
    stream.seek(64u32);
    stream.apply_keystream(&mut block);
    block[0] = *tag;

    let mut signed = [block.as_slice(), locked].concat();
    // libsodium pads by this many bytes. It isn't the usual rule, but files depend on it.
    signed.resize(signed.len() + locked.len() % 16, 0);
    signed.extend(0u64.to_le_bytes());
    signed.extend((64 + locked.len() as u64).to_le_bytes());
    if Poly1305::new((&*seal_key).into()).compute_unpadded(&signed).as_slice() != seal {
        return None;
    }

    let mut plain = Zeroizing::new(locked.to_vec());
    stream.seek(128u32);
    stream.apply_keystream(&mut plain);
    Some(plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Made with libsodium and OpenSSL, not with this code. All use the password "a password".
    const ENTE: &str = include_str!("../test/ente.json");
    const ENTE_FULL: &str = include_str!("../test/ente-full.json");
    const PROTON: &str = include_str!("../test/proton.json");

    #[test]
    fn opens_locked_exports() {
        for (file, app, inside) in [(ENTE, "Ente Auth", "trashed"), (PROTON, "Proton Authenticator", "entry_type")] {
            let export = ForeignExport::read(file).unwrap();
            assert_eq!(export.app(), app);
            assert!(export.open("a password").unwrap().contains(inside));
            assert_eq!(export.open("another password").unwrap_err(), ForeignError::WrongPassword);
        }
    }

    // Takes 1 GB of memory, as a real export from Ente does.
    // cargo test --release -p authenticator-core full_strength -- --ignored
    #[test]
    #[ignore = "slow"]
    fn opens_an_export_at_full_strength() {
        assert!(ForeignExport::read(ENTE_FULL).unwrap().open("a password").unwrap().contains("GitHub"));
    }

    #[test]
    fn refuses_what_it_can_not_open() {
        assert!(ForeignExport::read("{}").is_none());
        assert!(ForeignExport::read(r#"{"version":1,"entries":[]}"#).is_none());
        let try_it = |file: String| ForeignExport::read(&file).unwrap().open("a password").unwrap_err();
        assert_eq!(try_it(ENTE.replace("\"version\": 1", "\"version\": 2")), ForeignError::TooNew);
        assert_eq!(try_it(ENTE.replace("1048576", "99999999999999")), ForeignError::Damaged);
        assert_eq!(try_it(ENTE.replace("\"opsLimit\": 2", "\"opsLimit\": 4000000000")), ForeignError::Damaged);
        assert_eq!(try_it(PROTON.replace("\"salt\": \"", "\"salt\": \"!")), ForeignError::Damaged);
        assert_eq!(
            try_it(r#"{"version":1,"salt":"AAAAAAAAAAAAAAAAAAAAAA==","content":"AAAA"}"#.into()),
            ForeignError::Damaged
        );
    }
}

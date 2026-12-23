use std::fmt;

use data_encoding::BASE32_NOPAD;
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use zeroize::Zeroizing;

/// The secret a site shares when two-step sign-in is set up. It can make every future code, so it is wiped from
/// memory after use and has no way to print itself.
#[derive(Clone, PartialEq, Eq)]
pub struct SetupKey(Zeroizing<Vec<u8>>);

impl SetupKey {
    /// Reads a key as sites show it. Spaces, dashes, lower case and trailing `=` are all common.
    pub fn from_base32(text: &str) -> Option<Self> {
        let clean: Zeroizing<String> = Zeroizing::new(
            text.chars()
                .filter(|c| !c.is_whitespace() && *c != '-')
                .collect::<String>()
                .trim_end_matches('=')
                .to_ascii_uppercase(),
        );
        // Some sites cut the text short and leave spare bits in the last letter. Other apps accept that, so we do too.
        let mut reader = data_encoding::Specification::new();
        reader.symbols.push_str("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567");
        reader.check_trailing_bits = false;
        let bytes = reader.encoding().ok()?.decode(clean.as_bytes()).ok()?;
        (!bytes.is_empty()).then(|| Self(Zeroizing::new(bytes)))
    }

    /// A key that is already bytes, as in Google's transfer codes.
    pub(crate) fn from_bytes(bytes: &[u8]) -> Option<Self> {
        (!bytes.is_empty()).then(|| Self(Zeroizing::new(bytes.to_vec())))
    }

    /// The key as text, for an export the person asked for.
    pub fn reveal(&self) -> Zeroizing<String> {
        Zeroizing::new(BASE32_NOPAD.encode(&self.0))
    }
}

impl fmt::Debug for SetupKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SetupKey(hidden)")
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Algorithm {
    #[default]
    Sha1,
    Sha256,
    Sha512,
}

/// A code ready to use, and how long it lasts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Code {
    pub digits: String,
    pub seconds_left: u64,
}

/// Makes the code for a moment in time, in seconds since 1970 (RFC 6238).
pub(crate) fn make(key: &SetupKey, algorithm: Algorithm, digits: u32, period: u64, now: u64) -> Code {
    let counter = (now / period).to_be_bytes();
    let hash = match algorithm {
        Algorithm::Sha1 => mac::<Hmac<Sha1>>(&key.0, &counter),
        Algorithm::Sha256 => mac::<Hmac<Sha256>>(&key.0, &counter),
        Algorithm::Sha512 => mac::<Hmac<Sha512>>(&key.0, &counter),
    };
    // The last half byte says which four bytes to read. The top bit is dropped so the number is never negative.
    let start = usize::from(hash[hash.len() - 1] & 0x0f);
    let number = u32::from_be_bytes([hash[start] & 0x7f, hash[start + 1], hash[start + 2], hash[start + 3]]);
    let short = number % 10u32.pow(digits);
    Code { digits: format!("{short:0width$}", width = digits as usize), seconds_left: period - now % period }
}

fn mac<M: Mac + KeyInit>(key: &[u8], message: &[u8]) -> Vec<u8> {
    let mut mac = <M as KeyInit>::new_from_slice(key).expect("HMAC takes a key of any length");
    mac.update(message);
    mac.finalize().into_bytes().to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(ascii: &str) -> SetupKey {
        SetupKey(Zeroizing::new(ascii.as_bytes().to_vec()))
    }

    // The published examples from RFC 6238, appendix B.
    #[test]
    fn matches_the_standard() {
        let seed = "1234567890".repeat(7);
        let cases = [
            (59, "94287082", "46119246", "90693936"),
            (1111111109, "07081804", "68084774", "25091201"),
            (1111111111, "14050471", "67062674", "99943326"),
            (1234567890, "89005924", "91819424", "93441116"),
            (2000000000, "69279037", "90698825", "38618901"),
            (20000000000, "65353130", "77737706", "47863826"),
        ];
        for (now, sha1, sha256, sha512) in cases {
            assert_eq!(make(&key(&seed[..20]), Algorithm::Sha1, 8, 30, now).digits, sha1);
            assert_eq!(make(&key(&seed[..32]), Algorithm::Sha256, 8, 30, now).digits, sha256);
            assert_eq!(make(&key(&seed[..64]), Algorithm::Sha512, 8, 30, now).digits, sha512);
        }
    }

    #[test]
    fn counts_down_to_the_next_code() {
        let k = key("12345678901234567890");
        assert_eq!(make(&k, Algorithm::Sha1, 6, 30, 0).seconds_left, 30);
        assert_eq!(make(&k, Algorithm::Sha1, 6, 30, 29).seconds_left, 1);
        assert_eq!(make(&k, Algorithm::Sha1, 6, 30, 30).seconds_left, 30);
    }

    #[test]
    fn reads_keys_the_way_people_paste_them() {
        let plain = SetupKey::from_base32("JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(SetupKey::from_base32("jbsw y3dp-ehpk 3pxp\n").unwrap(), plain);
        assert_eq!(SetupKey::from_base32("JBSWY3DPEHPK3PXP====").unwrap(), plain);
        assert_eq!(plain.reveal().as_str(), "JBSWY3DPEHPK3PXP");
        for bad in ["", "   ", "====", "not a key!", "428913", "0189"] {
            assert!(SetupKey::from_base32(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn never_prints_a_key() {
        let k = SetupKey::from_base32("JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(format!("{k:?}"), "SetupKey(hidden)");
    }
}

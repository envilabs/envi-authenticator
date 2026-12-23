use std::fmt;

use url::Url;
use zeroize::Zeroizing;

use crate::code::{Algorithm, Code, SetupKey, make};
use crate::site::Site;

/// One entry in the list: who it is for, which sites it may fill, and how to make its codes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    pub issuer: String,
    pub name: String,
    pub sites: Vec<Site>,
    pub(crate) key: SetupKey,
    pub(crate) algorithm: Algorithm,
    pub(crate) digits: u32,
    pub(crate) period: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkError {
    NotASetupLink,
    CounterBased,
    BadKey,
    Unsupported,
}

impl fmt::Display for LinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotASetupLink => "This isn't a two-step setup code.",
            Self::CounterBased => "This site uses counter-based codes, which aren't supported yet.",
            Self::BadKey => "The setup key is missing or has letters that don't belong.",
            Self::Unsupported => "This site uses a code format that isn't supported.",
        })
    }
}

impl std::error::Error for LinkError {}

impl Account {
    /// An account typed in by hand, with the settings nearly every site uses.
    pub fn new(issuer: &str, name: &str, key: SetupKey) -> Self {
        Self {
            issuer: issuer.trim().into(),
            name: name.trim().into(),
            sites: vec![],
            key,
            algorithm: Algorithm::Sha1,
            digits: 6,
            period: 30,
        }
    }

    /// Reads the `otpauth://` link inside a setup QR code.
    pub fn from_link(link: &str) -> Result<Self, LinkError> {
        let url = Url::parse(link.trim()).map_err(|_| LinkError::NotASetupLink)?;
        if url.scheme() != "otpauth" {
            return Err(LinkError::NotASetupLink);
        }
        match url.host_str().map(str::to_ascii_lowercase).as_deref() {
            Some("totp") => {}
            Some("hotp") => return Err(LinkError::CounterBased),
            _ => return Err(LinkError::NotASetupLink),
        }
        let query =
            |name: &str| url.query_pairs().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.into_owned());

        let key = query("secret").as_deref().and_then(SetupKey::from_base32).ok_or(LinkError::BadKey)?;
        let algorithm = match query("algorithm").unwrap_or_default().to_ascii_uppercase().as_str() {
            "" | "SHA1" | "SHA-1" | "HMACSHA1" => Algorithm::Sha1,
            "SHA256" | "SHA-256" | "HMACSHA256" => Algorithm::Sha256,
            "SHA512" | "SHA-512" | "HMACSHA512" => Algorithm::Sha512,
            _ => return Err(LinkError::Unsupported),
        };
        let number = |name: &str, usual: u64| match query(name) {
            None => Ok(usual),
            Some(text) => text.parse::<u64>().map_err(|_| LinkError::Unsupported),
        };
        let digits = number("digits", 6)?;
        let period = number("period", 30)?;
        if !(6..=8).contains(&digits) || !(10..=300).contains(&period) {
            return Err(LinkError::Unsupported);
        }

        // The label is "Issuer:name" or just "name". The issuer setting wins when both are there.
        let label = decode(url.path().trim_start_matches('/'));
        let (before, name) = match label.split_once(':') {
            Some((issuer, name)) => (issuer.trim(), name.trim()),
            None => ("", label.trim()),
        };
        let issuer = query("issuer").filter(|i| !i.trim().is_empty()).unwrap_or_else(|| before.into());

        Ok(Self { algorithm, digits: digits as u32, period, ..Self::new(&issuer, name, key) })
    }

    /// The setup link for this account, which other apps can read. It holds the setup key.
    pub fn link(&self) -> Zeroizing<String> {
        let part =
            |text: &str| url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>().replace('+', "%20");
        let label = if self.issuer.is_empty() {
            part(&self.name)
        } else {
            format!("{}:{}", part(&self.issuer), part(&self.name))
        };
        let issuer = if self.issuer.is_empty() { String::new() } else { format!("&issuer={}", part(&self.issuer)) };
        let algorithm = match self.algorithm {
            Algorithm::Sha1 => "SHA1",
            Algorithm::Sha256 => "SHA256",
            Algorithm::Sha512 => "SHA512",
        };
        Zeroizing::new(format!(
            "otpauth://totp/{label}?secret={}{issuer}&algorithm={algorithm}&digits={}&period={}",
            self.key.reveal().as_str(),
            self.digits,
            self.period
        ))
    }

    pub fn code(&self, now: u64) -> Code {
        make(&self.key, self.algorithm, self.digits, self.period, now)
    }

    /// How many seconds each code lasts.
    pub fn period(&self) -> u64 {
        self.period
    }

    /// True when both make the same codes, whatever they are called.
    pub fn same_key(&self, other: &Self) -> bool {
        self.key == other.key
    }

    /// True when a page at this address may be given a code from this account.
    pub fn fits(&self, page: &Url) -> bool {
        self.sites.iter().any(|site| site.covers(page))
    }
}

fn decode(text: &str) -> String {
    // A made-up query string lets the url crate undo %20 and friends. A plus sign in a label is a real plus.
    let query = format!("v={}", text.replace('+', "%2B").replace('&', "%26").replace('#', "%23"));
    url::form_urlencoded::parse(query.as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_setup_link() {
        let a = Account::from_link("otpauth://totp/GitHub:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub")
            .unwrap();
        assert_eq!((a.issuer.as_str(), a.name.as_str()), ("GitHub", "ada@example.com"));
        assert_eq!((a.algorithm, a.digits, a.period), (Algorithm::Sha1, 6, 30));
    }

    #[test]
    fn reads_the_odd_ones() {
        let a = Account::from_link(
            " otpauth://TOTP/ada+work@example.com?Secret=jbswy3dpehpk3pxp&digits=8&period=60&algorithm=sha256 ",
        )
        .unwrap();
        assert_eq!((a.issuer.as_str(), a.name.as_str()), ("", "ada+work@example.com"));
        assert_eq!((a.algorithm, a.digits, a.period), (Algorithm::Sha256, 8, 60));

        let a =
            Account::from_link("otpauth://totp/Old%20Name:%20ada?secret=JBSWY3DPEHPK3PXP&issuer=New%20Name").unwrap();
        assert_eq!((a.issuer.as_str(), a.name.as_str()), ("New Name", "ada"));

        let a = Account::from_link("otpauth://totp/Caf%C3%A9:zo%C3%AB?secret=JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!((a.issuer.as_str(), a.name.as_str()), ("Café", "zoë"));
    }

    #[test]
    fn refuses_what_it_cannot_make_codes_for() {
        let cases = [
            ("https://example.com", LinkError::NotASetupLink),
            ("hello", LinkError::NotASetupLink),
            ("otpauth://hotp/a?secret=JBSWY3DPEHPK3PXP&counter=1", LinkError::CounterBased),
            ("otpauth://totp/a", LinkError::BadKey),
            ("otpauth://totp/a?secret=", LinkError::BadKey),
            ("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&digits=20", LinkError::Unsupported),
            ("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&digits=-6", LinkError::Unsupported),
            ("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&period=0", LinkError::Unsupported),
            ("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&algorithm=MD5", LinkError::Unsupported),
        ];
        for (link, error) in cases {
            assert_eq!(Account::from_link(link).unwrap_err(), error, "{link}");
        }
    }

    #[test]
    fn a_written_link_reads_back_the_same() {
        for link in [
            "otpauth://totp/GitHub:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub",
            "otpauth://totp/ada+work?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=SHA512",
            "otpauth://totp/Caf%C3%A9%20%26%20Co%3A%20%231:zo%C3%AB?secret=JBSWY3DPEHPK3PXP&issuer=Caf%C3%A9%20%26%20Co%3A%20%231",
        ] {
            let a = Account::from_link(link).unwrap();
            let again = Account::from_link(&a.link()).unwrap();
            assert_eq!((&again.issuer, again.key.clone(), again.algorithm), (&a.issuer, a.key.clone(), a.algorithm));
            assert_eq!((again.digits, again.period), (a.digits, a.period));
        }
        let plus = Account::from_link("otpauth://totp/ada+work?secret=JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(Account::from_link(&plus.link()).unwrap(), plus);
    }

    #[test]
    fn printing_an_account_hides_its_key() {
        let a = Account::from_link("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP").unwrap();
        let text = format!("{a:?}");
        assert!(text.contains("hidden") && !text.contains("JBSWY"), "{text}");
    }
}

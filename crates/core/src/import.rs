//! Reads codes that come from other apps: setup links, Google's transfer codes, and exported files.

use std::fmt;

use data_encoding::BASE64;
use serde_json::Value;
use url::Url;

use crate::account::{Account, LinkError};
use crate::code::{Algorithm, SetupKey};

/// What was read. Nothing is left out in silence: what couldn't be read is counted.
#[derive(Debug, Default)]
pub struct Import {
    pub accounts: Vec<Account>,
    pub skipped: usize,
    /// Codes that were in the other app's trash. Those stay behind.
    pub trashed: usize,
    /// Google splits a large transfer over several QR codes. This one is number `.0` of `.1`.
    pub part: Option<(u64, u64)>,
    problem: Option<LinkError>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImportError {
    Nothing,
    /// Another app's export that is locked with a password.
    Locked,
    Link(LinkError),
}

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Nothing => f.write_str("There are no codes in that file."),
            Self::Locked => {
                f.write_str("That export is locked. Export it again from the other app without a password.")
            }
            Self::Link(e) => e.fmt(f),
        }
    }
}

impl std::error::Error for ImportError {}

impl Import {
    fn add(&mut self, account: Result<Account, LinkError>) {
        match account {
            Ok(account) => self.accounts.push(account),
            Err(problem) => {
                self.skipped += 1;
                self.problem = Some(problem);
            }
        }
    }

    fn link(&mut self, link: &str) {
        if in_trash(link) {
            self.trashed += 1;
            return;
        }
        if !starts_with(link, "otpauth-migration://") {
            return self.add(Account::from_link(link));
        }
        match transfer(link) {
            Some(transfer) => {
                transfer.accounts.into_iter().for_each(|a| self.add(a));
                self.part = transfer.part;
            }
            None => self.add(Err(LinkError::NotASetupLink)),
        }
    }

    fn done(self) -> Result<Self, ImportError> {
        match self.problem {
            _ if !self.accounts.is_empty() => Ok(self),
            Some(problem) => Err(ImportError::Link(problem)),
            None => Err(ImportError::Nothing),
        }
    }
}

/// Reads anything a person might hand us: links, a text file full of them, or an export from 2FAS, Aegis, Proton,
/// Bitwarden or Ente.
pub fn import(text: &str) -> Result<Import, ImportError> {
    let mut found = Import::default();
    match serde_json::from_str::<Value>(text) {
        Ok(json) if json.is_object() || json.is_array() => {
            // Locked exports: 2FAS, then Aegis, then Bitwarden.
            let locked = json["servicesEncrypted"].as_str().is_some_and(|s| !s.is_empty())
                || (json["header"].is_object() && json["db"].is_string())
                || json["encrypted"] == Value::Bool(true);
            if locked {
                return Err(ImportError::Locked);
            }
            if let Some(services) = json["services"].as_array() {
                services.iter().for_each(|s| found.add(two_fas(s)));
            } else if let Some(entries) = json["db"]["entries"].as_array() {
                entries.iter().for_each(|e| found.add(aegis(e)));
            } else {
                strings(&json, &mut |s| {
                    if is_link(s) {
                        found.link(s);
                    } else if starts_with(s, "steam://") {
                        found.add(Err(LinkError::Unsupported));
                    }
                });
            }
        }
        _ => setup_links(text).into_iter().for_each(|link| found.link(link)),
    }
    found.done()
}

/// The setup links in some text, in order.
pub fn setup_links(text: &str) -> Vec<&str> {
    let mut links = vec![];
    for line in text.lines().map(str::trim) {
        // Some apps leave spaces in names, so a line that is one link is read whole.
        if is_link(line) && line.to_ascii_lowercase().matches("otpauth").count() == 1 && !line.contains('"') {
            links.push(line);
        } else {
            links.extend(line.split(|c: char| c.is_whitespace() || c == '"' || c == ',').filter(|word| is_link(word)));
        }
    }
    links
}

fn is_link(text: &str) -> bool {
    starts_with(text, "otpauth://") || starts_with(text, "otpauth-migration://")
}

/// Ente Auth exports what is in its trash too, and marks it in the link.
fn in_trash(link: &str) -> bool {
    let Ok(url) = Url::parse(link.trim()) else { return false };
    let shown = url.query_pairs().find(|(k, _)| k == "codeDisplay").map(|(_, v)| v.into_owned());
    shown.and_then(|v| serde_json::from_str::<Value>(&v).ok()).is_some_and(|v| v["trashed"] == Value::Bool(true))
}

fn starts_with(text: &str, start: &str) -> bool {
    text.trim_start().get(..start.len()).is_some_and(|s| s.eq_ignore_ascii_case(start))
}

fn strings(json: &Value, use_it: &mut impl FnMut(&str)) {
    match json {
        Value::String(text) => use_it(text),
        Value::Array(list) => list.iter().for_each(|v| strings(v, use_it)),
        Value::Object(map) => map.values().for_each(|v| strings(v, use_it)),
        _ => {}
    }
}

fn two_fas(service: &Value) -> Result<Account, LinkError> {
    let otp = &service["otp"];
    let word = |v: &Value| v.as_str().unwrap_or_default().trim().to_string();
    let issuer = [&service["name"], &otp["issuer"]].map(word).into_iter().find(|s| !s.is_empty()).unwrap_or_default();
    build(
        &otp["tokenType"],
        &issuer,
        &word(&otp["account"]),
        &service["secret"],
        [&otp["algorithm"], &otp["digits"], &otp["period"]],
    )
}

fn aegis(entry: &Value) -> Result<Account, LinkError> {
    let word = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let info = &entry["info"];
    build(
        &entry["type"],
        &word(&entry["issuer"]),
        &word(&entry["name"]),
        &info["secret"],
        [&info["algo"], &info["digits"], &info["period"]],
    )
}

/// Goes through a setup link, so every way in follows the same rules.
fn build(kind: &Value, issuer: &str, name: &str, secret: &Value, rest: [&Value; 3]) -> Result<Account, LinkError> {
    let kind = kind.as_str().unwrap_or("totp").to_ascii_lowercase();
    if kind != "totp" && kind != "hotp" {
        return Err(LinkError::Unsupported);
    }
    let mut link = Url::parse(&format!("otpauth://{kind}/x")).map_err(|_| LinkError::Unsupported)?;
    link.query_pairs_mut().append_pair("secret", secret.as_str().unwrap_or_default());
    for (name, value) in ["algorithm", "digits", "period"].into_iter().zip(rest) {
        match value {
            Value::Null => {}
            Value::String(text) => drop(link.query_pairs_mut().append_pair(name, text)),
            other => drop(link.query_pairs_mut().append_pair(name, &other.to_string())),
        }
    }
    let mut account = Account::from_link(link.as_str())?;
    account.issuer = issuer.trim().into();
    account.name = name.trim().into();
    Ok(account)
}

struct Transfer {
    accounts: Vec<Result<Account, LinkError>>,
    part: Option<(u64, u64)>,
}

/// Google Authenticator's "Transfer accounts" QR code: a small protobuf message inside a link.
fn transfer(link: &str) -> Option<Transfer> {
    let url = Url::parse(link.trim()).ok()?;
    // A plus sign that wasn't escaped arrives as a space.
    let data = url.query_pairs().find(|(k, _)| k == "data")?.1.replace(' ', "+");
    let message = BASE64.decode(data.as_bytes()).ok()?;
    let (mut accounts, mut size, mut index) = (vec![], 1, 0);
    for field in fields(&message)? {
        match field {
            (1, Part::Bytes(one)) => accounts.push(google_account(one)),
            (3, Part::Number(n)) => size = n,
            (4, Part::Number(n)) => index = n,
            _ => {}
        }
    }
    Some(Transfer { accounts, part: (size > 1 && index < size).then(|| (index + 1, size)) })
}

fn google_account(message: &[u8]) -> Result<Account, LinkError> {
    let (mut key, mut name, mut issuer) = (None, String::new(), String::new());
    let (mut algorithm, mut digits, mut kind) = (0, 0, 0);
    for field in fields(message).ok_or(LinkError::NotASetupLink)? {
        match field {
            (1, Part::Bytes(b)) => key = SetupKey::from_bytes(b),
            (2, Part::Bytes(b)) => name = String::from_utf8_lossy(b).into(),
            (3, Part::Bytes(b)) => issuer = String::from_utf8_lossy(b).into(),
            (4, Part::Number(n)) => algorithm = n,
            (5, Part::Number(n)) => digits = n,
            (6, Part::Number(n)) => kind = n,
            _ => {}
        }
    }
    if kind == 1 {
        return Err(LinkError::CounterBased);
    }
    // The name often repeats the service in front, as in "GitHub:ada".
    if let Some((before, after)) = name.split_once(':')
        && (issuer.is_empty() || issuer.eq_ignore_ascii_case(before.trim()))
    {
        (issuer, name) = (if issuer.is_empty() { before.into() } else { issuer }, after.into());
    }
    let mut account = Account::new(&issuer, &name, key.ok_or(LinkError::BadKey)?);
    account.algorithm = match algorithm {
        0 | 1 => Algorithm::Sha1,
        2 => Algorithm::Sha256,
        3 => Algorithm::Sha512,
        _ => return Err(LinkError::Unsupported),
    };
    account.digits = match digits {
        0 | 1 => 6,
        2 => 8,
        _ => return Err(LinkError::Unsupported),
    };
    Ok(account)
}

enum Part<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}

/// The numbered fields of a protobuf message. `None` if it is cut short or not one at all.
fn fields(mut message: &[u8]) -> Option<Vec<(u64, Part<'_>)>> {
    let mut found = vec![];
    while !message.is_empty() {
        let tag = number(&mut message)?;
        let part = match tag & 7 {
            0 => Part::Number(number(&mut message)?),
            2 => {
                let length = usize::try_from(number(&mut message)?).ok()?;
                let (bytes, rest) = message.split_at_checked(length)?;
                message = rest;
                Part::Bytes(bytes)
            }
            _ => return None,
        };
        found.push((tag >> 3, part));
    }
    Some(found)
}

fn number(message: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let (byte, rest) = message.split_first()?;
        *message = rest;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP&issuer=GitHub";

    fn names(found: &Import) -> Vec<(&str, &str)> {
        found.accounts.iter().map(|a| (a.issuer.as_str(), a.name.as_str())).collect()
    }

    #[test]
    fn reads_text_with_links_in_it() {
        let found = import(&format!("My codes\n{LINK}\n\n{LINK} {LINK}\nname,\"{LINK}\",x\n")).unwrap();
        assert_eq!(found.accounts.len(), 4);
        let found = import("otpauth://totp/City Bank:ada b?secret=JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(names(&found), [("City Bank", "ada b")]);
        assert_eq!(import("nothing here").unwrap_err(), ImportError::Nothing);
        assert_eq!(import("{}").unwrap_err(), ImportError::Nothing);
        assert_eq!(import("").unwrap_err(), ImportError::Nothing);
    }

    #[test]
    fn counts_what_it_could_not_read() {
        let hotp = "otpauth://hotp/a?secret=JBSWY3DPEHPK3PXP&counter=1";
        let found = import(&format!("{LINK}\n{hotp}")).unwrap();
        assert_eq!((found.accounts.len(), found.skipped), (1, 1));
        assert_eq!(import(hotp).unwrap_err(), ImportError::Link(LinkError::CounterBased));
    }

    // The widely shared example: one account, "Example:alice@google.com", key "Hello!" followed by DE AD BE EF.
    #[test]
    fn reads_googles_transfer_code() {
        let link =
            "otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8SGEV4YW1wbGU6YWxpY2VAZ29vZ2xlLmNvbRoHRXhhbXBsZTAC";
        let found = import(link).unwrap();
        assert_eq!(names(&found), [("Example", "alice@google.com")]);
        assert!(found.part.is_none());
        let same = Account::from_link("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP").unwrap();
        assert!(found.accounts[0].same_key(&same));
        assert_eq!((found.accounts[0].digits, found.accounts[0].algorithm), (6, Algorithm::Sha1));
    }

    fn google(accounts: &[&[u8]], rest: &[u8]) -> String {
        let mut message = vec![];
        for a in accounts {
            message.extend([10, a.len() as u8]);
            message.extend(*a);
        }
        message.extend(rest);
        let data: String = url::form_urlencoded::byte_serialize(BASE64.encode(&message).as_bytes()).collect();
        format!("otpauth-migration://offline?data={data}")
    }

    #[test]
    fn reads_the_harder_google_codes() {
        // SHA-256, eight digits, no issuer; then a counter-based one; as part 2 of 3.
        let link = google(
            &[b"\x0a\x02hi\x12\x03ada\x20\x02\x28\x02\x30\x02", b"\x0a\x02hi\x12\x01b\x30\x01"],
            b"\x10\x01\x18\x03\x20\x01\x28\x05",
        );
        let found = import(&link).unwrap();
        assert_eq!((names(&found), found.skipped, found.part), (vec![("", "ada")], 1, Some((2, 3))));
        assert_eq!((found.accounts[0].digits, found.accounts[0].algorithm), (8, Algorithm::Sha256));
        // An MD5 code can't be made, and a broken message is refused rather than half read.
        assert!(import(&google(&[b"\x0a\x02hi\x20\x04"], b"")).is_err());
        for broken in [&b"\x0a\x7fhi"[..], b"\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff", b"\x0d\x01"] {
            assert!(import(&google(&[], broken)).is_err());
        }
        assert!(import("otpauth-migration://offline?data=!!!").is_err());
    }

    #[test]
    fn reads_other_apps_files() {
        let two_fas = r#"{"schemaVersion":4,"services":[
            {"name":"GitHub","secret":"JBSWY3DPEHPK3PXP","otp":{"account":"ada","digits":8,"period":60,"algorithm":"SHA256","tokenType":"TOTP"}},
            {"name":"","secret":"jbsw y3dp","otp":{"issuer":"Bank","tokenType":"TOTP"}},
            {"name":"Steam","secret":"JBSWY3DP","otp":{"tokenType":"STEAM"}}]}"#;
        let found = import(two_fas).unwrap();
        assert_eq!((names(&found), found.skipped), (vec![("GitHub", "ada"), ("Bank", "")], 1));
        let a = &found.accounts[0];
        assert_eq!((a.digits, a.period, a.algorithm), (8, 60, Algorithm::Sha256));

        let aegis = r#"{"version":1,"header":{"slots":null,"params":null},"db":{"version":3,"entries":[
            {"type":"totp","name":"ada & co","issuer":"GitHub","info":{"secret":"JBSWY3DPEHPK3PXP","algo":"SHA512","digits":6,"period":30}},
            {"type":"steam","name":"x","issuer":"Steam","info":{"secret":"JBSWY3DP","algo":"SHA1","digits":5,"period":30}}]}}"#;
        let found = import(aegis).unwrap();
        assert_eq!((names(&found), found.skipped), (vec![("GitHub", "ada & co")], 1));

        // Proton and Bitwarden keep setup links inside their JSON, with escaped slashes in some versions.
        let links = r#"{"version":1,"entries":[{"content":{"uri":"otpauth:\/\/totp\/a?secret=JBSWY3DPEHPK3PXP\u0026issuer=Proton","name":"a"}}],
            "items":[{"login":{"totp":"otpauth://totp/b?secret=JBSWY3DPEHPK3PXP"}}]}"#;
        assert_eq!(names(&import(links).unwrap()), [("Proton", "a"), ("", "b")]);
    }

    #[test]
    fn leaves_entes_trash_and_steam_behind() {
        let ente = format!(
            "{LINK}&codeDisplay=%7B%22trashed%22%3Afalse%7D\n{LINK}&codeDisplay=%7B%22trashed%22%3Atrue%2C%22note%22%3A%22%22%7D\n"
        );
        let found = import(&ente).unwrap();
        assert_eq!((found.accounts.len(), found.trashed, found.skipped), (1, 1, 0));
        let proton = format!(
            r#"{{"version":1,"entries":[{{"content":{{"uri":"{LINK}"}}}},{{"content":{{"uri":"steam://JBSW"}}}}]}}"#
        );
        let found = import(&proton).unwrap();
        assert_eq!((found.accounts.len(), found.skipped), (1, 1));
    }

    #[test]
    fn says_when_an_export_is_locked() {
        for file in [
            r#"{"services":[],"servicesEncrypted":"abc:def:ghi"}"#,
            r#"{"version":1,"header":{"slots":[]},"db":"AAAA"}"#,
            r#"{"encrypted":true,"data":"2.abc"}"#,
        ] {
            assert_eq!(import(file).unwrap_err(), ImportError::Locked, "{file}");
        }
    }
}

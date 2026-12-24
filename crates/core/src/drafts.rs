//! Codes that were read but not saved yet, and what a window may see of a code. Setup keys stay on this side: a
//! window gets names and codes, and hands back names.

use serde::{Deserialize, Serialize};

use crate::account::Account;
use crate::backup::{BackupKey, is_backup};
use crate::code::SetupKey;
use crate::foreign::ForeignExport;
use crate::import::{import, setup_links};
use crate::known::usual_site;
use crate::site::Site;

/// One account as a window shows it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub id: String,
    pub issuer: String,
    pub name: String,
    pub sites: Vec<String>,
    pub code: String,
    pub next: String,
    pub seconds_left: u64,
    pub period: u64,
}

impl Shown {
    pub fn new(id: String, account: &Account, now: u64) -> Self {
        let code = account.code(now);
        Self {
            id,
            issuer: account.issuer.clone(),
            name: account.name.clone(),
            sites: account.sites.iter().map(|s| s.as_str().into()).collect(),
            next: account.code(now + account.period()).digits,
            code: code.digits,
            seconds_left: code.seconds_left,
            period: account.period(),
        }
    }
}

/// What was read, and anything the person should know about it.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    pub accounts: Vec<Shown>,
    pub notes: Vec<String>,
    /// The file needs its password first. This is the app that made it.
    pub locked: Option<&'static str>,
}

/// The parts of an account a person can change.
#[derive(Deserialize)]
pub struct Details {
    issuer: String,
    name: String,
    site: String,
}

impl Details {
    pub fn apply(&self, account: &mut Account) -> Result<(), String> {
        let (issuer, name) = (self.issuer.trim(), self.name.trim());
        if issuer.is_empty() && name.is_empty() {
            return Err("Give it a name, so you can find it.".into());
        }
        let sites: Option<Vec<Site>> =
            self.site.split([',', ' ']).filter(|s| !s.trim().is_empty()).map(Site::new).collect();
        account.sites = sites.ok_or("That isn't a website we can use. Try something like github.com.")?;
        account.issuer = issuer.into();
        account.name = name.into();
        Ok(())
    }
}

/// `saved` is always the accounts the person already has, so nothing is added twice.
#[derive(Default)]
pub struct Drafts {
    accounts: Vec<Account>,
    /// A file waiting for its password.
    locked_file: Option<LockedFile>,
}

enum LockedFile {
    Ours(Vec<u8>),
    Foreign(ForeignExport),
}

impl Drafts {
    /// Reads setup links or a bare setup key that someone pasted or typed.
    pub fn read_text(&mut self, text: &str, saved: &[Account], now: u64) -> Result<Read, String> {
        if !setup_links(text).is_empty() {
            return self.read_links(text, saved, now);
        }
        // The easiest mistake to make: the code from another app instead of the key that makes codes.
        if !text.trim().is_empty() && text.chars().all(|c| c.is_ascii_digit() || c.is_whitespace()) {
            return Err(
                "That's a sign-in code, not the setup key. Sites show the longer key beside the QR code.".into()
            );
        }
        let key =
            SetupKey::from_base32(text).ok_or("That isn't a setup key. It has only letters and the digits 2 to 7.")?;
        self.hold(vec![Account::new("", "", key)], vec![], saved, now)
    }

    /// Reads our own backup, or what another app exported.
    pub fn read_file(&mut self, bytes: &[u8], saved: &[Account], now: u64) -> Result<Read, String> {
        if is_backup(bytes) {
            self.locked_file = Some(LockedFile::Ours(bytes.to_vec()));
            return Ok(Read { locked: Some("Envi Authenticator"), ..Read::default() });
        }
        // Some Windows apps put a mark at the start of text files.
        let text = std::str::from_utf8(bytes).map_err(|_| "There are no codes in that file.")?;
        let text = text.trim_start_matches('\u{feff}');
        if let Some(export) = ForeignExport::read(text) {
            let locked = Some(export.app());
            self.locked_file = Some(LockedFile::Foreign(export));
            return Ok(Read { locked, ..Read::default() });
        }
        self.read_links(text, saved, now)
    }

    pub fn open_backup(&mut self, password: &str, saved: &[Account], now: u64) -> Result<Read, String> {
        let read = match self.locked_file.as_ref().ok_or("This took too long. Choose the file again.")? {
            LockedFile::Ours(file) => {
                let accounts = BackupKey::open(file, password).map_err(|e| e.to_string())?;
                self.hold(accounts, vec![], saved, now)?
            }
            LockedFile::Foreign(export) => {
                let text = export.open(password).map_err(|e| e.to_string())?;
                self.read_links(&text, saved, now)?
            }
        };
        self.locked_file = None;
        Ok(read)
    }

    pub fn read_links(&mut self, text: &str, saved: &[Account], now: u64) -> Result<Read, String> {
        let mut found = import(text).map_err(|e| e.to_string())?;
        let several = found.accounts.len() > 1;
        for account in &mut found.accounts {
            account.sites = usual_site(&account.issuer).into_iter().collect();
            // Someone adding one code is asked for a name. Nobody is asked forty times.
            if several && account.issuer.is_empty() && account.name.is_empty() {
                account.name = "Unnamed".into();
            }
        }
        let mut notes = vec![];
        if let Some((part, of)) = found.part {
            notes.push(format!("This is QR code {part} of {of}. Save these, then scan the next one."));
        }
        if found.skipped > 0 {
            notes.push(match found.skipped {
                1 => "1 code uses a kind we can't make yet, so it was left out. Keep it in the other app.".into(),
                n => {
                    format!(
                        "{n} codes use a kind we can't make yet, so they were left out. Keep them in the other app."
                    )
                }
            });
        }
        if found.trashed > 0 {
            notes.push(format!("{} in the other app's trash, left out.", found.trashed));
        }
        self.hold(found.accounts, notes, saved, now)
    }

    fn hold(
        &mut self,
        accounts: Vec<Account>,
        mut notes: Vec<String>,
        saved: &[Account],
        now: u64,
    ) -> Result<Read, String> {
        let read = accounts.len();
        let mut new: Vec<Account> = vec![];
        for account in accounts {
            if !saved.iter().chain(&new).any(|a| a.same_key(&account)) {
                new.push(account);
            }
        }
        if new.is_empty() {
            return Err(if read == 1 { "You already have this one." } else { "You already have all of these." }.into());
        }
        if read > new.len() {
            notes.push(format!("{} you already have.", read - new.len()));
        }
        self.accounts = new;
        Ok(Read { accounts: self.shown(now), notes, locked: None })
    }

    pub fn shown(&self, now: u64) -> Vec<Shown> {
        self.accounts.iter().enumerate().map(|(i, a)| Shown::new(i.to_string(), a, now)).collect()
    }

    /// The accounts with their final names, in the same order. They stay here until `clear`, in case saving fails.
    pub fn named(&self, details: &[Details]) -> Result<Vec<Account>, String> {
        if self.accounts.is_empty() || self.accounts.len() != details.len() {
            return Err("This took too long. Add the code again.".into());
        }
        let mut accounts = self.accounts.clone();
        for (account, details) in accounts.iter_mut().zip(details) {
            details.apply(account)?;
        }
        Ok(accounts)
    }

    pub fn accounts(&self) -> &[Account] {
        &self.accounts
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_locked_export_from_another_app() {
        for (file, app, notes) in [
            (include_bytes!("../test/ente.json").as_slice(), "Ente Auth", 2),
            (include_bytes!("../test/proton.json").as_slice(), "Proton Authenticator", 1),
        ] {
            let mut drafts = Drafts::default();
            let read = drafts.read_file(file, &[], 0).unwrap();
            assert_eq!((read.locked, read.accounts.len()), (Some(app), 0));
            assert!(drafts.open_backup("wrong", &[], 0).is_err());
            // A wrong password can be tried again.
            let read = drafts.open_backup("a password", &[], 0).unwrap();
            assert_eq!((read.locked, read.notes.len()), (None, notes));
            assert_eq!((read.accounts.len(), read.accounts[0].issuer.as_str()), (1, "GitHub"));
            assert!(drafts.open_backup("a password", &[], 0).is_err(), "the file is let go once it is open");
        }
    }
}

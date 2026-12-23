//! Keeps the backup file up to date, and writes the file for moving to another app.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use authenticator_core::{Account, BackupKey, same_backup};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::keys::KeyStore;

const KEY: &str = "backup key";

/// Where the backup is, as kept in the settings file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub file: PathBuf,
    pub saved_at: u64,
}

pub struct Backup {
    keys: Arc<KeyStore>,
    /// Held while writing, so two changes in a row can't land in the wrong order.
    turn: Mutex<()>,
    /// Why the last try failed, until one works.
    problem: Mutex<Option<String>>,
}

impl Backup {
    pub fn new(keys: Arc<KeyStore>) -> Self {
        Self { keys, turn: Mutex::default(), problem: Mutex::default() }
    }

    pub fn problem(&self) -> Option<String> {
        self.problem.lock().expect("problem").clone()
    }

    /// Writes the first backup. The key is only kept once the file is safely there.
    pub fn start(&self, file: &Path, key: &BackupKey, accounts: &[Account]) -> Result<(), String> {
        let _turn = self.turn.lock().expect("turn");
        write_private(file, &key.seal(accounts.iter())).map_err(|e| cannot_save(&e))?;
        self.keys.write(KEY, &key.bytes())?;
        *self.problem.lock().expect("problem") = None;
        Ok(())
    }

    /// Writes the backup again. `accounts` is asked for only when it is our turn, so the newest list always wins.
    /// False means there was nothing to do.
    pub fn update(
        &self,
        file: &Path,
        accounts: impl FnOnce() -> Result<Option<Vec<Account>>, String>,
    ) -> Result<bool, String> {
        let _turn = self.turn.lock().expect("turn");
        let done = self.write_again(file, accounts);
        *self.problem.lock().expect("problem") = done.as_ref().err().cloned();
        done
    }

    fn write_again(
        &self,
        file: &Path,
        accounts: impl FnOnce() -> Result<Option<Vec<Account>>, String>,
    ) -> Result<bool, String> {
        let Some(accounts) = accounts()? else { return Ok(false) };
        // An empty list never replaces a backup that has codes in it.
        if accounts.is_empty() {
            return Ok(false);
        }
        let key = self.keys.read(KEY)?.map(Zeroizing::new);
        let key = key.and_then(|k| BackupKey::from_bytes(&k)).ok_or("Set up the backup again. Its key is missing.")?;
        match fs::read(file) {
            Ok(there) if !same_backup(&there, &key) => {
                return Err(
                    "Another backup is in this place now. Set up the backup again to choose a new place.".into()
                );
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(cannot_save(&e)),
            _ => {}
        }
        write_private(file, &key.seal(accounts.iter())).map_err(|e| cannot_save(&e))?;
        Ok(true)
    }

    /// Stops updating. The file stays where it is.
    pub fn stop(&self) -> Result<(), String> {
        let _turn = self.turn.lock().expect("turn");
        *self.problem.lock().expect("problem") = None;
        self.keys.delete(KEY)
    }
}

fn cannot_save(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => "The backup's folder isn't there. Is a disk missing?".into(),
        _ => format!("The file couldn't be saved: {e}"),
    }
}

/// Replaces a file in one step, so a crash or a full disk never leaves half of one. Only this user can read it.
pub fn write_private(file: &Path, text: &[u8]) -> std::io::Result<()> {
    let mut beside = file.as_os_str().to_owned();
    beside.push(".new");
    let beside = PathBuf::from(beside);
    let write = || {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut new: File = options.open(&beside)?;
        new.write_all(text)?;
        new.sync_all()?;
        fs::rename(&beside, file)
    };
    write().inspect_err(|_| drop(fs::remove_file(&beside)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PASSWORD: &str = "correct horse battery";

    fn account(name: &str) -> Account {
        Account::from_link(&format!("otpauth://totp/{name}?secret=JBSWY3DPEHPK3PXP")).unwrap()
    }

    fn names(file: &Path) -> Vec<String> {
        BackupKey::open(&fs::read(file).unwrap(), PASSWORD).unwrap().into_iter().map(|a| a.name).collect()
    }

    #[test]
    fn keeps_the_file_fresh_and_never_empties_it() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("codes.envibackup");
        let backup = Backup::new(Arc::new(KeyStore::Folder(dir.path().into())));
        backup.start(&file, &BackupKey::new(PASSWORD).unwrap(), &[account("a")]).unwrap();
        assert_eq!(names(&file), ["a"]);

        assert_eq!(backup.update(&file, || Ok(Some(vec![account("a"), account("b")]))), Ok(true));
        assert_eq!(names(&file), ["a", "b"]);
        assert_eq!(backup.update(&file, || Ok(Some(vec![]))), Ok(false));
        assert_eq!(backup.update(&file, || Ok(None)), Ok(false));
        assert_eq!(names(&file), ["a", "b"]);

        // Someone deleted it: it comes back.
        fs::remove_file(&file).unwrap();
        assert_eq!(backup.update(&file, || Ok(Some(vec![account("a")]))), Ok(true));
        assert_eq!(names(&file), ["a"]);
        assert!(!dir.path().join("codes.envibackup.new").exists());

        backup.stop().unwrap();
        assert!(backup.update(&file, || Ok(Some(vec![account("c")]))).is_err());
        assert_eq!(names(&file), ["a"]);
    }

    #[test]
    fn leaves_other_files_alone_and_says_what_is_wrong() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("codes.envibackup");
        let backup = Backup::new(Arc::new(KeyStore::Folder(dir.path().into())));
        backup.start(&file, &BackupKey::new(PASSWORD).unwrap(), &[account("a")]).unwrap();

        // Another computer took over this file.
        let theirs = BackupKey::new(PASSWORD).unwrap().seal([account("theirs")].iter());
        fs::write(&file, &theirs).unwrap();
        assert!(backup.update(&file, || Ok(Some(vec![account("b")]))).unwrap_err().contains("Another backup"));
        assert_eq!(fs::read(&file).unwrap(), theirs);
        assert!(backup.problem().is_some());

        let gone = dir.path().join("no such folder/codes.envibackup");
        assert!(backup.update(&gone, || Ok(Some(vec![account("b")]))).unwrap_err().contains("folder isn't there"));

        fs::remove_file(&file).unwrap();
        backup.update(&file, || Ok(Some(vec![account("b")]))).unwrap();
        assert_eq!(backup.problem(), None);
    }

    #[cfg(unix)]
    #[test]
    fn only_this_user_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("codes.txt");
        fs::write(&file, "old").unwrap();
        write_private(&file, b"new").unwrap();
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::read(&file).unwrap(), b"new");
    }
}

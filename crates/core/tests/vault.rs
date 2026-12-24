#![allow(clippy::unwrap_used)] // A test should stop at the first surprise.

use std::path::PathBuf;

use authenticator_core::{Account, Site, Vault, VaultError, VaultKey};
use rusqlite::Connection;
use tempfile::TempDir;

const KEY: &str = "JBSWY3DPEHPK3PXP";

fn account(issuer: &str) -> Account {
    let mut a = Account::from_link(&format!("otpauth://totp/ada?secret={KEY}&issuer={issuer}")).unwrap();
    a.sites = vec![Site::new("github.com").unwrap()];
    a
}

fn new() -> (TempDir, PathBuf, VaultKey) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("vault.db");
    (dir, path, VaultKey::random())
}

#[test]
fn accounts_survive_closing_the_app() {
    let (_dir, path, key) = new();
    let vault = Vault::open(&path, &key).unwrap();
    vault.add(&account("zulu")).unwrap();
    vault.add(&account("Alpha")).unwrap();
    let before = account("Alpha").code(59);
    drop(vault);

    let items = Vault::open(&path, &key).unwrap().list().unwrap();
    assert_eq!(items.iter().map(|i| i.account.issuer.as_str()).collect::<Vec<_>>(), ["Alpha", "zulu"]);
    assert_eq!(items[0].account, account("Alpha"));
    assert_eq!(items[0].account.code(59), before);
}

#[test]
fn the_file_gives_nothing_away() {
    let (_dir, path, key) = new();
    Vault::open(&path, &key).unwrap().add(&account("Github")).unwrap();
    let file = std::fs::read(&path).unwrap();
    for word in ["Github", "github.com", "ada", KEY] {
        assert!(!file.windows(word.len()).any(|w| w == word.as_bytes()), "{word} is readable in the file");
    }
}

#[test]
fn another_key_does_not_open_it() {
    let (_dir, path, key) = new();
    Vault::open(&path, &key).unwrap().add(&account("a")).unwrap();
    assert!(matches!(Vault::open(&path, &VaultKey::random()), Err(VaultError::WrongKey)));
    assert_eq!(Vault::open(&path, &key).unwrap().list().unwrap().len(), 1);
}

#[test]
fn notices_items_changed_outside_the_app() {
    let edits = [
        "UPDATE items SET sealed = (SELECT sealed FROM items o WHERE o.id != items.id)", // swapped
        "UPDATE items SET version = version + 1",                                        // old copy, new number
        "UPDATE items SET sealed = CAST(substr(sealed, 1, length(sealed) - 1) || x'00' AS BLOB)", // one byte changed
        "UPDATE items SET sealed = x''",
    ];
    for edit in edits {
        let (_dir, path, key) = new();
        let vault = Vault::open(&path, &key).unwrap();
        vault.add(&account("one")).unwrap();
        vault.add(&account("two")).unwrap();
        Connection::open(&path).unwrap().execute(edit, []).unwrap();
        assert!(matches!(vault.list(), Err(VaultError::Damaged(_))), "{edit}");
    }
}

#[test]
fn an_old_copy_cannot_replace_a_new_one() {
    let (_dir, path, key) = new();
    let mut vault = Vault::open(&path, &key).unwrap();
    let id = vault.add(&account("old")).unwrap();
    let raw = Connection::open(&path).unwrap();
    let old: Vec<u8> = raw.query_row("SELECT sealed FROM items", [], |r| r.get(0)).unwrap();
    vault.change(&id, &account("new")).unwrap();
    assert_eq!(vault.list().unwrap()[0].account.issuer, "new");

    raw.execute("UPDATE items SET sealed = ?1", [old]).unwrap();
    assert!(matches!(vault.list(), Err(VaultError::Damaged(_))));
}

#[test]
fn removed_accounts_wait_thirty_days() {
    const DAY: u64 = 24 * 60 * 60;
    let (_dir, path, key) = new();
    let mut vault = Vault::open(&path, &key).unwrap();
    let id = vault.add(&account("a")).unwrap();

    vault.remove(&id, 100 * DAY).unwrap();
    assert!(vault.list().unwrap().is_empty());
    assert!(matches!(vault.remove(&id, 101 * DAY), Err(VaultError::NotFound)));
    assert!(matches!(vault.change(&id, &account("b")), Err(VaultError::NotFound)));

    vault.restore(&id).unwrap();
    assert_eq!(vault.list().unwrap().len(), 1);
    assert_eq!(vault.empty_old_trash(500 * DAY).unwrap(), 0);

    vault.remove(&id, 100 * DAY).unwrap();
    assert_eq!(vault.empty_old_trash(130 * DAY).unwrap(), 0);
    assert_eq!(vault.trash().unwrap().len(), 1);
    assert_eq!(vault.empty_old_trash(130 * DAY + 1).unwrap(), 1);
}

#[test]
fn a_newer_file_is_left_alone() {
    let (_dir, path, key) = new();
    drop(Vault::open(&path, &key).unwrap());
    Connection::open(&path).unwrap().pragma_update(None, "user_version", 99).unwrap();
    assert!(matches!(Vault::open(&path, &key), Err(VaultError::TooNew)));
}

#[test]
fn a_vault_without_a_file_comes_back_from_its_copy() {
    let key = VaultKey::random();
    let account = Account::from_link("otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP&issuer=GitHub").unwrap();
    let mut vault = Vault::open_copy(None, &key).unwrap();
    vault.add(&account).unwrap();
    let copy = vault.copy().unwrap();
    assert!(!copy.windows(6).any(|w| w == b"GitHub"), "names are locked too");

    let again = Vault::open_copy(Some(&copy), &key).unwrap();
    assert_eq!(again.list().unwrap()[0].account, account);
    again.add(&account).unwrap();
    assert!(matches!(Vault::open_copy(Some(&copy), &VaultKey::random()), Err(VaultError::WrongKey)));
    assert!(Vault::open_copy(Some(b"not a vault"), &key).is_err());
}

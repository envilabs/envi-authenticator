#![allow(clippy::unwrap_used)] // A test should stop at the first surprise.

//! Several computers and a small stand-in for the server.

use std::collections::BTreeMap;

use authenticator_core::{Account, Change, Incoming, SyncKey, Vault, VaultKey};
use rusqlite::Connection;
use tempfile::TempDir;

fn account(name: &str) -> Account {
    // A key of its own for every name.
    let key: String = name.bytes().map(|b| char::from(b'A' + b % 26)).cycle().take(16).collect();
    Account::from_link(&format!("otpauth://totp/{name}?secret={key}")).unwrap()
}

/// Follows the same rules as api/src/worker.ts.
#[derive(Default)]
struct Server {
    place: i64,
    items: BTreeMap<String, (i64, String, i64)>,
}

impl Server {
    fn take(&mut self, change: &Change) -> bool {
        let there = self.items.get(&change.id).map_or(0, |i| i.0);
        if there != change.base || change.version <= change.base {
            return false;
        }
        self.place += 1;
        self.items.insert(change.id.clone(), (change.version, change.sealed.clone(), self.place));
        true
    }

    fn since(&self, place: i64) -> Vec<Incoming> {
        let newer = self.items.iter().filter(|(_, i)| i.2 > place);
        newer.map(|(id, i)| Incoming { id: id.clone(), version: i.0, sealed: i.1.clone() }).collect()
    }
}

struct Computer {
    vault: Vault,
    folder: TempDir,
}

impl Computer {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        Self { vault: Vault::open(&folder.path().join("vault.db"), &VaultKey::random()).unwrap(), folder }
    }

    fn with(names: &[&str]) -> Self {
        let new = Self::new();
        names.iter().for_each(|n| drop(new.vault.add(&account(n)).unwrap()));
        new
    }

    fn pull(&mut self, server: &Server, key: &SyncKey) -> usize {
        let place = self.vault.sync_place(&key.name()).unwrap();
        self.vault.receive(key, &server.since(place), server.place).unwrap().unreadable
    }

    fn sync(&mut self, server: &mut Server, key: &SyncKey) {
        for _ in 0..3 {
            self.pull(server, key);
            let changes = self.vault.changes(key).unwrap();
            let refused = changes.iter().filter(|c| {
                let taken = server.take(c);
                if taken {
                    self.vault.sent(c).unwrap();
                }
                !taken
            });
            if refused.count() == 0 {
                return;
            }
        }
        panic!("never settled");
    }

    fn names(&self) -> Vec<String> {
        self.vault.list().unwrap().into_iter().map(|i| i.account.name).collect()
    }

    fn rename(&mut self, from: &str, to: &str) {
        let mut item = self.vault.list().unwrap().into_iter().find(|i| i.account.name == from).unwrap();
        item.account.name = to.into();
        self.vault.change(&item.id, &item.account).unwrap();
    }

    fn remove(&self, name: &str, now: u64) {
        let item = self.vault.list().unwrap().into_iter().find(|i| i.account.name == name).unwrap();
        self.vault.remove(&item.id, now).unwrap();
    }

    fn sql(&self, sql: &str) {
        Connection::open(self.folder.path().join("vault.db")).unwrap().execute_batch(sql).unwrap();
    }
}

#[test]
fn two_computers_end_up_the_same() {
    let (mut server, key) = (Server::default(), SyncKey::random());
    // Both already have "shared", added on each before they knew of the other.
    let (mut one, mut two) = (Computer::with(&["a", "shared"]), Computer::with(&["b", "shared"]));
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    one.sync(&mut server, &key);
    assert_eq!(one.names(), ["a", "b", "shared"]);
    assert_eq!(two.names(), one.names());

    one.rename("a", "renamed");
    two.remove("b", 100);
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    one.sync(&mut server, &key);
    assert_eq!(one.names(), ["renamed", "shared"]);
    assert_eq!(two.names(), one.names());
    // Removed on one computer, brought back on the other.
    let b = one.vault.trash().unwrap().remove(0);
    one.vault.restore(&b.id).unwrap();
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    assert_eq!(two.names(), ["b", "renamed", "shared"]);

    // With nothing new, nothing is sent.
    assert!(one.vault.changes(&key).unwrap().is_empty());
    assert_eq!(server.items.len(), 3);
}

#[test]
fn the_later_change_wins() {
    let (mut server, key) = (Server::default(), SyncKey::random());
    let (mut one, mut two) = (Computer::with(&["a"]), Computer::new());
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    // Both change it while apart. Two did so later, but one reaches the server first.
    one.rename("a", "early");
    two.rename("a", "late");
    two.sql("UPDATE items SET changed_at = changed_at + 60");
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    one.sync(&mut server, &key);
    assert_eq!((one.names(), two.names()), (vec!["late".into()], vec!["late".into()]));

    // The other way round: the older change arrives last and is dropped.
    one.rename("late", "older");
    two.rename("late", "newest");
    two.sql("UPDATE items SET changed_at = changed_at + 60");
    two.sync(&mut server, &key);
    one.sync(&mut server, &key);
    assert_eq!(one.names(), ["newest"]);
}

#[test]
fn a_change_made_while_sending_is_sent_next_time() {
    let (mut server, key) = (Server::default(), SyncKey::random());
    let mut one = Computer::with(&["a"]);
    one.pull(&server, &key);
    let changes = one.vault.changes(&key).unwrap();
    one.rename("a", "b");
    assert!(server.take(&changes[0]));
    one.vault.sent(&changes[0]).unwrap();
    one.sync(&mut server, &key);
    let mut two = Computer::new();
    two.sync(&mut server, &key);
    assert_eq!(two.names(), ["b"]);
}

#[test]
fn deleted_for_good_leaves_no_setup_key_on_the_server() {
    const DAY: u64 = 24 * 60 * 60;
    let (mut server, key) = (Server::default(), SyncKey::random());
    let (mut one, mut two) = (Computer::with(&["a"]), Computer::new());
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    one.remove("a", 100 * DAY);
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    assert_eq!(two.vault.trash().unwrap().len(), 1);

    assert_eq!(one.vault.empty_old_trash(131 * DAY).unwrap(), 1);
    assert!(one.vault.trash().unwrap().is_empty());
    let before = server.items.values().next().unwrap().1.clone();
    one.sync(&mut server, &key);
    two.sync(&mut server, &key);
    assert!(two.vault.trash().unwrap().is_empty() && two.names().is_empty());
    assert!(two.vault.changes(&key).unwrap().is_empty());
    // Only the news that it is gone is left there, and a computer that joins later isn't troubled by it.
    assert_ne!(server.items.values().next().unwrap().1, before);
    let mut three = Computer::new();
    three.sync(&mut server, &key);
    assert!(three.names().is_empty() && three.vault.trash().unwrap().is_empty());
}

#[test]
fn the_server_sees_nothing_and_cannot_cheat() {
    let (mut server, key) = (Server::default(), SyncKey::random());
    let mut one = Computer::with(&["ada", "a-much-longer-name-than-the-other-one@example.com"]);
    one.sync(&mut server, &key);
    let sizes: Vec<_> = server.items.values().map(|i| i.1.len()).collect();
    assert_eq!(sizes[0], sizes[1], "size gives the name away");

    // Swapped items, an old item with a new number, and a changed one are all left out.
    let mut two = Computer::new();
    two.sync(&mut server, &key);
    let ids: Vec<_> = server.items.keys().cloned().collect();
    let first = server.items[&ids[0]].1.clone();
    server.place += 1;
    server.items.insert(ids[1].clone(), (2, first.clone(), server.place));
    assert_eq!(two.pull(&server, &key), 1);
    server.place += 1;
    server.items.insert(ids[0].clone(), (9, first, server.place));
    assert_eq!(two.pull(&server, &key), 1);
    assert_eq!(two.names().len(), 2);
    assert_eq!(Computer::new().pull(&server, &SyncKey::random()), 2, "another key opens nothing");
}

#[test]
fn heals_when_the_server_goes_back_in_time() {
    let (mut server, key) = (Server::default(), SyncKey::random());
    let mut one = Computer::with(&["a"]);
    one.sync(&mut server, &key);
    let id = server.items.keys().next().unwrap().clone();
    let old = server.items[&id].clone();
    one.rename("a", "b");
    one.sync(&mut server, &key);
    server.place += 1;
    server.items.insert(id, (old.0, old.1, server.place));
    one.sync(&mut server, &key);
    assert_eq!(one.names(), ["b"]);
    let mut two = Computer::new();
    two.sync(&mut server, &key);
    assert_eq!(two.names(), ["b"]);
}

#[test]
fn leaving_and_joining_again_keeps_every_code_once() {
    let (mut server, key) = (Server::default(), SyncKey::random());
    let mut one = Computer::with(&["a", "b"]);
    one.sync(&mut server, &key);
    one.vault.forget_sync().unwrap();
    one.sync(&mut server, &key);
    assert_eq!(one.names(), ["a", "b"]);
    assert_eq!(server.items.len(), 2);
    // A fresh start on the server with a new key gets everything again.
    let (mut server, key) = (Server::default(), SyncKey::random());
    one.sync(&mut server, &key);
    assert_eq!(server.items.len(), 2);
}

#[test]
fn a_vault_from_before_sync_still_opens() {
    let folder = tempfile::tempdir().unwrap();
    let (path, vault_key) = (folder.path().join("vault.db"), VaultKey::random());
    Vault::open(&path, &vault_key).unwrap().add(&account("a")).unwrap();
    // Back to how the first version left the file.
    let old = "DROP TABLE sync; ALTER TABLE items DROP COLUMN changed_at; ALTER TABLE items DROP COLUMN edit;
        ALTER TABLE items DROP COLUMN sent; ALTER TABLE items DROP COLUMN base; ALTER TABLE items DROP COLUMN seen;
        ALTER TABLE items DROP COLUMN gone; PRAGMA user_version = 1;";
    Connection::open(&path).unwrap().execute_batch(old).unwrap();
    let mut one = Computer { vault: Vault::open(&path, &vault_key).unwrap(), folder };
    let (mut server, key) = (Server::default(), SyncKey::random());
    one.sync(&mut server, &key);
    assert_eq!((one.names(), server.items.len()), (vec!["a".to_string()], 1));
}

#[test]
fn any_order_of_changes_settles() {
    // A small random number generator, so a failure can be run again.
    for seed in 1..40_u64 {
        let mut state = seed;
        let mut next = move |n: u64| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % n
        };
        let (mut server, key) = (Server::default(), SyncKey::random());
        let mut all = [Computer::new(), Computer::new(), Computer::new()];
        for step in 0..60 {
            let who = &mut all[next(3) as usize];
            let names = who.names();
            match next(6) {
                0 | 1 => {
                    drop(who.vault.add(&account(&format!("{}{}", ["x", "y", "z"][next(3) as usize], next(9)))).unwrap())
                }
                2 if !names.is_empty() => {
                    let name = names[next(names.len() as u64) as usize].clone();
                    who.rename(&name, &format!("n{step}"));
                }
                3 if !names.is_empty() => who.remove(&names[next(names.len() as u64) as usize], 1000),
                4 => who.sync(&mut server, &key),
                5 if next(4) == 0 => drop(who.vault.empty_old_trash(u64::MAX / 4).unwrap()),
                _ => {}
            }
        }
        for _ in 0..2 {
            all.iter_mut().for_each(|c| c.sync(&mut server, &key));
        }
        assert_eq!(all[0].names(), all[1].names(), "seed {seed}");
        assert_eq!(all[0].names(), all[2].names(), "seed {seed}");
        let trash = |c: &Computer| c.vault.trash().unwrap().into_iter().map(|i| i.account.name).collect::<Vec<_>>();
        assert_eq!(trash(&all[0]), trash(&all[1]), "seed {seed}");
    }
}

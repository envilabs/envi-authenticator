#![allow(clippy::unwrap_used)] // A test should stop at the first surprise.

use std::path::Path;
use std::process::{Command, Stdio};

use authenticator_bridge::{Address, Listener, Request, Response, answer, ask, read_message, write_message};
use authenticator_core::{Account, Item, Site, Vault, VaultKey};

const NOW: u64 = 59;

fn items(accounts: &[(&str, &str)]) -> Vec<Item> {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::open(&dir.path().join("v.db"), &VaultKey::random()).unwrap();
    for (name, site) in accounts {
        let link = format!("otpauth://totp/{name}?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        let mut a = Account::from_link(&link).unwrap();
        a.sites = vec![Site::new(site).unwrap()];
        vault.add(&a).unwrap();
    }
    vault.list().unwrap()
}

fn request(page: &str, account: Option<String>) -> Request {
    Request { page: page.into(), account }
}

fn address(dir: &Path, name: &str) -> Address {
    if cfg!(windows) {
        Address::at(format!(r"\\.\pipe\envi-test-{}-{name}", std::process::id()))
    } else {
        Address::at(dir.join("channel").join(name))
    }
}

fn code() -> Response {
    // RFC 6238 gives 94287082 at 59 seconds. Six digits keep the end of it.
    Response::Code { digits: "287082".into(), seconds_left: 1 }
}

#[test]
fn one_match_gets_its_code() {
    let items = items(&[("ada", "github.com"), ("ada", "example.com")]);
    assert_eq!(answer(&items, &request("https://github.com", None), NOW), code());
    for page in ["https://github.com.evil.site", "http://github.com", "", "null", "chrome://settings"] {
        assert_eq!(answer(&items, &request(page, None), NOW), Response::NoMatch, "{page}");
    }
}

#[test]
fn several_matches_ask_first() {
    let items = items(&[("ada", "github.com"), ("work", "github.com"), ("bank", "example.com")]);
    let Response::Choose { accounts } = answer(&items, &request("https://github.com", None), NOW) else {
        panic!("should ask")
    };
    assert_eq!(accounts.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["ada", "work"]);
    assert_eq!(answer(&items, &request("https://github.com", Some(accounts[1].id.clone())), NOW), code());

    // Picking an account never gets round the site check.
    let bank = items.iter().find(|i| i.account.name == "bank").unwrap().id.to_string();
    assert_eq!(answer(&items, &request("https://github.com", Some(bank)), NOW), Response::NoMatch);
}

#[test]
fn the_bridge_program_reaches_the_app() {
    let dir = tempfile::tempdir().unwrap();
    let address = address(dir.path(), "a.sock");
    let path = format!("{address:?}");
    let path = path.trim_start_matches("Address(\"").trim_end_matches("\")").replace(r"\\", r"\");

    let through_bridge = |request: &Request| -> Response {
        let mut child = Command::new(env!("CARGO_BIN_EXE_envi-authenticator-bridge"))
            .env("ENVI_AUTHENTICATOR_CHANNEL", &path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        write_message(&mut child.stdin.take().unwrap(), request).unwrap();
        let response = read_message(&mut child.stdout.take().unwrap()).unwrap().unwrap();
        assert!(child.wait().unwrap().success());
        response
    };

    let ask_github = request("https://github.com", None);
    assert_eq!(through_bridge(&ask_github), Response::NotRunning);

    let items = items(&[("ada", "github.com")]);
    let listener = Listener::open(&address).unwrap();
    std::thread::spawn(move || listener.serve(move |r| answer(&items, r, NOW)));
    assert_eq!(through_bridge(&ask_github), code());
    assert_eq!(ask(&address, &request("https://evil.site", None)), Response::NoMatch);
    assert!(Listener::open(&address).is_err(), "a second app must not take over");
}

#[cfg(unix)]
#[test]
fn only_this_user_can_reach_the_channel() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let address = address(dir.path(), "a.sock");
    let _listener = Listener::open(&address).unwrap();
    let mode = std::fs::metadata(dir.path().join("channel")).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
}

#[cfg(unix)]
#[test]
fn a_socket_left_by_a_crash_is_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("channel/a.sock");
    std::fs::create_dir(dir.path().join("channel")).unwrap();
    drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
    assert!(path.exists());
    Listener::open(&Address::at(path)).unwrap();
}

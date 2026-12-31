//! Keeps this computer's codes the same as on the person's other computers. Optional, and only after signing in.
//!
//! Everything is locked before it leaves, with a key the server never gets. `core/src/sync.rs` does the locking and
//! `core/src/vault.rs` the merging. This file talks to the server, whose rules are in `api/src/worker.ts`.

use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use authenticator_core::{Incoming, Join, SyncKey, Vault, VaultError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::app::App;
use crate::keys::KeyStore;
use crate::safe::now;

const KEY: &str = "sync key";
const AT_ONCE: usize = 50;
const ENDED: &str = "Sync was started over on another device. Turn it on here again.";
const SIGN_IN: &str = "Sign in again to keep syncing.";

pub struct Sync {
    api: String,
    keys: Arc<KeyStore>,
    /// Held during a sync, so two never run at once.
    turn: Mutex<()>,
    state: Mutex<State>,
    wake: Sender<()>,
    woken: Mutex<Option<Receiver<()>>>,
}

#[derive(Default)]
struct State {
    synced_at: Option<u64>,
    problem: Option<String>,
    /// Made, but not in use until the person has saved its recovery key.
    new: Option<(SyncKey, String)>,
    join: Option<Join>,
}

/// What Settings shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub on: bool,
    pub synced_at: Option<u64>,
    pub problem: Option<String>,
}

/// How this computer can start syncing.
#[derive(Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Begin {
    /// Nobody synced with this account before.
    #[serde(rename_all = "camelCase")]
    First { recovery_key: String },
    /// Another computer has to let this one in, by typing this code.
    /// `password` is true when signing in again with the Envi password would open them too.
    Join { code: String, password: bool },
    /// The Envi password opened the codes, and sync is on.
    Done,
}

/// Whether signing in with the Envi password opens the codes on a new device.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ByPassword {
    On,
    /// It is on, but no synced device has been signed in with the password yet.
    Waiting,
    Off,
}

#[derive(Debug)]
enum Fail {
    /// The server's short name for the problem.
    Refused(String),
    Offline,
    SignedOut,
    Other(String),
}

impl From<String> for Fail {
    fn from(problem: String) -> Self {
        Self::Other(problem)
    }
}

impl From<VaultError> for Fail {
    fn from(e: VaultError) -> Self {
        Self::Other(e.to_string())
    }
}

impl From<Fail> for String {
    fn from(fail: Fail) -> Self {
        match fail {
            Fail::Refused(code) => match code.as_str() {
                "started_over" | "not_set_up" => ENDED,
                "already_set_up" => "Sync was just turned on by another device. Go back and try again.",
                "expired" => "That code ran out. Go back to get a new one.",
                "too_many_codes" => "Your account is full. It can hold 5,000 codes.",
                "slow_down" => "Too many tries. Wait a minute.",
                _ => "Sync didn't work. Try again later.",
            }
            .into(),
            Fail::Offline => "Can't reach Envi. Your codes still work, and changes are sent later.".into(),
            Fail::SignedOut => SIGN_IN.into(),
            Fail::Other(problem) => problem,
        }
    }
}

impl Sync {
    pub fn new(api: &str, keys: Arc<KeyStore>) -> Self {
        let (wake, woken) = channel();
        Self {
            api: api.into(),
            keys,
            turn: Mutex::default(),
            state: Mutex::default(),
            wake,
            woken: Mutex::new(Some(woken)),
        }
    }

    pub fn shown(&self) -> Result<Shown, String> {
        let on = self.key()?.is_some();
        let state = self.state();
        Ok(Shown { on, synced_at: state.synced_at, problem: state.problem.clone() })
    }

    /// Asks for a sync soon, without waiting for it.
    pub fn wake(&self) {
        let _ = self.wake.send(());
    }

    /// Runs `work` whenever it was asked for, and every five minutes.
    pub fn keep_going(&self, work: impl Fn()) {
        let Some(woken) = self.woken.lock().expect("woken").take() else { return };
        loop {
            work();
            let _ = woken.recv_timeout(Duration::from_secs(5 * 60));
            // Several changes in a row need only one sync.
            std::thread::sleep(Duration::from_millis(500));
            while woken.try_recv().is_ok() {}
        }
    }

    /// The first step of turning sync on.
    pub fn begin(&self, app: &App) -> Result<Begin, String> {
        match self.call(app, "GET", "/account", None) {
            Ok(account) => {
                let copy = account["password"].as_str();
                let keys = app.sign_in.password();
                let name = account["name"].as_str().unwrap_or_default();
                if let (Some(copy), Some(keys)) = (copy, &keys)
                    && let Some(key) = SyncKey::from_password(name, copy, keys)
                {
                    self.turn_on(&key)?;
                    return Ok(Begin::Done);
                }
                let join = Join::new();
                self.call(app, "POST", "/joins", Some(json!({ "id": join.request, "proof": join.check })))?;
                let code = join.code.to_string();
                self.state().join = Some(join);
                Ok(Begin::Join { code, password: copy.is_some() && keys.is_none() })
            }
            Err(Fail::Refused(code)) if code == "not_set_up" => {
                let key = SyncKey::random();
                let (recovery_key, copy) = key.recovery();
                self.state().new = Some((key, copy));
                Ok(Begin::First { recovery_key: recovery_key.to_string() })
            }
            Err(e) => Err(e.into()),
        }
    }

    /// The person saved the recovery key, so sync can start.
    pub fn first(&self, app: &App) -> Result<(), String> {
        let new = self.state().new.as_ref().map(|(key, copy)| (key.clone(), copy.clone()));
        let (key, copy) = new.ok_or("This took too long. Go back and try again.")?;
        self.call(app, "POST", "/account", Some(json!({ "name": key.name(), "recovery": copy })))?;
        self.turn_on(&key)
    }

    /// Asks whether another computer has let this one in yet.
    pub fn joined(&self, app: &App) -> Result<bool, String> {
        let request = self.state().join.as_ref().map(|j| j.request.clone());
        let request = request.ok_or("That code ran out. Go back to get a new one.")?;
        let path = format!("/joins/{request}");
        let reply = self.call(app, "GET", &path, None)?;
        let Some(answer) = reply["answer"].as_str() else { return Ok(false) };
        let key = self.state().join.as_ref().and_then(|j| j.open(answer));
        self.turn_on(&key.ok_or("The answer couldn't be read. Go back to get a new code.")?)?;
        let _ = self.call(app, "DELETE", &path, None);
        Ok(true)
    }

    pub fn recover(&self, app: &App, code: &str) -> Result<(), String> {
        let account = self.call(app, "GET", "/account", None)?;
        let word = |name: &str| account[name].as_str().unwrap_or_default();
        let key = SyncKey::from_recovery(word("name"), word("recovery"), code)
            .ok_or("That recovery key doesn't open your codes. It has 24 letters and digits.")?;
        self.turn_on(&key)
    }

    /// Lets a new computer in.
    pub fn let_in(&self, app: &App, code: &str) -> Result<(), String> {
        let key = self.key()?.ok_or(ENDED)?;
        let reply = self.call(app, "GET", "/joins", None)?;
        for join in reply["joins"].as_array().into_iter().flatten() {
            let word = |name: &str| join[name].as_str().unwrap_or_default();
            if let Some(answer) = key.answer(word("id"), word("proof"), code) {
                let body = json!({ "name": key.name(), "answer": answer });
                self.call(app, "PUT", &format!("/joins/{}", word("id")), Some(body))?;
                return Ok(());
            }
        }
        Err("No device is waiting with that code. Check it, and that both use the same Envi account.".into())
    }

    /// The old recovery key stops working.
    pub fn new_recovery_key(&self, app: &App) -> Result<String, String> {
        let key = self.key()?.ok_or(ENDED)?;
        let (code, copy) = key.recovery();
        self.call(app, "PUT", "/account/recovery", Some(json!({ "name": key.name(), "recovery": copy })))?;
        Ok(code.to_string())
    }

    pub fn by_password(&self, app: &App) -> Result<ByPassword, String> {
        let account = self.call(app, "GET", "/account", None)?;
        Ok(match (account["passwordOn"].as_bool(), account["password"].is_string()) {
            (Some(true), true) => ByPassword::On,
            (Some(true), false) => ByPassword::Waiting,
            _ => ByPassword::Off,
        })
    }

    pub fn set_by_password(&self, app: &App, on: bool) -> Result<(), String> {
        let key = self.key()?.ok_or(ENDED)?;
        self.call(app, "PUT", "/account/password", Some(json!({ "name": key.name(), "on": on })))?;
        Ok(self.lock_with_password(app, &key)?)
    }

    /// After a sign-in with the password: new devices can use that password from now on, unless the person said no.
    fn lock_with_password(&self, app: &App, key: &SyncKey) -> Result<(), Fail> {
        let Some(keys) = app.sign_in.password() else { return Ok(()) };
        let account = self.call(app, "GET", "/account", None)?;
        if account["passwordOn"] == true && key.needs_password_copy(&keys, account["password"].as_str()) {
            let body = json!({ "name": key.name(), "on": true, "password": key.password_copy(&keys) });
            self.call(app, "PUT", "/account/password", Some(body))?;
        }
        app.sign_in.forget_password();
        Ok(())
    }

    /// Deletes what the server has, for someone who can't open it any more.
    pub fn start_over(&self, app: &App) -> Result<(), String> {
        self.call(app, "DELETE", "/account", None)?;
        Ok(())
    }

    /// Stops syncing here. The codes stay on this computer.
    pub fn stop(&self, app: &App) -> Result<(), String> {
        let _turn = self.turn.lock().expect("turn");
        *self.state() = State::default();
        self.forget(app)
    }

    fn forget(&self, app: &App) -> Result<(), String> {
        self.keys.delete(KEY)?;
        app.safe.with(|vault| vault.forget_sync().map_err(|e| e.to_string()))
    }

    fn turn_on(&self, key: &SyncKey) -> Result<(), String> {
        self.keys.write(KEY, &key.bytes())?;
        *self.state() = State::default();
        self.wake();
        Ok(())
    }

    /// Brings both sides up to date. True means the list here changed.
    pub fn run(&self, app: &App) -> bool {
        let _turn = self.turn.lock().expect("turn");
        let mut changed = false;
        let result = match self.key() {
            Ok(Some(key)) if app.safe.is_open() => self.settle(app, &key, &mut changed).and_then(|unreadable| {
                self.lock_with_password(app, &key)?;
                Ok(unreadable)
            }),
            Ok(_) => return false,
            Err(e) => Err(e.into()),
        };
        match result {
            Ok(unreadable) => {
                let mut state = self.state();
                state.synced_at = Some(now());
                state.problem = (unreadable > 0).then(|| {
                    format!(
                        "{unreadable} synced codes couldn't be read. They may come from a newer version of the app."
                    )
                });
            }
            Err(fail) => {
                if matches!(&fail, Fail::Refused(code) if code == "started_over" || code == "not_set_up") {
                    let _ = self.forget(app);
                }
                // Locking the app in the middle isn't a problem: unlocking tries again.
                if app.safe.is_open() {
                    self.state().problem = Some(fail.into());
                }
            }
        }
        changed
    }

    fn settle(&self, app: &App, key: &SyncKey, changed: &mut bool) -> Result<usize, Fail> {
        let mut unreadable = 0;
        // Another computer can get in between reading and sending. Then read again.
        for _ in 0..5 {
            loop {
                let place = vault(app, |v| v.sync_place(&key.name()))?;
                let reply = self.call(app, "GET", &format!("/items?name={}&since={place}", key.name()), None)?;
                #[derive(Deserialize)]
                struct Page {
                    items: Vec<Incoming>,
                    place: i64,
                    more: bool,
                }
                let page: Page = serde_json::from_value(reply).map_err(|_| Fail::Refused("problem".into()))?;
                let done = vault(app, |v| v.receive(key, &page.items, page.place))?;
                *changed |= done.changed;
                unreadable += done.unreadable;
                if !page.more || page.place <= place {
                    break;
                }
            }
            let changes = vault(app, |v| v.changes(key))?;
            let mut refused = 0;
            for some in changes.chunks(AT_ONCE) {
                let items: Vec<_> = some
                    .iter()
                    .map(|c| json!({ "id": c.id, "base": c.base, "version": c.version, "sealed": c.sealed }))
                    .collect();
                let reply = self.call(app, "POST", "/items", Some(json!({ "name": key.name(), "items": items })))?;
                let no: Vec<&str> =
                    reply["refused"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                vault(app, |v| some.iter().filter(|c| !no.contains(&c.id.as_str())).try_for_each(|c| v.sent(c)))?;
                refused += no.len();
            }
            if refused == 0 {
                return Ok(unreadable);
            }
        }
        Err(Fail::Refused("problem".into()))
    }

    fn call(&self, app: &App, method: &str, path: &str, body: Option<Value>) -> Result<Value, Fail> {
        let token = app.sign_in.token().map_err(|_| Fail::Offline)?;
        let token = token.ok_or(Fail::SignedOut)?;
        let request = ureq::http::Request::builder()
            .method(method)
            .uri(format!("{}{path}", self.api))
            .header("Authorization", format!("Bearer {}", token.as_str()))
            .header("Content-Type", "application/json");
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .http_status_as_error(false)
            .build()
            .into();
        let sent = match body {
            Some(body) => request.body(body.to_string()).map(|r| agent.run(r)),
            None => request.body(()).map(|r| agent.run(r)),
        };
        let mut reply = sent.map_err(|_| Fail::Offline)?.map_err(|_| Fail::Offline)?;
        let status = reply.status().as_u16();
        // A page of 200 items is about 200 KB.
        let value: Value = reply.body_mut().with_config().limit(20_000_000).read_json().map_err(|_| Fail::Offline)?;
        match status {
            200..=299 => Ok(value),
            401 => Err(Fail::SignedOut),
            500..=599 => Err(Fail::Offline),
            _ => Err(Fail::Refused(value["code"].as_str().unwrap_or("problem").into())),
        }
    }

    fn key(&self) -> Result<Option<SyncKey>, String> {
        let saved: Option<Zeroizing<Vec<u8>>> = self.keys.read(KEY)?.map(Zeroizing::new);
        saved
            .map(|b| SyncKey::from_bytes(&b).ok_or("The saved sync key is damaged. Sign out, then in again.".into()))
            .transpose()
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().expect("no code panics while it holds the state")
    }
}

fn vault<T>(app: &App, work: impl FnOnce(&mut Vault) -> Result<T, VaultError>) -> Result<T, Fail> {
    app.safe.with(|v| work(v).map_err(|e| e.to_string())).map_err(Fail::Other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::tests::{names, start};
    use authenticator_core::{Account, usual_site};
    use tempfile::TempDir;

    /// A computer signed in as this person. The stand-in for Envi Auth takes the name as the sign-in.
    fn computer(person: &str, codes: &[&str]) -> (App, TempDir) {
        let folder = tempfile::tempdir().unwrap();
        let saved = json!({ "person": { "email": "x@example.com", "username": null }, "refresh_token": person });
        std::fs::write(folder.path().join("sign-in"), saved.to_string()).unwrap();
        let app = start(folder.path());
        codes.iter().for_each(|c| add(&app, c));
        (app, folder)
    }

    fn add(app: &App, name: &str) {
        let key: String = name.bytes().map(|b| char::from(b'A' + b % 26)).cycle().take(16).collect();
        let mut account =
            Account::from_link(&format!("otpauth://totp/GitHub:{name}?secret={key}&issuer=GitHub")).unwrap();
        account.sites = usual_site("GitHub").into_iter().collect();
        app.safe.with(|v| v.add(&account).map_err(|e| e.to_string())).unwrap();
    }

    fn sync(app: &App) {
        app.sync.run(app);
        assert_eq!(app.sync.shown().unwrap().problem, None);
    }

    /// The desktop half of a test in web/test/web.spec.js, which starts it. They tell each other things in a folder.
    #[test]
    #[ignore = "started by the web app's tests"]
    fn a_web_app_joins() {
        let folder = std::path::PathBuf::from(std::env::var("ENVI_TEST_FOLDER").unwrap());
        let wait = |ready: &mut dyn FnMut() -> bool| {
            (0..300)
                .any(|_| {
                    ready() || {
                        std::thread::sleep(Duration::from_millis(200));
                        false
                    }
                })
                .then_some(())
                .unwrap()
        };
        let (app, _a) = computer(&std::env::var("ENVI_TEST_PERSON").unwrap(), &["desktop"]);
        assert!(matches!(app.sync.begin(&app).unwrap(), Begin::First { .. }));
        app.sync.first(&app).unwrap();
        sync(&app);
        std::fs::write(folder.join("ready"), "").unwrap();
        wait(&mut || std::fs::read_to_string(folder.join("code")).is_ok_and(|c| app.sync.let_in(&app, &c).is_ok()));
        wait(&mut || {
            sync(&app);
            names(&app).len() == 2
        });
        let time = now();
        let codes: Vec<_> = app.accounts().unwrap().iter().map(|a| a.code(time).digits).collect();
        std::fs::write(
            folder.join("names"),
            [names(&app).join(","), (time / 30).to_string(), codes.join(",")].join("\n"),
        )
        .unwrap();
    }

    /// Started by a test in web/test/web.spec.js too, after a browser with the same password turned sync on.
    #[test]
    #[ignore = "started by the web app's tests"]
    fn the_password_opens_the_codes() {
        let folder = tempfile::tempdir().unwrap();
        let app = start(folder.path());
        add(&app, "desktop");
        let sign_in = |password: &str| {
            let person = std::env::var("ENVI_TEST_PERSON").unwrap();
            let cookies = format!("person={person}{password}");
            let signed_in = app.sign_in.start(false, |page| {
                let page = page.to_string();
                std::thread::spawn(move || ureq::get(page).header("Cookie", cookies).call().unwrap());
                Ok(())
            });
            assert!(signed_in.unwrap().is_some());
        };
        // Being signed in is not enough.
        sign_in("");
        assert!(matches!(app.sync.begin(&app).unwrap(), Begin::Join { password: true, .. }));
        sign_in("; password=wrong");
        assert!(matches!(app.sync.begin(&app).unwrap(), Begin::Join { password: false, .. }));
        sign_in("; password=secret");
        assert!(matches!(app.sync.begin(&app).unwrap(), Begin::Done));
        sync(&app);
        assert!(app.sign_in.password().is_none(), "used, so forgotten");
        assert_eq!(names(&app), ["desktop", "web"]);

        app.sync.set_by_password(&app, false).unwrap();
        assert_eq!(app.sync.by_password(&app).unwrap(), ByPassword::Off);
        sign_in("; password=secret");
        sync(&app);
        assert_eq!(app.sync.by_password(&app).unwrap(), ByPassword::Off, "signing in doesn't turn it on");
        app.sync.set_by_password(&app, true).unwrap();
        assert_eq!(app.sync.by_password(&app).unwrap(), ByPassword::Waiting);
        sign_in("; password=secret");
        sync(&app);
        assert_eq!(app.sync.by_password(&app).unwrap(), ByPassword::On);
    }

    /// Needs the sync server: `cd api && bun run test:app` starts one and runs this.
    #[test]
    #[ignore = "needs the sync server"]
    fn two_computers_and_the_real_server() {
        let (one, _a) = computer("ada", &["work", "both"]);
        let (two, _b) = computer("ada", &["home", "both"]);

        let Begin::First { recovery_key } = one.sync.begin(&one).unwrap() else { panic!("should be the first") };
        assert!(!one.sync.shown().unwrap().on, "nothing starts before the recovery key is saved");
        one.sync.first(&one).unwrap();
        sync(&one);

        let Begin::Join { code, .. } = two.sync.begin(&two).unwrap() else { panic!("should have to join") };
        assert!(!two.sync.joined(&two).unwrap());
        assert!(one.sync.let_in(&one, "0000-0000-0000").is_err());
        one.sync.let_in(&one, &code.to_lowercase()).unwrap();
        assert!(two.sync.joined(&two).unwrap());
        sync(&two);
        sync(&one);
        assert_eq!(names(&one), ["both", "home", "work"]);
        assert_eq!(names(&two), names(&one));
        assert_eq!(one.accounts().unwrap()[1].code(59), two.accounts().unwrap()[1].code(59));

        // More than one page and more than one batch.
        (0..230).for_each(|n| {
            add(&two, &format!("n{}{}", char::from(b'a' + (n / 26) as u8), char::from(b'a' + (n % 26) as u8)))
        });
        sync(&two);
        assert!(one.sync.run(&one));
        assert_eq!(names(&one).len(), 233);

        // Someone else can't get in, not even with the recovery key.
        let (other, _c) = computer("bob", &[]);
        assert!(other.sync.recover(&other, &recovery_key).is_err());
        assert!(matches!(other.sync.begin(&other).unwrap(), Begin::First { .. }));

        // Every computer lost: a new recovery key works, the old one doesn't.
        let newer = two.sync.new_recovery_key(&two).unwrap();
        let (three, _d) = computer("ada", &[]);
        assert!(three.sync.recover(&three, &recovery_key).unwrap_err().contains("doesn't open"));
        three.sync.recover(&three, &newer).unwrap();
        sync(&three);
        assert_eq!(names(&three).len(), 233);

        // Signing out keeps the codes. Starting over stops the others without touching theirs.
        two.sync.stop(&two).unwrap();
        assert!(!two.sync.shown().unwrap().on);
        two.sync.start_over(&two).unwrap();
        assert!(matches!(two.sync.begin(&two).unwrap(), Begin::First { .. }));
        two.sync.first(&two).unwrap();
        sync(&two);
        one.sync.run(&one);
        let shown = one.sync.shown().unwrap();
        assert!(!shown.on && shown.problem.unwrap().contains("started over"));
        assert_eq!((names(&one).len(), names(&two).len()), (233, 233));
    }

    #[test]
    fn without_the_server_codes_still_work() {
        let folder = tempfile::tempdir().unwrap();
        let app = start(folder.path());
        add(&app, "a");
        assert!(!app.sync.run(&app));
        assert_eq!(app.sync.shown().unwrap().problem, None, "nothing to say when sync is off");
        app.sync.keys.write(KEY, &SyncKey::random().bytes()).unwrap();
        app.sync.run(&app);
        assert_eq!(app.sync.shown().unwrap().problem.unwrap(), SIGN_IN);
        assert_eq!(names(&app), ["a"]);
        app.lock();
        app.sync.run(&app);
    }
}

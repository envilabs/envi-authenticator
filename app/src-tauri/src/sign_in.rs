//! Signing in to Envi, for sync. Optional: codes work without it.
//!
//! The person signs in on Envi's own page in their browser. The page sends them back to a small server that this
//! app runs on their computer for a few minutes, with a code that only this app can swap for a sign-in (PKCE).
//!
//! When the person typed their password, a key made from it comes along, locked for this app alone. It opens the codes
//! that are synced (`core/src/unlock.rs`). Being signed in is not enough for that.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use authenticator_core::{PasswordKeys, SignInKey};
use data_encoding::BASE64URL_NOPAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;
use zeroize::Zeroizing;

use crate::keys::KeyStore;
use crate::safe::now;

const CLIENT: &str = "authenticator";
const SAVED: &str = "sign-in";
const PATIENCE: Duration = Duration::from_secs(10 * 60);
const FAILED: &str = "Sign-in didn't finish. Try again.";
const OFFLINE: &str = "Can't reach Envi. Check your connection, then try again.";

pub struct SignIn {
    pages: String,
    api: String,
    keys: Arc<KeyStore>,
    /// Goes up with each attempt, which ends the one before it.
    attempt: AtomicU64,
    /// Only one refresh may run at a time: using the same token twice looks like theft and signs the person out.
    refreshing: Mutex<()>,
    /// Proves who this is to the sync server for ten minutes. Never written down.
    access: Mutex<Option<(Zeroizing<String>, u64)>>,
    /// What the last sign-in's password opens. Kept until sync has used it, and never written down.
    password: Mutex<Option<PasswordKeys>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Person {
    pub email: String,
    pub username: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    person: Person,
    refresh_token: Zeroizing<String>,
}

#[derive(Deserialize)]
struct Tokens {
    id_token: Option<String>,
    refresh_token: Zeroizing<String>,
    #[serde(default)]
    access_token: Zeroizing<String>,
    #[serde(default)]
    expires_in: u64,
    sealed_key: Option<String>,
    #[serde(default)]
    key_links: Vec<String>,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    aud: String,
    exp: u64,
    nonce: String,
    email: String,
    username: Option<String>,
}

impl SignIn {
    pub fn new(pages: &str, api: &str, keys: Arc<KeyStore>) -> Self {
        Self {
            pages: pages.into(),
            api: api.into(),
            keys,
            attempt: AtomicU64::new(0),
            refreshing: Mutex::new(()),
            access: Mutex::default(),
            password: Mutex::default(),
        }
    }

    pub fn person(&self) -> Result<Option<Person>, String> {
        Ok(self.saved()?.map(|s| s.person))
    }

    /// Opens the sign-in page and waits for the person to come back. `Ok(None)` means they cancelled.
    /// `with_password` has Envi ask for the password even after Google, because only the password opens synced codes.
    pub fn start(
        &self,
        with_password: bool,
        open: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<Option<Person>, String> {
        let attempt = self.attempt.fetch_add(1, Ordering::SeqCst) + 1;
        let server = TcpListener::bind("127.0.0.1:0").map_err(|_| FAILED)?;
        server.set_nonblocking(true).map_err(|_| FAILED)?;
        let port = server.local_addr().map_err(|_| FAILED)?.port();

        let back = format!("http://127.0.0.1:{port}/callback");
        let (state, nonce, verifier) = (random(), random(), Zeroizing::new(random()));
        let unlock = SignInKey::random();
        let challenge = BASE64URL_NOPAD.encode(&Sha256::digest(verifier.as_bytes()));
        let mut page = Url::parse(&format!("{}/authorize", self.pages)).map_err(|_| FAILED)?;
        page.query_pairs_mut().extend_pairs([
            ("client_id", CLIENT),
            ("redirect_uri", &back),
            ("response_type", "code"),
            ("state", &state),
            ("nonce", &nonce),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("unlock_key", &unlock.public()),
        ]);
        if with_password {
            page.query_pairs_mut().append_pair("prompt", "login");
        }
        open(page.as_str())?;

        let deadline = Instant::now() + PATIENCE;
        let (code, browser) = loop {
            if self.attempt.load(Ordering::SeqCst) != attempt {
                return Ok(None);
            }
            if Instant::now() > deadline {
                return Err("Sign-in took too long. Try again.".into());
            }
            match server.accept() {
                Ok((browser, _)) => {
                    if let Some(returned) = returned(browser, &state) {
                        break returned;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => return Err(FAILED.into()),
            }
        };

        let result = self.finish(code, &back, &verifier, &nonce, &unlock);
        reply(browser, result.is_ok());
        let (saved, password) = result?;
        // Cancelled while Envi was answering.
        if self.attempt.load(Ordering::SeqCst) != attempt {
            let _ = self.revoke(&saved.refresh_token);
            return Ok(None);
        }
        let _one = self.refreshing.lock().expect("a refresh never panics");
        *self.access.lock().expect("access") = None;
        self.save(&saved)?;
        *self.password.lock().expect("password") = password;
        Ok(Some(saved.person))
    }

    pub fn cancel(&self) {
        self.attempt.fetch_add(1, Ordering::SeqCst);
    }

    pub fn password(&self) -> Option<PasswordKeys> {
        self.password.lock().expect("password").clone()
    }

    pub fn forget_password(&self) {
        *self.password.lock().expect("password") = None;
    }

    /// Keeps a sign-in alive, and forgets one that was ended somewhere else. Being offline changes nothing.
    pub fn refresh(&self) -> Result<(), String> {
        let _one = self.refreshing.lock().expect("a refresh never panics");
        self.renew()
    }

    /// Something to show the sync server. `Ok(None)` means nobody is signed in.
    pub fn token(&self) -> Result<Option<Zeroizing<String>>, String> {
        let _one = self.refreshing.lock().expect("a refresh never panics");
        let fresh = || self.access.lock().expect("access").clone().filter(|(_, until)| *until > now()).map(|(t, _)| t);
        if let Some(token) = fresh() {
            return Ok(Some(token));
        }
        self.renew()?;
        match fresh() {
            Some(token) => Ok(Some(token)),
            None if self.saved()?.is_some() => Err(OFFLINE.into()),
            None => Ok(None),
        }
    }

    fn renew(&self) -> Result<(), String> {
        let Some(mut saved) = self.saved()? else { return Ok(()) };
        let form = [("grant_type", "refresh_token"), ("refresh_token", saved.refresh_token.as_str())];
        match self.tokens(&form) {
            Ok(tokens) => {
                saved.refresh_token = tokens.refresh_token;
                self.save(&saved)?;
                // A minute early, so it can't run out on the way.
                let until = now() + tokens.expires_in.saturating_sub(60);
                *self.access.lock().expect("access") = Some((tokens.access_token, until));
                Ok(())
            }
            Err(Refusal::Refused) => self.keys.delete(SAVED),
            Err(Refusal::Unreachable) => Ok(()),
        }
    }

    pub fn sign_out(&self) -> Result<(), String> {
        let _one = self.refreshing.lock().expect("a refresh never panics");
        if let Some(saved) = self.saved()? {
            // Signing out here must work offline too. Without a visit the sign-in ends by itself within a week.
            let _ = self.revoke(&saved.refresh_token);
        }
        *self.access.lock().expect("access") = None;
        self.forget_password();
        self.keys.delete(SAVED)
    }

    fn finish(
        &self,
        code: Option<String>,
        back: &str,
        verifier: &str,
        nonce: &str,
        unlock: &SignInKey,
    ) -> Result<(Saved, Option<PasswordKeys>), String> {
        let code = code.ok_or(FAILED)?;
        let form = [
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", back),
            ("code_verifier", verifier),
        ];
        let tokens = self.tokens(&form).map_err(|e| match e {
            Refusal::Refused => FAILED,
            Refusal::Unreachable => OFFLINE,
        })?;
        // The token came straight from Envi over an encrypted connection, so that connection vouches for it. The
        // nonce ties it to this attempt.
        let claims = tokens.id_token.as_deref().and_then(claims).ok_or(FAILED)?;
        if claims.nonce != nonce || claims.aud != CLIENT || claims.iss != self.pages || claims.exp + 60 < now() {
            return Err(FAILED.into());
        }
        let person = Person { email: claims.email, username: claims.username };
        let password = tokens.sealed_key.and_then(|key| unlock.open(&key, &tokens.key_links, &person.email));
        Ok((Saved { person, refresh_token: tokens.refresh_token }, password))
    }

    fn tokens(&self, form: &[(&str, &str)]) -> Result<Tokens, Refusal> {
        self.post("/token", form)?.body_mut().read_json().map_err(|_| Refusal::Unreachable)
    }

    fn revoke(&self, token: &str) -> Result<(), Refusal> {
        self.post("/revoke", &[("token", token)]).map(drop)
    }

    fn post(&self, path: &str, form: &[(&str, &str)]) -> Result<ureq::http::Response<ureq::Body>, Refusal> {
        ureq::post(format!("{}{path}", self.api))
            .config()
            .timeout_global(Some(Duration::from_secs(20)))
            .build()
            .send_form(form.iter().copied().chain([("client_id", CLIENT)]))
            .map_err(|e| match e {
                ureq::Error::StatusCode(400 | 401) => Refusal::Refused,
                _ => Refusal::Unreachable,
            })
    }

    fn saved(&self) -> Result<Option<Saved>, String> {
        let saved = self.keys.read(SAVED)?.map(Zeroizing::new);
        Ok(saved.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
    }

    fn save(&self, saved: &Saved) -> Result<(), String> {
        let text = Zeroizing::new(serde_json::to_vec(saved).map_err(|_| FAILED)?);
        self.keys.write(SAVED, &text)
    }
}

enum Refusal {
    /// Envi answered no.
    Refused,
    Unreachable,
}

fn claims(token: &str) -> Option<Claims> {
    let body = token.split('.').nth(1)?;
    serde_json::from_slice(&BASE64URL_NOPAD.decode(body.as_bytes()).ok()?).ok()
}

/// Reads one visit from the browser. Anything that isn't the end of this sign-in is turned away, so another page
/// can't finish or spoil it.
fn returned(browser: TcpStream, state: &str) -> Option<(Option<String>, TcpStream)> {
    browser.set_nonblocking(false).ok()?;
    browser.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    browser.set_write_timeout(Some(Duration::from_secs(2))).ok()?;
    let mut lines = BufReader::new(browser.try_clone().ok()?.take(16 * 1024));
    let mut first = String::new();
    lines.read_line(&mut first).ok()?;
    // Read the rest of the request, or closing early makes the browser show an error instead of our page.
    let mut line = String::new();
    while lines.read_line(&mut line).is_ok_and(|n| n > 2) {
        line.clear();
    }

    let path = first.strip_prefix("GET ").and_then(|rest| rest.split(' ').next()).unwrap_or_default();
    let url = Url::parse("http://127.0.0.1").ok()?.join(path).ok()?;
    let value = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if url.path() != "/callback" || value("state").as_deref() != Some(state) {
        let mut browser = browser;
        let _ = browser.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return None;
    }
    Some((value("code"), browser))
}

fn reply(mut browser: TcpStream, signed_in: bool) {
    let (title, text) = if signed_in {
        ("You're signed in", "Go back to Envi Authenticator. You can close this tab.")
    } else {
        ("Sign-in didn't finish", "Go back to Envi Authenticator and try again.")
    };
    let page = include_str!("signed_in.html").replace("{title}", title).replace("{text}", text);
    let _ = write!(
        browser,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; \
         script-src 'unsafe-inline'\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
}

fn random() -> String {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).expect("the system can always give random bytes");
    BASE64URL_NOPAD.encode(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::Path;

    type Reply = Box<dyn FnOnce(&HashMap<String, String>) -> (u16, String) + Send>;

    /// A stand-in for Envi. It answers each request with the next reply and hands back what was sent.
    fn envi(replies: Vec<Reply>) -> String {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", server.local_addr().unwrap());
        std::thread::spawn(move || {
            for make in replies {
                let (mut stream, _) = server.accept().unwrap();
                let mut lines = BufReader::new(stream.try_clone().unwrap());
                let (mut length, mut line) = (0, String::new());
                while lines.read_line(&mut line).unwrap() > 2 {
                    if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                        length = n.trim().parse().unwrap();
                    }
                    line.clear();
                }
                let mut body = vec![0; length];
                lines.read_exact(&mut body).unwrap();
                let form = url::form_urlencoded::parse(&body).into_owned().collect();
                let (status, text) = make(&form);
                write!(stream, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len()).unwrap();
            }
        });
        address
    }

    fn token(nonce: &str) -> String {
        let claims = serde_json::json!({ "iss": "https://auth.test", "aud": CLIENT, "exp": now() + 600, "nonce": nonce,
            "email": "ada@example.com", "username": "ada" });
        format!("x.{}.x", BASE64URL_NOPAD.encode(claims.to_string().as_bytes()))
    }

    fn sign_in(api: &str, folder: &Path) -> SignIn {
        SignIn::new("https://auth.test", api, Arc::new(KeyStore::Folder(folder.into())))
    }

    /// Plays the browser: reads the address it was sent to and comes back with a code.
    fn browser(page: &str, code: &str, state: Option<&str>) -> String {
        let page = Url::parse(page).unwrap();
        let get = |name: &str| page.query_pairs().find(|(k, _)| k == name).unwrap().1.into_owned();
        let back = Url::parse(&get("redirect_uri")).unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", back.port().unwrap())).unwrap();
        let state = state.map_or_else(|| get("state"), Into::into);
        write!(stream, "GET /callback?code={code}&state={state} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer
    }

    fn param(page: &str, name: &str) -> String {
        Url::parse(page).unwrap().query_pairs().find(|(k, _)| k == name).unwrap().1.into_owned()
    }

    #[test]
    fn signs_in_stays_in_and_signs_out() {
        let dir = tempfile::tempdir().unwrap();
        let (send, page) = std::sync::mpsc::channel::<String>();
        let api = envi(vec![
            Box::new(move |form| {
                let page = page.recv().unwrap();
                assert_eq!(form["code"], "good");
                assert_eq!(form["client_id"], CLIENT);
                let proof = BASE64URL_NOPAD.encode(&Sha256::digest(form["code_verifier"].as_bytes()));
                assert_eq!(proof, param(&page, "code_challenge"));
                assert_eq!(form["redirect_uri"], param(&page, "redirect_uri"));
                let id = token(&param(&page, "nonce"));
                (200, format!(r#"{{"id_token":"{id}","refresh_token":"first"}}"#))
            }),
            Box::new(|form| {
                assert_eq!(form["refresh_token"], "first");
                (200, r#"{"refresh_token":"second"}"#.into())
            }),
            Box::new(|form| {
                assert_eq!(form["token"], "second");
                (200, "{}".into())
            }),
        ]);
        let s = sign_in(&api, dir.path());
        let person = s
            .start(true, |page| {
                assert_eq!(param(page, "prompt"), "login");
                send.send(page.into()).unwrap();
                let page = page.to_string();
                std::thread::spawn(move || {
                    // Another page guessing at the address is turned away, and the real one still works.
                    assert!(browser(&page, "bad", Some("guess")).starts_with("HTTP/1.1 404"));
                    assert!(browser(&page, "good", None).contains("signed in"));
                });
                Ok(())
            })
            .unwrap()
            .unwrap();
        assert_eq!(person, Person { email: "ada@example.com".into(), username: Some("ada".into()) });
        s.refresh().unwrap();
        assert_eq!(s.person().unwrap(), Some(person));
        s.sign_out().unwrap();
        assert_eq!(s.person().unwrap(), None);
    }

    #[test]
    fn refuses_a_token_from_another_attempt() {
        let dir = tempfile::tempdir().unwrap();
        let api =
            envi(vec![Box::new(|_| (200, format!(r#"{{"id_token":"{}","refresh_token":"x"}}"#, token("other"))))]);
        let s = sign_in(&api, dir.path());
        let result = s.start(false, |page| {
            assert!(!page.contains("prompt="));
            let page = page.to_string();
            std::thread::spawn(move || browser(&page, "good", None));
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(s.person().unwrap(), None);
    }

    #[test]
    fn cancelling_stops_the_wait() {
        let dir = tempfile::tempdir().unwrap();
        let s = Arc::new(sign_in("http://127.0.0.1:1", dir.path()));
        let other = s.clone();
        let result = s.start(false, move |_| {
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                other.cancel();
            });
            Ok(())
        });
        assert_eq!(result, Ok(None));
    }

    #[test]
    fn ended_elsewhere_signs_out_but_offline_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let person = Person { email: "ada@example.com".into(), username: None };
        let saved = Saved { person: person.clone(), refresh_token: Zeroizing::new("t".to_string()) };

        let offline = sign_in("http://127.0.0.1:1", dir.path());
        offline.save(&saved).unwrap();
        offline.refresh().unwrap();
        assert_eq!(offline.person().unwrap(), Some(person));

        let ended = sign_in(&envi(vec![Box::new(|_| (400, "{}".into()))]), dir.path());
        ended.refresh().unwrap();
        assert_eq!(ended.person().unwrap(), None);
    }
}

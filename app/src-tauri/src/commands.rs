//! What the window may ask for. Codes go out; setup keys never do.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use authenticator_core::{Account, Id, Item, SetupKey, Site, usual_site};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Invoke, InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

use crate::app::{App, put_away, show};
use crate::browsers::Browser;
use crate::safe::now;
use crate::scan;
use crate::sign_in::Person;

type Shared<'a> = State<'a, Arc<App>>;

pub fn all() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        codes,
        unlock,
        lock,
        copy,
        read_text,
        read_image,
        read_screen,
        drafts,
        save,
        forget_drafts,
        edit,
        remove,
        restore,
        trash,
        settings,
        set_lock,
        connect_browsers,
        sign_in,
        cancel_sign_in,
        sign_out,
        hide
    ]
}

/// One account as the window shows it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    id: String,
    issuer: String,
    name: String,
    sites: Vec<String>,
    code: String,
    next: String,
    seconds_left: u64,
    period: u64,
}

impl Shown {
    fn new(id: String, account: &Account) -> Self {
        let time = now();
        let code = account.code(time);
        Self {
            id,
            issuer: account.issuer.clone(),
            name: account.name.clone(),
            sites: account.sites.iter().map(|s| s.as_str().into()).collect(),
            next: account.code(time + account.period()).digits,
            code: code.digits,
            seconds_left: code.seconds_left,
            period: account.period(),
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Codes {
    Open { accounts: Vec<Shown> },
    Locked,
}

#[tauri::command(async)]
fn codes(app: Shared) -> Result<Codes, String> {
    if !app.safe.is_open() {
        if app.locks() {
            return Ok(Codes::Locked);
        }
        app.safe.open()?;
    }
    let accounts = list(&app)?.iter().map(|i| Shown::new(i.id.to_string(), &i.account)).collect();
    Ok(Codes::Open { accounts })
}

#[tauri::command(async)]
fn unlock(app: Shared) -> Result<(), String> {
    confirm_person("show your codes")?;
    app.used();
    app.safe.open()
}

#[tauri::command(async)]
fn lock(window: AppHandle, app: Shared) {
    if app.locks() {
        app.lock();
        changed(&window);
    }
}

/// Copies a code. True means the window has gone away again, because the shortcut called it up.
#[tauri::command(async)]
fn copy(window: AppHandle, app: Shared, id: String) -> Result<bool, String> {
    let code = find(&app, &id)?.account.code(now()).digits;
    window.clipboard().write_text(code).map_err(|_| "Couldn't copy the code. Try again.")?;
    app.used();
    let summoned = app.summoned.swap(false, Ordering::Relaxed);
    if summoned {
        // Long enough to see that it worked.
        std::thread::sleep(Duration::from_millis(450));
        put_away(&window);
    }
    Ok(summoned)
}

/// Reads setup links or a bare setup key that someone pasted or typed.
#[tauri::command(async)]
fn read_text(app: Shared, text: String) -> Result<Vec<Shown>, String> {
    if text.to_ascii_lowercase().contains("otpauth://") {
        return draft(&app, text.split_whitespace().filter(|l| l.to_ascii_lowercase().starts_with("otpauth://")));
    }
    // The easiest mistake to make: the code from another app instead of the key that makes codes.
    if !text.trim().is_empty() && text.chars().all(|c| c.is_ascii_digit() || c.is_whitespace()) {
        return Err("That's a sign-in code, not the setup key. Sites show the longer key beside the QR code.".into());
    }
    let key =
        SetupKey::from_base32(&text).ok_or("That isn't a setup key. It has only letters and the digits 2 to 7.")?;
    hold(&app, vec![Account::new("", "", key)])
}

#[tauri::command(async)]
fn read_image(app: Shared, request: Request) -> Result<Vec<Shown>, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("That file isn't an image.".into()) };
    let links = scan::read_image(bytes)?;
    draft(&app, links.iter().map(String::as_str))
}

#[tauri::command(async)]
fn read_screen(window: AppHandle, app: Shared) -> Result<Vec<Shown>, String> {
    let main = window.get_webview_window("main");
    // Step aside first, or our own window could cover the code.
    if let Some(main) = &main {
        let _ = main.hide();
        std::thread::sleep(Duration::from_millis(350));
    }
    let links = scan::read_screens();
    show(&window);
    draft(&app, links?.iter().map(String::as_str))
}

fn draft<'a>(app: &App, links: impl Iterator<Item = &'a str>) -> Result<Vec<Shown>, String> {
    let mut accounts = vec![];
    for link in links {
        let mut account = Account::from_link(link).map_err(|e| e.to_string())?;
        account.sites = usual_site(&account.issuer).into_iter().collect();
        accounts.push(account);
    }
    hold(app, accounts)
}

/// Keeps what was read on this side, and shows it without its keys.
fn hold(app: &App, mut accounts: Vec<Account>) -> Result<Vec<Shown>, String> {
    let saved = list(app)?;
    let new = |a: &Account| !saved.iter().any(|s| s.account.same_key(a));
    if !accounts.iter().any(new) {
        return Err("You already have this one.".into());
    }
    accounts.retain(new);
    *app.drafts.lock().expect("drafts") = accounts;
    Ok(show_drafts(app))
}

fn show_drafts(app: &App) -> Vec<Shown> {
    app.drafts.lock().expect("drafts").iter().enumerate().map(|(i, a)| Shown::new(i.to_string(), a)).collect()
}

/// The unsaved accounts again, once their first codes have run out.
#[tauri::command(async)]
fn drafts(app: Shared) -> Vec<Shown> {
    show_drafts(&app)
}

/// The parts of an account a person can change.
#[derive(Deserialize)]
struct Details {
    issuer: String,
    name: String,
    site: String,
}

impl Details {
    fn apply(&self, account: &mut Account) -> Result<(), String> {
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

/// Saves what was read, in the same order, and returns the new ids.
#[tauri::command(async)]
fn save(window: AppHandle, app: Shared, details: Vec<Details>) -> Result<Vec<String>, String> {
    let mut drafts = app.drafts.lock().expect("drafts");
    if drafts.is_empty() || drafts.len() != details.len() {
        return Err("This took too long. Add the code again.".into());
    }
    let mut accounts = drafts.clone();
    for (account, details) in accounts.iter_mut().zip(&details) {
        details.apply(account)?;
    }
    let ids = app.safe.with(|vault| {
        accounts.iter().map(|a| vault.add(a).map(|id| id.to_string()).map_err(|e| e.to_string())).collect()
    })?;
    drafts.clear();
    changed(&window);
    Ok(ids)
}

#[tauri::command(async)]
fn forget_drafts(app: Shared) {
    app.drafts.lock().expect("drafts").clear();
}

#[tauri::command(async)]
fn edit(window: AppHandle, app: Shared, id: String, details: Details) -> Result<(), String> {
    let mut item = find(&app, &id)?;
    details.apply(&mut item.account)?;
    app.safe.with(|vault| vault.change(&item.id, &item.account).map_err(|e| e.to_string()))?;
    changed(&window);
    Ok(())
}

#[tauri::command(async)]
fn remove(window: AppHandle, app: Shared, id: String) -> Result<(), String> {
    let id = find(&app, &id)?.id;
    app.safe.with(|vault| vault.remove(&id, now()).map_err(|e| e.to_string()))?;
    changed(&window);
    Ok(())
}

#[tauri::command(async)]
fn restore(window: AppHandle, app: Shared, id: Id) -> Result<(), String> {
    app.safe.with(|vault| vault.restore(&id).map_err(|e| e.to_string()))?;
    changed(&window);
    Ok(())
}

#[derive(Serialize)]
struct Removed {
    id: String,
    issuer: String,
    name: String,
}

#[tauri::command(async)]
fn trash(app: Shared) -> Result<Vec<Removed>, String> {
    let items = app.safe.with(|vault| vault.trash().map_err(|e| e.to_string()))?;
    let show = |i: Item| Removed { id: i.id.to_string(), issuer: i.account.issuer, name: i.account.name };
    Ok(items.into_iter().map(show).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsShown {
    lock: bool,
    can_lock: bool,
    browsers: Vec<Browser>,
    person: Option<Person>,
    version: String,
}

#[tauri::command(async)]
fn settings(window: AppHandle, app: Shared) -> Result<SettingsShown, String> {
    Ok(SettingsShown {
        lock: app.locks(),
        can_lock: CAN_LOCK,
        browsers: app.browsers.installed(),
        person: app.sign_in.person()?,
        // From tauri.conf.json, which `make release` updates.
        version: window.package_info().version.to_string(),
    })
}

/// Asks who is there both ways, so nobody can switch it off at an unlocked computer, and nobody can switch it on
/// without a way back in.
#[tauri::command(async)]
fn set_lock(app: Shared, on: bool) -> Result<(), String> {
    confirm_person(if on { "turn on the lock" } else { "turn off the lock" })?;
    let mut settings = app.settings.lock().expect("settings").clone();
    settings.lock = on;
    app.save_settings(settings)
}

#[tauri::command(async)]
fn connect_browsers(app: Shared, on: bool) -> Result<Vec<Browser>, String> {
    let done = if on { app.browsers.connect() } else { app.browsers.disconnect() };
    done.map_err(|e| format!("Couldn't change your browser's settings: {e}"))?;
    Ok(app.browsers.installed())
}

#[tauri::command(async)]
fn sign_in(window: AppHandle, app: Shared) -> Result<Option<Person>, String> {
    let open = |page: &str| {
        // Tests open the page themselves.
        if cfg!(debug_assertions)
            && let Some(file) = std::env::var_os("ENVI_AUTHENTICATOR_SIGN_IN_FILE")
        {
            return std::fs::write(file, page).map_err(|e| e.to_string());
        }
        window.opener().open_url(page, None::<&str>).map_err(|_| "Couldn't open your browser.".to_string())
    };
    let person = app.sign_in.start(open)?;
    if person.is_some() {
        show(&window);
    }
    Ok(person)
}

#[tauri::command(async)]
fn cancel_sign_in(app: Shared) {
    app.sign_in.cancel();
}

#[tauri::command(async)]
fn sign_out(app: Shared) -> Result<(), String> {
    app.sign_in.sign_out()
}

#[tauri::command(async)]
fn hide(window: AppHandle) {
    put_away(&window);
}

fn list(app: &App) -> Result<Vec<Item>, String> {
    app.safe.with(|vault| vault.list().map_err(|e| e.to_string()))
}

fn find(app: &App, id: &str) -> Result<Item, String> {
    list(app)?.into_iter().find(|i| i.id.to_string() == id).ok_or_else(|| "That account isn't here any more.".into())
}

fn changed(window: &AppHandle) {
    let _ = window.emit("changed", ());
}

/// Linux has no one way to do this for every desktop, so the lock isn't offered there yet.
const CAN_LOCK: bool = cfg!(any(target_os = "macos", windows));

/// Touch ID or the login password on a Mac, Windows Hello on Windows.
#[cfg(any(target_os = "macos", windows))]
fn confirm_person(why: &str) -> Result<(), String> {
    use robius_authentication::{AndroidText, BiometricStrength, Context, PolicyBuilder, Text, WindowsText};

    let policy = PolicyBuilder::new()
        .biometrics(Some(BiometricStrength::Strong))
        .password(true)
        .companion(true)
        .build()
        .ok_or("This computer has no way to check that it's you.")?;
    let text = Text {
        android: AndroidText { title: "", subtitle: None, description: None },
        apple: why,
        windows: WindowsText::new_truncated("Envi Authenticator", why),
    };
    let (send, answer) = std::sync::mpsc::channel();
    Context::new(())
        .authenticate(text, &policy, move |result| {
            let _ = send.send(result.is_ok());
        })
        .map_err(|_| "This computer has no way to check that it's you.")?;
    match answer.recv() {
        Ok(true) => Ok(()),
        _ => Err("We couldn't check that it's you. Try again.".into()),
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn confirm_person(_why: &str) -> Result<(), String> {
    Err("The lock isn't available on Linux yet.".into())
}

#[cfg(test)]
mod tests {
    /// The window's own tests use a stand-in for this side, so they can't notice a command that is missing here.
    #[test]
    fn the_window_calls_only_what_exists() {
        let (window, here) = (include_str!("../../src/api.ts"), include_str!("commands.rs"));
        let offered = here.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
        let mut offered: Vec<_> = offered.split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
        let mut called: Vec<_> =
            window.split("invoke").skip(1).filter_map(|call| call.split_once("(\"")?.1.split('"').next()).collect();
        offered.sort_unstable();
        called.sort_unstable();
        assert_eq!(offered, called);
    }
}

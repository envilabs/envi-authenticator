//! What the window may ask for. Codes go out; setup keys never do.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use authenticator_core::{BackupKey, Details, Id, Item, Read, Shown};
use serde::Serialize;
use tauri::ipc::{Invoke, InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::app::{App, put_away, show};
use crate::backup::{Place, write_private};
use crate::browsers::Browser;
use crate::safe::now;
use crate::scan;
use crate::sign_in::Person;
use crate::sync::{self, Begin, ByPassword};
use crate::update;

type Shared<'a> = State<'a, Arc<App>>;

pub fn all() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        codes,
        unlock,
        lock,
        copy,
        read_text,
        read_image,
        read_picture,
        read_screen,
        read_file,
        open_backup,
        drafts,
        save,
        forget_drafts,
        edit,
        remove,
        restore,
        trash,
        settings,
        set_lock,
        start_backup,
        stop_backup,
        export,
        connect_browsers,
        sign_in,
        cancel_sign_in,
        sign_out,
        sync_begin,
        sync_first,
        sync_joined,
        sync_recover,
        sync_let_in,
        sync_recovery_key,
        sync_start_over,
        sync_password,
        sync_set_password,
        copy_text,
        update,
        check_for_update,
        install_update,
        hide
    ]
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Codes {
    Open { accounts: Vec<Shown>, backup: bool },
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
    let accounts = list(&app)?.iter().map(|i| Shown::new(i.id.to_string(), &i.account, now())).collect();
    Ok(Codes::Open { accounts, backup: app.backup_place().is_some() })
}

#[tauri::command(async)]
fn unlock(window: AppHandle, app: Shared) -> Result<(), String> {
    confirm_person("show your codes")?;
    app.used();
    app.safe.open()?;
    app.sync.wake();
    back_up(&window);
    Ok(())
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
fn read_text(app: Shared, text: String) -> Result<Read, String> {
    app.drafts().read_text(&text, &app.accounts()?, now())
}

#[tauri::command(async)]
fn read_image(app: Shared, request: Request) -> Result<Read, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("That file isn't an image.".into()) };
    app.drafts().read_links(&scan::read_image(bytes)?.join("\n"), &app.accounts()?, now())
}

/// Looks for setup QR codes in a grey picture from the camera. Nothing found is no error, because a camera keeps trying.
#[tauri::command(async)]
fn read_picture(app: Shared, request: Request) -> Result<Option<Read>, String> {
    let InvokeBody::Raw(points) = request.body() else { return Err("That picture can't be read.".into()) };
    let side = |name: &str| request.headers().get(name)?.to_str().ok()?.parse::<usize>().ok();
    let (Some(width), Some(height)) = (side("width"), side("height")) else {
        return Err("That picture can't be read.".into());
    };
    if width.checked_mul(height) != Some(points.len()) {
        return Err("That picture can't be read.".into());
    }
    let links = authenticator_core::read_qr(width, height, points.clone());
    if links.is_empty() {
        return Ok(None);
    }
    app.drafts().read_links(&links.join("\n"), &app.accounts()?, now()).map(Some)
}

#[tauri::command(async)]
fn read_screen(window: AppHandle, app: Shared) -> Result<Read, String> {
    let main = window.get_webview_window("main");
    // Step aside first, or our own window could cover the code.
    if let Some(main) = &main {
        let _ = main.hide();
        std::thread::sleep(Duration::from_millis(350));
    }
    let links = scan::read_screens();
    show(&window);
    app.drafts().read_links(&links?.join("\n"), &app.accounts()?, now())
}

/// Reads our own backup, or what another app exported.
#[tauri::command(async)]
fn read_file(app: Shared, request: Request) -> Result<Read, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("That file can't be read.".into()) };
    app.drafts().read_file(bytes, &app.accounts()?, now())
}

#[tauri::command(async)]
fn open_backup(app: Shared, password: String) -> Result<Read, String> {
    app.drafts().open_backup(&Zeroizing::new(password), &app.accounts()?, now())
}

/// The unsaved accounts again, once their first codes have run out.
#[tauri::command(async)]
fn drafts(app: Shared) -> Vec<Shown> {
    app.drafts().shown(now())
}

/// Saves what was read, in the same order, and returns the new ids.
#[tauri::command(async)]
fn save(window: AppHandle, app: Shared, details: Vec<Details>) -> Result<Vec<String>, String> {
    let mut drafts = app.drafts();
    let accounts = drafts.named(&details)?;
    let ids = app.safe.with(|vault| {
        accounts.iter().map(|a| vault.add(a).map(|id| id.to_string()).map_err(|e| e.to_string())).collect()
    })?;
    drafts.clear();
    codes_changed(&window);
    Ok(ids)
}

#[tauri::command(async)]
fn forget_drafts(app: Shared) {
    app.drafts().clear();
}

#[tauri::command(async)]
fn edit(window: AppHandle, app: Shared, id: String, details: Details) -> Result<(), String> {
    let mut item = find(&app, &id)?;
    details.apply(&mut item.account)?;
    app.safe.with(|vault| vault.change(&item.id, &item.account).map_err(|e| e.to_string()))?;
    codes_changed(&window);
    Ok(())
}

#[tauri::command(async)]
fn remove(window: AppHandle, app: Shared, id: String) -> Result<(), String> {
    let id = find(&app, &id)?.id;
    app.safe.with(|vault| vault.remove(&id, now()).map_err(|e| e.to_string()))?;
    codes_changed(&window);
    Ok(())
}

#[tauri::command(async)]
fn restore(window: AppHandle, app: Shared, id: Id) -> Result<(), String> {
    app.safe.with(|vault| vault.restore(&id).map_err(|e| e.to_string()))?;
    codes_changed(&window);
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
    sync: sync::Shown,
    backup: Option<Place>,
    backup_problem: Option<String>,
    version: String,
}

#[tauri::command(async)]
fn settings(window: AppHandle, app: Shared) -> Result<SettingsShown, String> {
    Ok(SettingsShown {
        lock: app.locks(),
        can_lock: CAN_LOCK,
        browsers: app.browsers.installed(),
        person: app.sign_in.person()?,
        sync: app.sync.shown()?,
        backup: app.backup_place(),
        backup_problem: app.backup.problem(),
        // From tauri.conf.json, which `make release` updates.
        version: window.package_info().version.to_string(),
    })
}

#[tauri::command(async)]
fn update(app: Shared) -> update::Shown {
    app.updates.shown()
}

#[tauri::command]
async fn check_for_update(window: AppHandle, app: Shared<'_>) -> Result<(), &'static str> {
    app.updates.check(&window).await
}

#[tauri::command]
async fn install_update(window: AppHandle, app: Shared<'_>) -> Result<(), ()> {
    app.updates.install(&window).await;
    Ok(())
}

/// Asks who is there both ways, so nobody can switch it off at an unlocked computer, and nobody can switch it on
/// without a way back in.
#[tauri::command(async)]
fn set_lock(app: Shared, on: bool) -> Result<(), String> {
    confirm_person(if on { "turn on the lock" } else { "turn off the lock" })?;
    app.change_settings(|s| s.lock = on)
}

#[tauri::command(async)]
fn connect_browsers(app: Shared, on: bool) -> Result<Vec<Browser>, String> {
    let done = if on { app.browsers.connect() } else { app.browsers.disconnect() };
    done.map_err(|e| format!("Couldn't change your browser's settings: {e}"))?;
    Ok(app.browsers.installed())
}

#[tauri::command(async)]
fn sign_in(window: AppHandle, app: Shared, with_password: bool) -> Result<Option<Person>, String> {
    let open = |page: &str| {
        // Tests open the page themselves.
        if cfg!(debug_assertions)
            && let Some(file) = std::env::var_os("ENVI_AUTHENTICATOR_SIGN_IN_FILE")
        {
            return std::fs::write(file, page).map_err(|e| e.to_string());
        }
        window.opener().open_url(page, None::<&str>).map_err(|_| "Couldn't open your browser.".to_string())
    };
    let person = app.sign_in.start(with_password, open)?;
    if person.is_some() {
        app.sync.wake();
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
    app.sync.stop(&app)?;
    app.sign_in.sign_out()
}

#[tauri::command(async)]
fn sync_begin(app: Shared) -> Result<Begin, String> {
    app.sync.begin(&app)
}

#[tauri::command(async)]
fn sync_first(app: Shared) -> Result<(), String> {
    app.sync.first(&app)
}

#[tauri::command(async)]
fn sync_joined(app: Shared) -> Result<bool, String> {
    app.sync.joined(&app)
}

#[tauri::command(async)]
fn sync_recover(app: Shared, code: String) -> Result<(), String> {
    app.sync.recover(&app, &Zeroizing::new(code))
}

#[tauri::command(async)]
fn sync_let_in(app: Shared, code: String) -> Result<(), String> {
    if app.locks() {
        confirm_person("let another device read your codes")?;
    }
    app.sync.let_in(&app, &Zeroizing::new(code))
}

#[tauri::command(async)]
fn sync_recovery_key(app: Shared) -> Result<String, String> {
    if app.locks() {
        confirm_person("make a new recovery key")?;
    }
    app.sync.new_recovery_key(&app)
}

#[tauri::command(async)]
fn sync_start_over(app: Shared) -> Result<(), String> {
    app.sync.start_over(&app)
}

#[tauri::command(async)]
fn sync_password(app: Shared) -> Result<ByPassword, String> {
    app.sync.by_password(&app)
}

#[tauri::command(async)]
fn sync_set_password(app: Shared, on: bool) -> Result<(), String> {
    if on && app.locks() {
        confirm_person("let your Envi password open your codes")?;
    }
    app.sync.set_by_password(&app, on)
}

#[tauri::command(async)]
fn copy_text(window: AppHandle, text: String) -> Result<(), String> {
    window.clipboard().write_text(text).map_err(|_| "Couldn't copy it. Try again.".into())
}

#[tauri::command(async)]
fn hide(window: AppHandle) {
    put_away(&window);
}

/// Makes the first backup and keeps it up to date from then on. False means the person closed the file window.
#[tauri::command(async)]
fn start_backup(window: AppHandle, app: Shared, password: String) -> Result<bool, String> {
    let password = Zeroizing::new(password);
    if app.accounts()?.is_empty() {
        return Err("There are no codes to back up yet.".into());
    }
    let key = BackupKey::new(&password).map_err(|e| e.to_string())?;
    if app.locks() {
        confirm_person("back up your codes")?;
    }
    let Some(file) = choose_place(&window, "Envi Authenticator.envibackup")? else { return Ok(false) };
    first_backup(&app, file, &key)?;
    changed(&window);
    Ok(true)
}

fn first_backup(app: &App, file: PathBuf, key: &BackupKey) -> Result<(), String> {
    app.backup.start(&file, key, &app.accounts()?)?;
    app.change_settings(|s| s.backup = Some(Place { file, saved_at: now() }))
}

#[tauri::command(async)]
fn stop_backup(window: AppHandle, app: Shared) -> Result<(), String> {
    app.change_settings(|s| s.backup = None)?;
    app.backup.stop()?;
    changed(&window);
    Ok(())
}

/// Writes every setup key as plain text, for moving to another app. False means the person closed the file window.
#[tauri::command(async)]
fn export(window: AppHandle, app: Shared) -> Result<bool, String> {
    if app.locks() {
        confirm_person("export your codes")?;
    }
    let accounts = app.accounts()?;
    if accounts.is_empty() {
        return Err("There are no codes to export yet.".into());
    }
    let Some(file) = choose_place(&window, "Envi Authenticator codes.txt")? else { return Ok(false) };
    let mut text = Zeroizing::new(String::new());
    for account in &accounts {
        text.push_str(&account.link());
        text.push('\n');
    }
    write_private(&file, text.as_bytes()).map_err(|e| format!("The file couldn't be saved: {e}"))?;
    Ok(true)
}

fn choose_place(window: &AppHandle, name: &str) -> Result<Option<PathBuf>, String> {
    // Tests choose the folder themselves.
    if cfg!(debug_assertions)
        && let Some(folder) = std::env::var_os("ENVI_AUTHENTICATOR_SAVE_FOLDER")
    {
        return Ok(Some(PathBuf::from(folder).join(name)));
    }
    let mut dialog = window.dialog().file().set_file_name(name);
    if let Some(main) = window.get_webview_window("main") {
        dialog = dialog.set_parent(&main);
    }
    let Some(file) = dialog.blocking_save_file() else { return Ok(None) };
    file.into_path().map(Some).map_err(|_| "That place can't be used. Choose a folder on this computer.".into())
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

/// The codes changed, so the backup should too. A slow or missing disk must not hold up the window.
fn codes_changed(window: &AppHandle) {
    changed(window);
    window.state::<Arc<App>>().sync.wake();
    back_up(window);
}

fn back_up(window: &AppHandle) {
    let window = window.clone();
    std::thread::spawn(move || {
        let app = window.state::<Arc<App>>();
        if app.update_backup().is_err() {
            let _ = window.emit("backup_failed", ());
        }
    });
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
pub mod tests {
    use super::*;
    use crate::keys::KeyStore;

    const LINK: &str = "otpauth://totp/GitHub:ada?secret=JBSWY3DPEHPK3PXP&issuer=GitHub";
    const PASSWORD: &str = "correct horse battery";

    /// The app as it starts in this folder, with its codes open.
    pub fn start(folder: &std::path::Path) -> App {
        let app = App::in_folder(folder.into(), KeyStore::Folder(folder.into()), folder.join("home")).unwrap();
        app.safe.open().unwrap();
        app
    }

    pub fn names(app: &App) -> Vec<String> {
        app.accounts().unwrap().into_iter().map(|a| a.name).collect()
    }

    fn save_drafts(app: &App) {
        for account in app.drafts().accounts() {
            app.safe.with(|v| v.add(account).map_err(|e| e.to_string())).unwrap();
        }
        app.drafts().clear();
    }

    fn read(app: &App, file: &[u8]) -> Result<Read, String> {
        app.drafts().read_file(file, &app.accounts()?, now())
    }

    fn unlock_file(app: &App, password: &str) -> Result<Read, String> {
        app.drafts().open_backup(password, &app.accounts()?, now())
    }

    #[test]
    fn codes_survive_losing_the_computer() {
        let (old, new, cloud) =
            (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let file = cloud.path().join("codes.envibackup");
        let app = start(old.path());
        app.update_backup().unwrap();
        read(&app, LINK.as_bytes()).unwrap();
        save_drafts(&app);
        first_backup(&app, file.clone(), &BackupKey::new(PASSWORD).unwrap()).unwrap();
        drop(app);

        // After a restart, a new code reaches the file without the password.
        let app = start(old.path());
        read(&app, b"otpauth://totp/Stripe:ada?secret=GEZDGNBV&issuer=Stripe").unwrap();
        save_drafts(&app);
        app.update_backup().unwrap();
        let before = app.accounts().unwrap();
        app.lock();
        app.update_backup().unwrap();
        drop((app, old));

        let app = start(new.path());
        assert!(read(&app, &std::fs::read(&file).unwrap()).unwrap().locked.is_some());
        assert!(unlock_file(&app, "wrong password").is_err());
        assert_eq!(unlock_file(&app, PASSWORD).unwrap().accounts.len(), 2);
        save_drafts(&app);
        assert_eq!(app.accounts().unwrap(), before);
        assert!(app.accounts().unwrap()[0].fits(&"https://github.com".parse().unwrap()));
        assert!(unlock_file(&app, PASSWORD).is_err(), "the file is forgotten once it was read");
    }

    #[test]
    fn an_import_says_what_it_left_out() {
        let folder = tempfile::tempdir().unwrap();
        let app = start(folder.path());
        let file = format!(
            "\u{feff}{LINK}\n{LINK}\notpauth://totp/?secret=GEZDGNBV\notpauth://hotp/a?secret=GEZDGNBV&counter=1\n"
        );
        let found = read(&app, file.as_bytes()).unwrap();
        assert_eq!(found.accounts.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["ada", "Unnamed"]);
        assert_eq!(found.notes.len(), 2, "{:?}", found.notes);
        save_drafts(&app);
        assert_eq!(read(&app, LINK.as_bytes()).err().unwrap(), "You already have this one.");
        assert!(read(&app, &[0xff, 0xfe, 0]).is_err());
        assert!(read(&app, b"hello").is_err());
    }

    /// The window's own tests use a stand-in for this side, so they can't notice a command that is missing here.
    #[test]
    fn the_window_calls_only_what_exists() {
        let window = [include_str!("../../src/api.ts"), include_str!("../../src/host.ts")].concat();
        let here = include_str!("commands.rs");
        let offered = here.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
        let mut offered: Vec<_> = offered.split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
        let mut called: Vec<_> = window
            .split("invoke")
            .skip(1)
            .filter_map(|call| call.split_once("(\"")?.1.split('"').next())
            // Only the web app has this one.
            .filter(|name| *name != "unsent")
            .collect();
        offered.sort_unstable();
        called.sort_unstable();
        assert_eq!(offered, called);
    }
}

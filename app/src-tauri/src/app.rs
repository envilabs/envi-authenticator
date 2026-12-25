//! Starts the app: the window, the tray icon, the shortcut, the automatic lock, and the answers for the browser.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use authenticator_bridge::{Address, Listener, Response, answer};
use authenticator_core::{Account, Drafts};
use serde::{Deserialize, Serialize};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::backup::{Backup, Place};
use crate::browsers::Browsers;
use crate::keys::KeyStore;
use crate::safe::{Safe, make_folder, now};
use crate::sign_in::SignIn;
use crate::sync::Sync;
use crate::update::{Updates, look_for_updates};

/// With the lock on, codes close this long after the app was last used.
const LOCK_AFTER: u64 = 5 * 60;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

pub struct App {
    pub safe: Arc<Safe>,
    pub sign_in: SignIn,
    pub sync: Sync,
    pub updates: Updates,
    pub browsers: Browsers,
    pub settings: Mutex<Settings>,
    drafts: Mutex<Drafts>,
    pub backup: Backup,
    /// The window was called up with the shortcut, so it goes away again after a copy.
    pub summoned: AtomicBool,
    pub last_used: AtomicU64,
    settings_file: PathBuf,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Ask for a fingerprint, face or password before showing codes. This guards the window. The vault itself is
    /// guarded by the key in the system's key store.
    pub lock: bool,
    /// The backup file this app keeps up to date.
    pub backup: Option<Place>,
    /// The newest version a notification was about.
    pub told_about: Option<String>,
}

impl App {
    fn start() -> Result<Self, String> {
        // Development builds can run in a folder of their own, without touching real codes, keys or browsers.
        let test = if cfg!(debug_assertions) { std::env::var_os("ENVI_AUTHENTICATOR_FOLDER") } else { None };
        let (folder, keys, home) = match test.map(PathBuf::from) {
            Some(folder) => (folder.clone(), KeyStore::Folder(folder.clone()), folder.join("home")),
            None => {
                let base = dirs::data_local_dir().ok_or("There's no home folder to keep codes in.")?;
                let home = if cfg!(target_os = "macos") {
                    dirs::config_dir()
                } else if cfg!(windows) {
                    Some(PathBuf::new())
                } else {
                    dirs::home_dir()
                };
                (base.join("envi-authenticator"), KeyStore::System, home.ok_or("There's no home folder.")?)
            }
        };
        Self::in_folder(folder, keys, home)
    }

    pub fn in_folder(folder: PathBuf, keys: KeyStore, home: PathBuf) -> Result<Self, String> {
        make_folder(&folder).map_err(|e| e.to_string())?;
        let keys = Arc::new(keys);
        let (pages, api, sync) = envi();
        let settings_file = folder.join("settings.json");
        let settings: Settings =
            std::fs::read(&settings_file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        Ok(Self {
            safe: Arc::new(Safe::new(folder.clone(), keys.clone())),
            sign_in: SignIn::new(&pages, &api, keys.clone()),
            sync: Sync::new(&sync, keys.clone()),
            updates: Updates::default(),
            browsers: Browsers::new(home, folder).map_err(|e| e.to_string())?,
            settings: Mutex::new(settings),
            drafts: Mutex::default(),
            backup: Backup::new(keys),
            summoned: AtomicBool::new(false),
            last_used: AtomicU64::new(now()),
            settings_file,
        })
    }

    pub fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut settings = self.settings.lock().expect("settings");
        let mut new = settings.clone();
        change(&mut new);
        let text = serde_json::to_vec_pretty(&new).map_err(|e| e.to_string())?;
        std::fs::write(&self.settings_file, text).map_err(|e| e.to_string())?;
        *settings = new;
        Ok(())
    }

    pub fn accounts(&self) -> Result<Vec<Account>, String> {
        let items = self.safe.with(|vault| vault.list().map_err(|e| e.to_string()))?;
        Ok(items.into_iter().map(|i| i.account).collect())
    }

    pub fn backup_place(&self) -> Option<Place> {
        self.settings.lock().expect("settings").backup.clone()
    }

    /// Writes the backup again if there is one. A locked vault is no problem: opening it tries again.
    pub fn update_backup(&self) -> Result<(), String> {
        let Some(place) = self.backup_place() else { return Ok(()) };
        let accounts = || if self.safe.is_open() { self.accounts().map(Some) } else { Ok(None) };
        if self.backup.update(&place.file, accounts)? {
            self.change_settings(|s| {
                // Only if it is still the same backup: it may have been moved or stopped meanwhile.
                if let Some(now_at) = s.backup.as_mut().filter(|b| b.file == place.file) {
                    now_at.saved_at = now();
                }
            })?;
        }
        Ok(())
    }

    pub fn locks(&self) -> bool {
        self.settings.lock().expect("settings").lock
    }

    pub fn used(&self) {
        self.last_used.store(now(), Ordering::Relaxed);
    }

    pub fn lock(&self) {
        self.safe.close();
        self.drafts().clear();
    }

    pub fn drafts(&self) -> MutexGuard<'_, Drafts> {
        self.drafts.lock().expect("no code panics while it holds the drafts")
    }
}

/// Envi's sign-in page, its API, and the sync server. Development builds can be given other addresses.
fn envi() -> (String, String, String) {
    let from = |name: &str, usual: &str| {
        let given = if cfg!(debug_assertions) { std::env::var(name).ok() } else { None };
        given.unwrap_or_else(|| usual.into())
    };
    (
        from("ENVI_AUTH_URL", "https://auth.envisecrets.com"),
        from("ENVI_AUTH_API_URL", "https://api.auth.envisecrets.com"),
        from("ENVI_AUTHENTICATOR_API_URL", "https://api.authenticator.envisecrets.com"),
    )
}

/// Command or Control, Shift and 2: the second step.
pub fn shortcut() -> Shortcut {
    let main = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
    Shortcut::new(Some(main | Modifiers::SHIFT), Code::Digit2)
}

pub fn run() {
    let state = match App::start() {
        Ok(state) => Arc::new(state),
        Err(problem) => {
            eprintln!("{problem}");
            std::process::exit(1);
        }
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle(app);
                    }
                })
                .build(),
        )
        .manage(state.clone())
        .invoke_handler(crate::commands::all())
        .setup(move |app| {
            if !state.locks() {
                // A problem here is shown by the window when it asks for the codes.
                let _ = state.safe.open();
            }
            let _ = state.browsers.refresh();
            // Another app may already own the shortcut. The tray icon still works.
            let _ = app.global_shortcut().register(shortcut());
            tray(app.handle())?;
            answer_browsers(app.handle().clone(), state.clone());
            lock_when_away(app.handle().clone(), state.clone());
            sync_when_needed(app.handle().clone(), state.clone());
            look_for_updates(app.handle().clone(), state.clone());
            std::thread::spawn(move || {
                loop {
                    // Settings shows a problem with the backup.
                    let _ = state.update_backup();
                    let _ = state.sign_in.refresh();
                    std::thread::sleep(DAY);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            let state = window.state::<Arc<App>>();
            match event {
                // Closing the window keeps the app running for the browser and the shortcut. Quit is in the tray.
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                WindowEvent::Focused(focused) => {
                    state.used();
                    if *focused {
                        state.sync.wake();
                    } else {
                        state.summoned.store(false, Ordering::Relaxed);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("the app's own settings are valid")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("open", "Open Envi Authenticator").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&open, &quit]).build()?;
    let tray = TrayIconBuilder::new();
    // On a Mac the system colours the icon to suit the menu bar.
    let tray = if cfg!(target_os = "macos") {
        tray.icon_templated(tauri::include_image!("icons/tray.png"))
    } else {
        tray.icon(tauri::include_image!("icons/32x32.png"))
    };
    tray.tooltip("Envi Authenticator")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, item| match item.id().as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit("shown", ());
    }
}

/// The shortcut brings the window up from anywhere, and puts it away again.
fn toggle(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
        put_away(app);
    } else {
        show(app);
        app.state::<Arc<App>>().summoned.store(true, Ordering::Relaxed);
    }
}

/// Hides the window and gives the keyboard back to whatever was in front before.
pub fn put_away(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.hide();
}

fn answer_browsers(app: AppHandle, state: Arc<App>) {
    std::thread::spawn(move || {
        let listener = match Address::usual().and_then(|address| Listener::open(&address)) {
            Ok(listener) => listener,
            Err(e) => return eprintln!("The browser extension can't connect: {e}"),
        };
        listener.serve(move |request| {
            if !state.safe.is_open() {
                show(&app);
                return Response::Locked;
            }
            match state.safe.with(|vault| vault.list().map_err(|e| e.to_string())) {
                Ok(items) => {
                    let response = answer(&items, request, now());
                    if matches!(response, Response::Code { .. }) {
                        state.used();
                    }
                    response
                }
                Err(_) => Response::Failed,
            }
        });
    });
}

fn sync_when_needed(app: AppHandle, state: Arc<App>) {
    std::thread::spawn(move || {
        state.sync.keep_going(|| {
            if state.sync.run(&state) {
                let _ = state.update_backup();
                let _ = app.emit("changed", ());
            }
            let _ = app.emit("synced", ());
        });
    });
}

fn lock_when_away(app: AppHandle, state: Arc<App>) {
    std::thread::spawn(move || {
        loop {
            // Wall time, because a sleeping computer should count as time away.
            std::thread::sleep(Duration::from_secs(10));
            let focused = app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false));
            let away = now().saturating_sub(state.last_used.load(Ordering::Relaxed));
            if focused && away < 60 {
                state.used();
            } else if away > LOCK_AFTER && state.locks() && state.safe.is_open() {
                state.lock();
                let _ = app.emit("changed", ());
            }
        }
    });
}

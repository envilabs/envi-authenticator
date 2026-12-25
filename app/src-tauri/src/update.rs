//! New versions of the app. It looks for one by itself, says so once, and installs it when the person presses Update.
//! Every file is signed with a key only the release workflow has, so nothing else can be installed this way.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::app::App;
use crate::safe::now;

const SOON: Duration = Duration::from_secs(10);
const OFTEN: Duration = Duration::from_secs(6 * 60 * 60);
const PATIENCE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Updates {
    shown: Mutex<Shown>,
    found: Mutex<Option<Update>>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    /// The newer version, if there is one.
    version: Option<String>,
    /// How much of it is here, from 0 to 100. Only set while it is being installed.
    percent: Option<u8>,
    checked_at: Option<u64>,
    problem: Option<&'static str>,
}

impl Updates {
    pub fn shown(&self) -> Shown {
        self.now().clone()
    }

    fn now(&self) -> MutexGuard<'_, Shown> {
        self.shown.lock().expect("updates")
    }

    fn change(&self, app: &AppHandle, change: impl FnOnce(&mut Shown)) {
        change(&mut self.now());
        let _ = app.emit("update", ());
    }

    /// Looks for a newer version. Only one that is signed with our key can be installed later.
    pub async fn check(&self, app: &AppHandle) -> Result<(), &'static str> {
        if self.now().percent.is_some() {
            return Ok(());
        }
        let found = look(app).await.map_err(|e| {
            eprintln!("Looking for a new version failed: {e}");
            "Couldn't look for a new version. Check your connection and try again."
        })?;
        let version = found.as_ref().map(|u| u.version.clone());
        *self.found.lock().expect("updates") = found;
        self.change(app, |s| *s = Shown { version, checked_at: Some(now()), ..Shown::default() });
        Ok(())
    }

    /// Downloads and installs the new version, then starts it. Only returns when that didn't work.
    pub async fn install(&self, app: &AppHandle) {
        let Some(mut update) = self.found.lock().expect("updates").clone() else { return };
        {
            // Two presses must not install it twice.
            let mut shown = self.now();
            if shown.percent.is_some() {
                return;
            }
            shown.percent = Some(0);
            shown.problem = None;
        }
        let _ = app.emit("update", ());
        // The time limit was for looking. A slow connection may take as long as it needs.
        update.timeout = None;
        let mut got = 0;
        let step = |size: usize, all: Option<u64>| {
            got += size as u64;
            let percent = all.map_or(0, |all| (got * 100 / all.max(1)).min(100) as u8);
            if self.now().percent != Some(percent) {
                self.change(app, |s| s.percent = Some(percent));
            }
        };
        match update.download_and_install(step, || {}).await {
            Ok(()) => app.restart(),
            Err(e) => {
                eprintln!("The update failed: {e}");
                self.change(app, |s| {
                    s.percent = None;
                    s.problem = Some("The update didn't finish. Try again.");
                });
            }
        }
    }
}

async fn look(app: &AppHandle) -> tauri_plugin_updater::Result<Option<Update>> {
    let mut updater = app.updater_builder().timeout(PATIENCE);
    // Tests serve their own releases.
    if cfg!(debug_assertions)
        && let Some(url) = std::env::var("ENVI_AUTHENTICATOR_UPDATES").ok().and_then(|url| url.parse().ok())
    {
        updater = updater.endpoints(vec![url])?;
    }
    updater.build()?.check().await
}

/// Looks now and then for as long as the app runs. Being offline is no problem: the next look may work.
pub fn look_for_updates(app: AppHandle, state: Arc<App>) {
    std::thread::spawn(move || {
        std::thread::sleep(SOON);
        loop {
            let _ = tauri::async_runtime::block_on(state.updates.check(&app));
            tell(&app, &state);
            if cfg!(debug_assertions) && std::env::var_os("ENVI_AUTHENTICATOR_UPDATE_NOW").is_some() {
                tauri::async_runtime::block_on(state.updates.install(&app));
            }
            std::thread::sleep(OFTEN);
        }
    });
}

/// One notification for each version, and none while the window is in front, which shows it already.
fn tell(app: &AppHandle, state: &App) {
    let Some(version) = state.updates.shown().version else { return };
    let seen = app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false));
    if state.settings.lock().expect("settings").told_about.as_ref() == Some(&version) {
        return;
    }
    if !seen {
        let _ = app
            .notification()
            .builder()
            .title(format!("Envi Authenticator {version} is here"))
            .body("Open the app and press Update.")
            .show();
    }
    let _ = state.change_settings(|s| s.told_about = Some(version));
}

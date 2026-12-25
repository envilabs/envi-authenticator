#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod backup;
mod browsers;
mod commands;
mod keys;
mod safe;
mod scan;
mod sign_in;
mod sync;
mod update;

fn main() {
    // Browsers start this same program to reach the running app. That copy only passes messages along.
    if authenticator_bridge::started_by_browser(std::env::args()) {
        if authenticator_bridge::relay().is_err() {
            std::process::exit(1);
        }
        return;
    }
    app::run();
}

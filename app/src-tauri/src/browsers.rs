//! Tells the installed browsers where the app is, so the extension can ask it for codes.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use authenticator_bridge::{CHROME_EXTENSION, FIREFOX_EXTENSION, HOST_NAME};
use serde::Serialize;
use serde_json::json;

#[derive(Clone, Copy, PartialEq)]
enum Family {
    Chrome,
    Firefox,
}
use Family::{Chrome, Firefox};

/// Name, family, the folder that shows it is installed, and the folder it looks in for apps like ours. On Windows
/// both are registry keys.
#[cfg(target_os = "macos")]
const BROWSERS: &[(&str, Family, &str, &str)] = &[
    ("Chrome", Chrome, "Google/Chrome", "Google/Chrome/NativeMessagingHosts"),
    ("Edge", Chrome, "Microsoft Edge", "Microsoft Edge/NativeMessagingHosts"),
    ("Brave", Chrome, "BraveSoftware/Brave-Browser", "BraveSoftware/Brave-Browser/NativeMessagingHosts"),
    ("Arc", Chrome, "Arc/User Data", "Arc/User Data/NativeMessagingHosts"),
    ("Vivaldi", Chrome, "Vivaldi", "Vivaldi/NativeMessagingHosts"),
    ("Chromium", Chrome, "Chromium", "Chromium/NativeMessagingHosts"),
    ("Firefox", Firefox, "Firefox", "Mozilla/NativeMessagingHosts"),
];
#[cfg(target_os = "linux")]
const BROWSERS: &[(&str, Family, &str, &str)] = &[
    ("Chrome", Chrome, ".config/google-chrome", ".config/google-chrome/NativeMessagingHosts"),
    ("Edge", Chrome, ".config/microsoft-edge", ".config/microsoft-edge/NativeMessagingHosts"),
    (
        "Brave",
        Chrome,
        ".config/BraveSoftware/Brave-Browser",
        ".config/BraveSoftware/Brave-Browser/NativeMessagingHosts",
    ),
    ("Vivaldi", Chrome, ".config/vivaldi", ".config/vivaldi/NativeMessagingHosts"),
    ("Chromium", Chrome, ".config/chromium", ".config/chromium/NativeMessagingHosts"),
    ("Firefox", Firefox, ".mozilla/firefox", ".mozilla/native-messaging-hosts"),
];
#[cfg(windows)]
const BROWSERS: &[(&str, Family, &str, &str)] = &[
    ("Chrome", Chrome, r"Software\Google\Chrome", r"Software\Google\Chrome\NativeMessagingHosts"),
    ("Edge", Chrome, r"Software\Microsoft\Edge", r"Software\Microsoft\Edge\NativeMessagingHosts"),
    (
        "Brave",
        Chrome,
        r"Software\BraveSoftware\Brave-Browser",
        r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
    ),
    ("Vivaldi", Chrome, r"Software\Vivaldi", r"Software\Vivaldi\NativeMessagingHosts"),
    ("Firefox", Firefox, r"Software\Mozilla\Mozilla Firefox", r"Software\Mozilla\NativeMessagingHosts"),
];

#[derive(Debug, PartialEq, Serialize)]
pub struct Browser {
    pub name: &'static str,
    pub connected: bool,
}

pub struct Browsers {
    /// Where the paths above start.
    pub home: PathBuf,
    /// The app's own folder. Windows browsers read our file from there.
    #[cfg_attr(unix, allow(dead_code))]
    pub folder: PathBuf,
    /// The program browsers should start.
    pub program: PathBuf,
}

impl Browsers {
    pub fn new(home: PathBuf, folder: PathBuf) -> io::Result<Self> {
        // An AppImage runs from a temporary folder, so browsers need the address of the image itself.
        let program = match std::env::var_os("APPIMAGE") {
            Some(image) => image.into(),
            None => std::env::current_exe()?,
        };
        Ok(Self { home, folder, program })
    }

    pub fn installed(&self) -> Vec<Browser> {
        BROWSERS
            .iter()
            .filter(|(_, _, installed, _)| self.exists(installed))
            .map(|(name, _, _, hosts)| Browser { name, connected: self.is_connected(hosts) })
            .collect()
    }

    pub fn connect(&self) -> io::Result<()> {
        for (_, family, installed, hosts) in BROWSERS {
            if self.exists(installed) {
                self.add(*family, hosts)?;
            }
        }
        Ok(())
    }

    pub fn disconnect(&self) -> io::Result<()> {
        BROWSERS.iter().try_for_each(|(_, _, _, hosts)| self.remove(hosts))
    }

    /// The app may have moved since it was connected, for example after an update.
    pub fn refresh(&self) -> io::Result<()> {
        for (_, family, _, hosts) in BROWSERS {
            if self.is_connected(hosts) {
                self.add(*family, hosts)?;
            }
        }
        Ok(())
    }

    fn description(&self, family: Family) -> String {
        let mut file = json!({
            "name": HOST_NAME,
            "description": "Envi Authenticator",
            "path": self.program,
            "type": "stdio",
        });
        match family {
            Chrome => file["allowed_origins"] = json!([format!("chrome-extension://{CHROME_EXTENSION}/")]),
            Firefox => file["allowed_extensions"] = json!([FIREFOX_EXTENSION]),
        }
        format!("{file:#}\n")
    }
}

#[cfg(unix)]
impl Browsers {
    fn exists(&self, installed: &str) -> bool {
        self.home.join(installed).is_dir()
    }

    fn file(&self, hosts: &str) -> PathBuf {
        self.home.join(hosts).join(format!("{HOST_NAME}.json"))
    }

    fn is_connected(&self, hosts: &str) -> bool {
        self.file(hosts).is_file()
    }

    fn add(&self, family: Family, hosts: &str) -> io::Result<()> {
        fs::create_dir_all(self.home.join(hosts))?;
        replace(&self.file(hosts), &self.description(family))
    }

    fn remove(&self, hosts: &str) -> io::Result<()> {
        gone(fs::remove_file(self.file(hosts)))
    }
}

#[cfg(windows)]
impl Browsers {
    fn root(&self) -> winreg::RegKey {
        winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
    }

    /// Tests keep their keys under a name of their own.
    fn key(&self, path: &str) -> String {
        match self.home.to_str() {
            Some("") | None => path.into(),
            Some(under) => format!(r"{under}\{path}"),
        }
    }

    fn exists(&self, installed: &str) -> bool {
        self.root().open_subkey(self.key(installed)).is_ok()
    }

    fn is_connected(&self, hosts: &str) -> bool {
        self.root().open_subkey(format!(r"{}\{HOST_NAME}", self.key(hosts))).is_ok()
    }

    fn add(&self, family: Family, hosts: &str) -> io::Result<()> {
        let file = self.folder.join(if family == Chrome { "chrome.json" } else { "firefox.json" });
        replace(&file, &self.description(family))?;
        let (key, _) = self.root().create_subkey(format!(r"{}\{HOST_NAME}", self.key(hosts)))?;
        key.set_value("", &file.as_os_str())
    }

    fn remove(&self, hosts: &str) -> io::Result<()> {
        gone(self.root().delete_subkey(format!(r"{}\{HOST_NAME}", self.key(hosts))))
    }
}

/// Writes beside the old file and swaps, so a browser never reads half a file.
fn replace(file: &Path, text: &str) -> io::Result<()> {
    let new = file.with_extension("new");
    fs::write(&new, text)?;
    fs::rename(&new, file)
}

fn gone(removed: io::Result<()>) -> io::Result<()> {
    match removed {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn connects_only_installed_browsers() {
        let dir = tempfile::tempdir().unwrap();
        let mut browsers =
            Browsers { home: dir.path().into(), folder: dir.path().into(), program: "/Applications/Envi".into() };
        assert!(browsers.installed().is_empty());

        for (name, _, installed, _) in BROWSERS {
            if ["Chrome", "Firefox"].contains(name) {
                fs::create_dir_all(dir.path().join(installed)).unwrap();
            }
        }
        let state = |b: &Browsers| b.installed().iter().map(|b| (b.name, b.connected)).collect::<Vec<_>>();
        assert_eq!(state(&browsers), [("Chrome", false), ("Firefox", false)]);

        browsers.refresh().unwrap();
        assert_eq!(state(&browsers), [("Chrome", false), ("Firefox", false)], "refresh must not connect");

        browsers.connect().unwrap();
        assert_eq!(state(&browsers), [("Chrome", true), ("Firefox", true)]);
        let read = |name: &str| {
            let hosts = BROWSERS.iter().find(|b| b.0 == name).unwrap().3;
            serde_json::from_str::<serde_json::Value>(&fs::read_to_string(browsers.file(hosts)).unwrap()).unwrap()
        };
        assert_eq!(read("Chrome")["allowed_origins"][0], format!("chrome-extension://{CHROME_EXTENSION}/"));
        assert_eq!(read("Firefox")["allowed_extensions"][0], FIREFOX_EXTENSION);

        browsers.program = "/Elsewhere/Envi".into();
        browsers.refresh().unwrap();
        let chrome = BROWSERS.iter().find(|b| b.0 == "Chrome").unwrap().3;
        assert!(fs::read_to_string(browsers.file(chrome)).unwrap().contains("/Elsewhere/Envi"));

        browsers.disconnect().unwrap();
        browsers.disconnect().unwrap();
        assert_eq!(state(&browsers), [("Chrome", false), ("Firefox", false)]);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn connects_through_the_registry() {
        let dir = tempfile::tempdir().unwrap();
        let under = format!(r"Software\EnviAuthenticatorTest{}", std::process::id());
        let browsers =
            Browsers { home: under.clone().into(), folder: dir.path().into(), program: r"C:\Envi\envi.exe".into() };
        browsers.root().create_subkey(browsers.key(r"Software\Google\Chrome")).unwrap();
        assert_eq!(browsers.installed(), [Browser { name: "Chrome", connected: false }]);
        browsers.connect().unwrap();
        assert_eq!(browsers.installed(), [Browser { name: "Chrome", connected: true }]);
        assert!(dir.path().join("chrome.json").is_file());
        browsers.disconnect().unwrap();
        assert_eq!(browsers.installed(), [Browser { name: "Chrome", connected: false }]);
        browsers.root().delete_subkey_all(under).unwrap();
    }
}

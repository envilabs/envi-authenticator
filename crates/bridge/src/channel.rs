use std::io;
use std::path::PathBuf;

use interprocess::local_socket::{GenericFilePath, ListenerOptions, Name, Stream, prelude::*};

use crate::message::{Request, Response, read_message, write_message};

/// Where the app listens: a socket file on Mac and Linux, a named pipe on Windows.
#[derive(Clone, Debug)]
pub struct Address(PathBuf);

impl Address {
    pub fn usual() -> io::Result<Self> {
        if let Some(path) = std::env::var_os("ENVI_AUTHENTICATOR_CHANNEL") {
            return Ok(Self(path.into()));
        }
        #[cfg(windows)]
        {
            let user = std::env::var("USERNAME").map_err(io::Error::other)?;
            Ok(Self(format!(r"\\.\pipe\envi-authenticator-{user}").into()))
        }
        #[cfg(unix)]
        {
            let folder = dirs::data_local_dir().ok_or_else(|| io::Error::other("no home folder"))?;
            Ok(Self(folder.join("envi-authenticator/channel/app.sock")))
        }
    }

    pub fn at(path: impl Into<PathBuf>) -> Self {
        Self(path.into())
    }

    fn name(&self) -> io::Result<Name<'_>> {
        self.0.as_path().to_fs_name::<GenericFilePath>()
    }
}

/// The app's end of the channel.
pub struct Listener(interprocess::local_socket::Listener);

impl Listener {
    /// Starts listening. Fails if the app is already running.
    pub fn open(address: &Address) -> io::Result<Self> {
        #[cfg(unix)]
        prepare_folder(address)?;
        Ok(Self(ListenerOptions::new().name(address.name()?).create_sync()?))
    }

    /// Answers requests until the program ends. Each one gets its own thread, so a stuck bridge blocks nobody.
    pub fn serve(self, answer: impl Fn(&Request) -> Response + Send + Sync + 'static) {
        let answer = std::sync::Arc::new(answer);
        for connection in self.0.incoming() {
            // A failed connection affects only the bridge that made it. The pause stops a repeating error from
            // using the whole processor.
            let Ok(mut stream) = connection else {
                std::thread::sleep(std::time::Duration::from_millis(50));
                continue;
            };
            let answer = answer.clone();
            std::thread::spawn(move || {
                while let Ok(Some(request)) = read_message(&mut stream) {
                    if write_message(&mut stream, &answer(&request)).is_err() {
                        break;
                    }
                }
            });
        }
    }
}

/// Asks the app for a code.
pub fn ask(address: &Address, request: &Request) -> Response {
    let Ok(mut stream) = address.name().and_then(Stream::connect) else { return Response::NotRunning };
    write_message(&mut stream, request)
        .and_then(|()| read_message(&mut stream))
        .ok()
        .flatten()
        .unwrap_or(Response::Failed)
}

/// Makes a folder only this user can open, which keeps everyone else from the socket inside, and clears a socket
/// left behind by a crash.
#[cfg(unix)]
fn prepare_folder(address: &Address) -> io::Result<()> {
    use std::fs;
    use std::os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt};

    let folder = address.0.parent().ok_or_else(|| io::Error::other("the channel needs a folder"))?;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder)?;
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;

    if fs::symlink_metadata(&address.0).is_ok_and(|m| m.file_type().is_socket()) {
        if Stream::connect(address.name()?).is_ok() {
            return Err(io::Error::new(io::ErrorKind::AddrInUse, "the app is already running"));
        }
        fs::remove_file(&address.0)?;
    }
    Ok(())
}

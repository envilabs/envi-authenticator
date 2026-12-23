use std::io;

use crate::channel::{Address, ask};
use crate::message::{Request, read_message, write_message};

/// The name the extension calls the app by.
pub const HOST_NAME: &str = "com.envisecrets.authenticator";
/// The extension's id in Chrome and its relatives. It comes from the key in the extension's manifest.
pub const CHROME_EXTENSION: &str = "nkeeigkkdpidhopnnmemefchlchllong";
pub const FIREFOX_EXTENSION: &str = "authenticator@envisecrets.com";

/// A browser says which extension is calling when it starts the program. Nobody else does.
pub fn started_by_browser(args: impl IntoIterator<Item = String>) -> bool {
    let origin = format!("chrome-extension://{CHROME_EXTENSION}/");
    args.into_iter().skip(1).any(|arg| arg == origin || arg == FIREFOX_EXTENSION)
}

/// Passes requests from the browser to the running app, and answers back. It holds nothing and decides nothing.
pub fn relay() -> io::Result<()> {
    let address = Address::usual()?;
    let (mut input, mut output) = (io::stdin().lock(), io::stdout().lock());
    while let Some(request) = read_message::<Request>(&mut input)? {
        write_message(&mut output, &ask(&address, &request))?;
    }
    Ok(())
}

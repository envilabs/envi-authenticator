//! The path between the browser and the app. The browser starts the app's program a second time, as a bridge, and talks to it over standard
//! input and output. The bridge passes each request to the running app through a channel only this user can open.

mod answer;
mod channel;
mod message;
mod relay;

pub use answer::answer;
pub use channel::{Address, Listener, ask};
pub use message::{Match, Request, Response, read_message, write_message};
pub use relay::{CHROME_EXTENSION, FIREFOX_EXTENSION, HOST_NAME, relay, started_by_browser};

//! The path between the browser and the app. The browser starts the bridge program and talks to it over standard
//! input and output. The bridge passes each request to the running app through a channel only this user can open.

mod answer;
mod channel;
mod message;

pub use answer::answer;
pub use channel::{Address, Listener, ask};
pub use message::{Match, Request, Response, read_message, write_message};

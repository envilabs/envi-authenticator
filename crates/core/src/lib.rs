//! Everything that touches a setup key lives in this crate: making codes, reading setup links, matching sites
//! and the encrypted vault. Other parts of the app get finished codes, never keys.

mod account;
mod backup;
mod code;
mod import;
mod known;
mod site;
mod vault;

pub use account::{Account, LinkError};
pub use backup::{BackupError, BackupKey, is_backup, same_backup};
pub use code::{Algorithm, Code, SetupKey};
pub use import::{Import, ImportError, import, setup_links};
pub use known::usual_site;
pub use site::Site;
pub use vault::{Id, Item, Vault, VaultError, VaultKey};

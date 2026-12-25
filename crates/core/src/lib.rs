//! Everything that touches a setup key lives in this crate: making codes, reading setup links, matching sites
//! and the encrypted vault. Other parts of the app get finished codes, never keys.

mod account;
mod backup;
mod code;
mod drafts;
mod foreign;
mod import;
mod known;
mod qr;
mod site;
mod sync;
mod unlock;
mod vault;

pub use account::{Account, LinkError};
pub use backup::{BackupError, BackupKey, is_backup, same_backup};
pub use code::{Algorithm, Code, SetupKey};
pub use drafts::{Details, Drafts, Read, Shown};
pub use import::{Import, ImportError, import, setup_links};
pub use known::usual_site;
pub use qr::read_qr;
pub use site::Site;
pub use sync::{Join, SyncKey};
pub use unlock::{PasswordKeys, SignInKey};
pub use vault::{Change, Id, Incoming, Item, Received, Vault, VaultError, VaultKey, now};

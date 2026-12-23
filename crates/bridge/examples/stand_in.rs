//! Stands in for the app while testing the extension. It holds made-up accounts in memory of a throwaway vault.
//! Usage: stand_in <site> <setup link> [<site> <setup link> ...]

use std::time::{SystemTime, UNIX_EPOCH};

use authenticator_bridge::{Address, Listener, answer};
use authenticator_core::{Account, Site, Vault, VaultKey};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let folder = tempfile::tempdir()?;
    let vault = Vault::open(&folder.path().join("vault.db"), &VaultKey::random())?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    for [site, link] in args.as_chunks::<2>().0 {
        let mut account = Account::from_link(link)?;
        account.sites = vec![Site::new(site).ok_or("not a site")?];
        vault.add(&account)?;
    }
    let items = vault.list()?;
    let listener = Listener::open(&Address::usual()?)?;
    println!("ready");
    listener.serve(move |request| {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default();
        answer(&items, request, now)
    });
    Ok(())
}

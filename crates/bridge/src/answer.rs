use authenticator_core::Item;
use url::Url;

use crate::message::{Match, Request, Response};

/// Decides what a page may have. A code leaves only when exactly one account fits, or when the person picked one
/// that fits.
pub fn answer(items: &[Item], request: &Request, now: u64) -> Response {
    let Ok(page) = Url::parse(&request.page) else { return Response::NoMatch };
    let mut fitting: Vec<&Item> = items.iter().filter(|i| i.account.fits(&page)).collect();
    if let Some(picked) = &request.account {
        fitting.retain(|i| i.id.to_string() == *picked);
    }
    match fitting.as_slice() {
        [] => Response::NoMatch,
        [only] => {
            let code = only.account.code(now);
            Response::Code { digits: code.digits, seconds_left: code.seconds_left }
        }
        several => Response::Choose {
            accounts: several
                .iter()
                .map(|i| Match { id: i.id.to_string(), issuer: i.account.issuer.clone(), name: i.account.name.clone() })
                .collect(),
        },
    }
}

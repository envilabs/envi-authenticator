use serde::{Deserialize, Serialize};
use url::{Host, Url};

/// A site an account may fill codes on, such as `github.com`. It also covers names under it, like
/// `login.github.com`, and nothing else.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Site(String);

impl Site {
    /// Reads what a person typed: `github.com` or a whole address. Refuses names many people share, like `co.uk`
    /// or `github.io`, because saving one would match sites run by strangers.
    pub fn new(text: &str) -> Option<Self> {
        let text = text.trim();
        let address = if text.contains("://") { text.to_string() } else { format!("https://{text}") };
        match Url::parse(&address).ok()?.host()? {
            Host::Domain("localhost") => Some(Self("localhost".into())),
            Host::Domain(name) => {
                let name = name.trim_end_matches('.');
                psl::domain_str(name).filter(|_| known_ending(name)).map(|_| Self(name.into()))
            }
            address => Some(Self(address.to_string())),
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Compares by whole parts, so `github.com` covers `login.github.com` but not `notgithub.com` or
    /// `github.com.evil.site`. Pages without encryption are refused, except on this computer.
    pub fn covers(&self, page: &Url) -> bool {
        let Some(host) = page.host_str().map(|h| h.trim_end_matches('.')) else { return false };
        let local = host == "localhost" || host == "127.0.0.1" || host == "[::1]";
        if page.scheme() != "https" && !(page.scheme() == "http" && local) {
            return false;
        }
        if host == self.0 {
            return true;
        }
        matches!(page.host(), Some(Host::Domain(_)))
            && Url::parse(&format!("https://{}", self.0)).is_ok_and(|u| matches!(u.host(), Some(Host::Domain(_))))
            && host.strip_suffix(&self.0).is_some_and(|rest| rest.ends_with('.'))
    }
}

fn known_ending(name: &str) -> bool {
    psl::suffix(name.as_bytes()).is_some_and(|s| s.is_known())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn covers(site: &str, page: &str) -> bool {
        Site::new(site).unwrap().covers(&Url::parse(page).unwrap())
    }

    #[test]
    fn covers_the_site_and_names_under_it() {
        assert!(covers("github.com", "https://github.com/sessions/two-factor"));
        assert!(covers("github.com", "https://login.github.com"));
        assert!(covers("https://GitHub.com/login", "https://github.com."));
        assert!(covers("login.example.co.uk", "https://login.example.co.uk"));
        assert!(covers("bücher.de", "https://xn--bcher-kva.de"));
        assert!(covers("localhost", "http://localhost:3000"));
        assert!(covers("127.0.0.1", "http://127.0.0.1:8080"));
    }

    #[test]
    fn refuses_lookalikes() {
        for page in [
            "https://notgithub.com",
            "https://github.com.evil.site",
            "https://github.co",
            "https://evil.site/github.com",
            "https://github.com@evil.site",
            "https://evil.site?github.com",
            "https://gıthub.com",
            "http://github.com",
            "ftp://github.com",
            "file:///github.com",
            "about:blank",
        ] {
            assert!(!covers("github.com", page), "{page}");
        }
        assert!(!covers("login.example.com", "https://example.com"));
        assert!(!covers("1.2.3.4", "https://9.1.2.3.4.example.com"));
    }

    #[test]
    fn refuses_names_strangers_share() {
        for shared in ["com", "co.uk", "github.io", "", "  ", "not a site", "printer"] {
            assert!(Site::new(shared).is_none(), "{shared:?}");
        }
        assert!(Site::new("ada.github.io").is_some());
        assert!(!covers("ada.github.io", "https://eve.github.io"));
    }
}

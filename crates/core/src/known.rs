use crate::site::Site;

/// Where people sign in to the services that most often use codes. A setup link names the service but not its
/// address, so this saves typing it.
const SITES: &[(&str, &str)] = &[
    ("1password", "1password.com"),
    ("adobe", "adobe.com"),
    ("amazon", "amazon.com"),
    ("amazon web services", "signin.aws.amazon.com"),
    ("anthropic", "anthropic.com"),
    ("apple", "apple.com"),
    ("atlassian", "atlassian.com"),
    ("aws", "signin.aws.amazon.com"),
    ("binance", "binance.com"),
    ("bitbucket", "bitbucket.org"),
    ("bitwarden", "bitwarden.com"),
    ("cloudflare", "cloudflare.com"),
    ("coinbase", "coinbase.com"),
    ("digitalocean", "digitalocean.com"),
    ("discord", "discord.com"),
    ("docker", "docker.com"),
    ("dropbox", "dropbox.com"),
    ("epic games", "epicgames.com"),
    ("facebook", "facebook.com"),
    ("figma", "figma.com"),
    ("github", "github.com"),
    ("gitlab", "gitlab.com"),
    ("gitlab.com", "gitlab.com"),
    ("godaddy", "godaddy.com"),
    ("google", "accounts.google.com"),
    ("heroku", "heroku.com"),
    ("hetzner", "hetzner.com"),
    ("instagram", "instagram.com"),
    ("kraken", "kraken.com"),
    ("linear", "linear.app"),
    ("linkedin", "linkedin.com"),
    ("microsoft", "login.microsoftonline.com"),
    ("mongodb", "mongodb.com"),
    ("namecheap", "namecheap.com"),
    ("neon", "neon.tech"),
    ("netlify", "netlify.com"),
    ("notion", "notion.so"),
    ("npm", "npmjs.com"),
    ("npmjs", "npmjs.com"),
    ("openai", "openai.com"),
    ("ovhcloud", "ovhcloud.com"),
    ("paypal", "paypal.com"),
    ("porkbun", "porkbun.com"),
    ("proton", "proton.me"),
    ("pypi", "pypi.org"),
    ("railway", "railway.com"),
    ("reddit", "reddit.com"),
    ("render", "render.com"),
    ("rubygems", "rubygems.org"),
    ("sentry", "sentry.io"),
    ("shopify", "shopify.com"),
    ("slack", "slack.com"),
    ("stripe", "stripe.com"),
    ("supabase", "supabase.com"),
    ("tailscale", "tailscale.com"),
    ("tiktok", "tiktok.com"),
    ("twitch", "twitch.tv"),
    ("twitter", "x.com"),
    ("vercel", "vercel.com"),
    ("wordpress.com", "wordpress.com"),
    ("x", "x.com"),
    ("zoom", "zoom.us"),
];

/// A first guess at the site for a service, for the person to check. Never used without showing it.
pub fn usual_site(issuer: &str) -> Option<Site> {
    let name = issuer.trim().to_lowercase();
    match SITES.iter().find(|(service, _)| *service == name) {
        Some((_, site)) => Site::new(site),
        None if name.contains('.') => Site::new(&name),
        None => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_site_in_the_list_is_usable() {
        for (service, site) in SITES {
            assert_eq!(usual_site(service).as_ref().map(Site::as_str), Some(*site));
        }
    }

    #[test]
    fn guesses_nothing_it_does_not_know() {
        assert_eq!(usual_site("example.com").as_ref().map(Site::as_str), Some("example.com"));
        assert_eq!(usual_site("My Bank"), None);
        assert_eq!(usual_site(""), None);
        assert_eq!(usual_site("co.uk"), None);
    }
}

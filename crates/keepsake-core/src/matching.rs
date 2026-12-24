use url::{Host, Url};

#[must_use]
pub fn is_same_site(saved: &str, page: &str) -> bool {
    let (Some(saved), Ok(page)) = (parse_saved(saved), Url::parse(page)) else {
        return false;
    };
    let is_scheme_allowed = match page.scheme() {
        "https" => true,
        "http" => saved.scheme() == "http",
        _ => false,
    };
    is_scheme_allowed && is_same_port(&saved, &page) && is_same_host(&saved, &page)
}

fn parse_saved(saved: &str) -> Option<Url> {
    let saved = saved.trim();
    if saved.contains("://") {
        Url::parse(saved).ok()
    } else {
        Url::parse(&format!("https://{saved}")).ok()
    }
}

fn is_same_port(saved: &Url, page: &Url) -> bool {
    match saved.port() {
        Some(port) => page.port_or_known_default() == Some(port),
        None => page.port().is_none(),
    }
}

const SHARED_SUFFIXES: &[&str] = &[
    "ac.uk",
    "amazonaws.com",
    "appspot.com",
    "azurewebsites.net",
    "blogspot.com",
    "cloudfront.net",
    "co.in",
    "co.jp",
    "co.kr",
    "co.nz",
    "co.uk",
    "co.za",
    "com.au",
    "com.br",
    "com.cn",
    "com.hk",
    "com.mx",
    "com.sg",
    "com.tw",
    "duckdns.org",
    "firebaseapp.com",
    "fly.dev",
    "github.io",
    "gitlab.io",
    "gov.uk",
    "herokuapp.com",
    "net.au",
    "netlify.app",
    "ngrok-free.app",
    "ngrok.io",
    "notion.site",
    "onrender.com",
    "org.au",
    "org.uk",
    "pages.dev",
    "railway.app",
    "s3.amazonaws.com",
    "trycloudflare.com",
    "tumblr.com",
    "vercel.app",
    "web.app",
    "wordpress.com",
    "workers.dev",
];

fn normalize_domain(domain: &str) -> &str {
    domain.trim_end_matches('.')
}

fn allows_subdomains(saved: &str) -> bool {
    saved.contains('.') && !SHARED_SUFFIXES.contains(&saved)
}

fn is_same_host(saved: &Url, page: &Url) -> bool {
    match (saved.host(), page.host()) {
        (Some(Host::Domain(saved)), Some(Host::Domain(page))) => {
            let page = normalize_domain(page);
            let saved = normalize_domain(saved);
            let saved = saved.strip_prefix("www.").unwrap_or(saved);
            if saved.is_empty() || page.is_empty() {
                return false;
            }
            page == saved
                || (allows_subdomains(saved)
                    && page
                        .strip_suffix(saved)
                        .is_some_and(|subdomain| subdomain.ends_with('.')))
        }
        (saved, page) => saved.is_some() && saved == page,
    }
}

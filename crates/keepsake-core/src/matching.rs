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
    "ac.at",
    "ac.in",
    "ac.jp",
    "ac.kr",
    "ac.uk",
    "amazonaws.com",
    "appspot.com",
    "azurecontainerapps.io",
    "azurestaticapps.net",
    "azurewebsites.net",
    "b-cdn.net",
    "backblazeb2.com",
    "bitbucket.io",
    "blogspot.com",
    "cloudapp.azure.com",
    "cloudfront.net",
    "co.at",
    "co.id",
    "co.il",
    "co.in",
    "co.jp",
    "co.ke",
    "co.kr",
    "co.nz",
    "co.th",
    "co.uk",
    "co.za",
    "codeberg.page",
    "com.ar",
    "com.au",
    "com.br",
    "com.cl",
    "com.cn",
    "com.co",
    "com.eg",
    "com.es",
    "com.gr",
    "com.hk",
    "com.mx",
    "com.my",
    "com.ng",
    "com.pe",
    "com.ph",
    "com.pl",
    "com.pt",
    "com.sa",
    "com.sg",
    "com.tr",
    "com.tw",
    "com.ua",
    "com.uy",
    "com.ve",
    "com.vn",
    "deno.dev",
    "duckdns.org",
    "ed.jp",
    "edgecompute.app",
    "edu.au",
    "edu.br",
    "edu.cn",
    "edu.hk",
    "edu.sg",
    "edu.tw",
    "elb.amazonaws.com",
    "fastly.net",
    "firebaseapp.com",
    "fly.dev",
    "github.dev",
    "github.io",
    "gitlab.io",
    "glitch.me",
    "go.jp",
    "go.kr",
    "googleapis.com",
    "gov.au",
    "gov.br",
    "gov.cn",
    "gov.hk",
    "gov.in",
    "gov.sg",
    "gov.tw",
    "gov.uk",
    "govt.nz",
    "gr.jp",
    "gv.at",
    "herokuapp.com",
    "home.arpa",
    "itch.io",
    "koyeb.app",
    "localdomain",
    "ltd.uk",
    "me.uk",
    "myshopify.com",
    "ne.jp",
    "ne.kr",
    "neocities.org",
    "net.au",
    "net.br",
    "net.cn",
    "net.nz",
    "net.uk",
    "netlify.app",
    "ngrok-free.app",
    "ngrok.app",
    "ngrok.io",
    "nom.es",
    "notion.site",
    "nsupdate.info",
    "ondigitalocean.app",
    "onrender.com",
    "or.at",
    "or.jp",
    "or.kr",
    "org.au",
    "org.br",
    "org.cn",
    "org.es",
    "org.hk",
    "org.nz",
    "org.pt",
    "org.sg",
    "org.tw",
    "org.uk",
    "pages.dev",
    "plc.uk",
    "pythonanywhere.com",
    "r2.dev",
    "re.kr",
    "repl.co",
    "replit.app",
    "railway.app",
    "run.app",
    "s3.amazonaws.com",
    "sourceforge.io",
    "squarespace.com",
    "supabase.co",
    "surge.sh",
    "tailscale.net",
    "trycloudflare.com",
    "ts.net",
    "tumblr.com",
    "up.railway.app",
    "val.run",
    "vercel.app",
    "vercel.sh",
    "web.app",
    "wixsite.com",
    "wordpress.com",
    "workers.dev",
    "x10host.com",
    "zeabur.app",
];

fn normalize_domain(domain: &str) -> &str {
    domain.trim_end_matches('.')
}

fn is_regional_cloud_suffix(domain: &str) -> bool {
    let Some(prefix) = domain.strip_suffix(".amazonaws.com") else {
        return false;
    };
    let mut parts = prefix.split('.');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("s3" | "s3-website" | "execute-api" | "compute" | "elb"), Some(region), None) => {
            !region.is_empty()
        }
        (Some(service), Some(region), None) => service.starts_with("s3-") && !region.is_empty(),
        _ => false,
    }
}

#[must_use]
pub fn is_public_suffix(host: &str) -> bool {
    let normalized = normalize_domain(host).to_ascii_lowercase();
    if normalized.is_empty() || !normalized.contains('.') {
        return true;
    }
    SHARED_SUFFIXES.contains(&normalized.as_str()) || is_regional_cloud_suffix(&normalized)
}

fn allows_subdomains(saved: &str) -> bool {
    !is_public_suffix(saved)
}

fn is_same_host(saved: &Url, page: &Url) -> bool {
    match (saved.host(), page.host()) {
        (Some(Host::Domain(saved)), Some(Host::Domain(page))) => {
            let page = normalize_domain(page);
            let saved = normalize_domain(saved);
            let saved = saved
                .strip_prefix("www.")
                .filter(|rest| allows_subdomains(rest))
                .unwrap_or(saved);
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

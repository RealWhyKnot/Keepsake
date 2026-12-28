use psl::Psl;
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

const LOCAL_SHARED_SUFFIXES: &[&str] = &["home.arpa", "localdomain"];

fn normalize_domain(domain: &str) -> &str {
    domain.trim_end_matches('.')
}

#[must_use]
pub fn is_public_suffix(host: &str) -> bool {
    let trimmed = normalize_domain(host).trim();
    if trimmed.is_empty() || !trimmed.contains('.') {
        return true;
    }
    let ascii = match Host::parse(trimmed) {
        Ok(Host::Domain(domain)) => normalize_domain(&domain).to_ascii_lowercase(),
        Ok(Host::Ipv4(_) | Host::Ipv6(_)) => return false,
        Err(_) => trimmed.to_ascii_lowercase(),
    };
    if ascii.is_empty() || !ascii.contains('.') {
        return true;
    }
    if LOCAL_SHARED_SUFFIXES.contains(&ascii.as_str()) {
        return true;
    }
    if psl::List
        .suffix(ascii.as_bytes())
        .is_some_and(|suffix| suffix.as_bytes() == ascii.as_bytes())
    {
        return true;
    }
    let wildcard_probe = format!("psl-wildcard-probe.{ascii}");
    psl::List
        .suffix(wildcard_probe.as_bytes())
        .is_some_and(|suffix| suffix.as_bytes() == wildcard_probe.as_bytes())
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

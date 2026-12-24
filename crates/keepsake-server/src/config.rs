use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;

use axum::http::HeaderName;

const DEFAULT_LISTEN: &str = "127.0.0.1:8787";
const DEFAULT_DATA_DIR: &str = "data";

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("KEEPSAKE_LISTEN must be an address and port such as 127.0.0.1:8787")]
    BadListen(#[source] std::net::AddrParseError),
    #[error(
        "KEEPSAKE_LISTEN is reachable from other machines. Put an HTTPS proxy in front and set KEEPSAKE_BEHIND_HTTPS=true"
    )]
    ExposedWithoutHttps,
    #[error("KEEPSAKE_CLIENT_IP_HEADER isn't a valid header name")]
    BadClientIpHeader(#[source] axum::http::header::InvalidHeaderName),
    #[error("KEEPSAKE_TRUSTED_PROXIES contains an invalid IP address")]
    BadTrustedProxy(#[source] std::net::AddrParseError),
    #[error("KEEPSAKE_CLIENT_IP_HEADER requires KEEPSAKE_TRUSTED_PROXIES to list your proxy IPs")]
    UntrustedClientIpHeader,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub data_dir: PathBuf,
    pub listen: SocketAddr,
    pub client_ip_header: Option<HeaderName>,
    pub trusted_proxies: Vec<IpAddr>,
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let listen: SocketAddr = lookup("KEEPSAKE_LISTEN")
            .as_deref()
            .unwrap_or(DEFAULT_LISTEN)
            .parse()
            .map_err(ConfigError::BadListen)?;
        let is_behind_https = lookup("KEEPSAKE_BEHIND_HTTPS").as_deref() == Some("true");
        if !listen.ip().is_loopback() && !is_behind_https {
            return Err(ConfigError::ExposedWithoutHttps);
        }
        let client_ip_header = lookup("KEEPSAKE_CLIENT_IP_HEADER")
            .filter(|name| !name.trim().is_empty())
            .map(|name| name.parse().map_err(ConfigError::BadClientIpHeader))
            .transpose()?;
        let trusted_proxies = parse_trusted_proxies(lookup("KEEPSAKE_TRUSTED_PROXIES").as_deref())?;
        if client_ip_header.is_some() && trusted_proxies.is_empty() {
            return Err(ConfigError::UntrustedClientIpHeader);
        }
        let data_dir = lookup("KEEPSAKE_DATA_DIR").unwrap_or_else(|| DEFAULT_DATA_DIR.to_owned());
        Ok(Self {
            data_dir: data_dir.into(),
            listen,
            client_ip_header,
            trusted_proxies,
        })
    }

    #[must_use]
    pub(crate) fn trusts_proxy(&self, peer: IpAddr) -> bool {
        let peer = peer.to_canonical();
        self.trusted_proxies.contains(&peer)
    }
}

fn parse_trusted_proxies(value: Option<&str>) -> Result<Vec<IpAddr>, ConfigError> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    value
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(|item| {
            item.parse::<IpAddr>()
                .map(|ip| ip.to_canonical())
                .map_err(ConfigError::BadTrustedProxy)
        })
        .collect()
}

use std::io::Write;

use anyhow::{Context, bail};
use keepsake_server::{Config, Server};

const USAGE: &str =
    "usage: keepsake-server [serve | invite | revoke-invites | sign-out <username>]";

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .with_ansi(false)
        .with_writer(std::io::stderr)
        .log_internal_errors(false)
        .init();
    let config = Config::from_env().context("reading the KEEPSAKE_ settings")?;
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = arguments.iter().map(String::as_str).collect();
    match words.as_slice() {
        [] | ["serve"] => Server::open(config)?.run().await,
        ["invite"] => {
            let code = Server::open(config)?.create_invite().await?;
            writeln!(std::io::stdout().lock(), "{code}").context("printing the invite code")
        }
        ["revoke-invites"] => {
            let count = Server::open(config)?.revoke_invites().await?;
            writeln!(std::io::stdout().lock(), "Revoked {count} unused invites.")
                .context("printing the result")
        }
        ["sign-out", username] => {
            let count = Server::open(config)?.sign_out_everywhere(username).await?;
            writeln!(std::io::stdout().lock(), "Signed out {count} devices.")
                .context("printing the result")
        }
        _ => bail!(USAGE),
    }
}

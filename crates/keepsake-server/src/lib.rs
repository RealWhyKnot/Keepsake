mod accounts;
mod attachments;
mod backup;
mod clock;
mod config;
mod db;
mod error;
mod http;
mod limits;
mod sharing;
mod vaults;
mod webdav;

use std::sync::Arc;

use anyhow::Context;
use axum::Router;
use tokio::sync::{Semaphore, watch};

use crate::accounts::{Nonces, PendingLogins, PendingPasswordChanges, SignInSetup};
use crate::attachments::AttachmentLock;
pub use crate::clock::Clock;
pub use crate::config::Config;
use crate::limits::Limits;
use crate::webdav::KeePassLock;

const MAX_IN_FLIGHT_REQUESTS: usize = 128;

pub(crate) struct App {
    config: Config,
    clock: Clock,
    db: db::Db,
    sign_in: SignInSetup,
    pending_logins: PendingLogins,
    pending_password_changes: PendingPasswordChanges,
    nonces: Nonces,
    attachment_lock: AttachmentLock,
    keepass_lock: KeePassLock,
    limits: Limits,
    in_flight: Arc<Semaphore>,
}

pub struct Server(Arc<App>);

impl Server {
    pub fn open(config: Config) -> anyhow::Result<Self> {
        Self::open_with_clock(config, Clock::system())
    }

    pub fn open_with_clock(config: Config, clock: Clock) -> anyhow::Result<Self> {
        db::prepare_folder(&config.data_dir).context("creating the data folder")?;
        let mut connection = db::connect(&config.data_dir).context("opening the database")?;
        let sign_in = SignInSetup::load(&mut connection).context("loading the sign-in keys")?;
        Ok(Self(Arc::new(App {
            config,
            clock,
            db: db::Db::new(connection),
            sign_in,
            pending_logins: PendingLogins::default(),
            pending_password_changes: PendingPasswordChanges::default(),
            nonces: Nonces::default(),
            attachment_lock: AttachmentLock::default(),
            keepass_lock: KeePassLock::default(),
            limits: Limits::default(),
            in_flight: Arc::new(Semaphore::new(MAX_IN_FLIGHT_REQUESTS)),
        })))
    }

    pub fn router(&self) -> Router {
        http::router(Arc::clone(&self.0))
    }

    pub async fn create_invite(&self) -> anyhow::Result<String> {
        let now_ms = self.0.clock.now_ms();
        self.0
            .db
            .call(move |connection| accounts::create_invite(connection, now_ms))
            .await
            .context("saving the invite")
    }

    pub async fn revoke_invites(&self) -> anyhow::Result<usize> {
        self.0
            .db
            .call(|connection| accounts::revoke_all_invites(connection))
            .await
            .context("revoking unused invites")
    }

    pub async fn sign_out_everywhere(&self, username: &str) -> anyhow::Result<usize> {
        let username = username.to_ascii_lowercase();
        self.0
            .db
            .call(move |connection| accounts::sign_out_everywhere(connection, &username))
            .await
            .context("signing out devices")
    }

    pub async fn run(self) -> anyhow::Result<()> {
        let listener = tokio::net::TcpListener::bind(self.0.config.listen)
            .await
            .with_context(|| format!("listening on {}", self.0.config.listen))?;
        let address = listener.local_addr().context("reading the address")?;
        tracing::info!(%address, "keepsake server started");
        let stop = watch::Sender::new(false);
        let backups = tokio::spawn(backup::keep_daily(Arc::clone(&self.0), stop.subscribe()));
        let service = self
            .router()
            .into_make_service_with_connect_info::<std::net::SocketAddr>();
        axum::serve(listener, service)
            .with_graceful_shutdown(stop_requested())
            .await
            .context("serving requests")?;
        stop.send_replace(true);
        backups.await.context("stopping the backup task")?;
        tracing::info!("keepsake server stopped");
        Ok(())
    }
}

async fn stop_requested() {
    let interrupted = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::warn!(%error, "couldn't listen for Ctrl+C");
            std::future::pending::<()>().await;
        }
    };
    #[cfg(unix)]
    let terminated = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => {
                tracing::warn!(%error, "couldn't listen for SIGTERM");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let terminated = std::future::pending::<()>();
    tokio::select! {
        () = interrupted => {}
        () = terminated => {}
    }
}

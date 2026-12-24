use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

use crate::App;
use crate::accounts::{prune_expired_invites, prune_expired_nonces};
use crate::db::{DbError, prepare_folder, restrict_file};

const CHECK_EVERY: Duration = Duration::from_secs(3600);
const DAY_MS: u64 = 86_400_000;
const KEPT_BACKUPS: usize = 14;
const PREFIX: &str = "keepsake-day-";
const SUFFIX: &str = ".db";

#[derive(Debug, thiserror::Error)]
enum BackupError {
    #[error(transparent)]
    Db(#[from] DbError),
    #[error("the backup folder couldn't be used: {0}")]
    File(#[from] std::io::Error),
}

pub(crate) async fn keep_daily(app: Arc<App>, mut stop: watch::Receiver<bool>) {
    let mut every = tokio::time::interval(CHECK_EVERY);
    every.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            biased;
            _ = stop.wait_for(|is_stopping| *is_stopping) => return,
            _ = every.tick() => {}
        }
        let folder = app.config.data_dir.join("backups");
        let now_ms = app.clock.now_ms();
        let day = now_ms / DAY_MS;
        let outcome = app
            .db
            .call(move |connection| {
                let _ = prune_expired_invites(connection, now_ms)?;
                let _ = prune_expired_nonces(connection, now_ms)?;
                back_up(connection, &folder, day)
            })
            .await;
        match outcome {
            Ok(Some(path)) => tracing::info!(path = %path.display(), "daily backup saved"),
            Ok(None) => {}
            Err(error) => tracing::error!(%error, "the daily backup failed"),
        }
    }
}

fn back_up(
    connection: &rusqlite::Connection,
    folder: &Path,
    day: u64,
) -> Result<Option<PathBuf>, BackupError> {
    prepare_folder(folder)?;
    let path = folder.join(format!("{PREFIX}{day:08}{SUFFIX}"));
    if path.exists() {
        return Ok(None);
    }
    let unfinished = folder.join("unfinished.tmp");
    if unfinished.exists() {
        std::fs::remove_file(&unfinished)?;
    }
    connection
        .execute("VACUUM INTO ?1", [unfinished.to_string_lossy()])
        .map_err(DbError::Sql)?;
    restrict_file(&unfinished)?;
    std::fs::rename(&unfinished, &path)?;
    remove_old(folder)?;
    Ok(Some(path))
}

fn remove_old(folder: &Path) -> std::io::Result<()> {
    let mut backups = Vec::new();
    for file in std::fs::read_dir(folder)? {
        let file = file?;
        let name = file.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(PREFIX) && name.ends_with(SUFFIX) {
            backups.push(file.path());
        }
    }
    backups.sort();
    let surplus = backups.len().saturating_sub(KEPT_BACKUPS);
    backups
        .iter()
        .take(surplus)
        .try_for_each(std::fs::remove_file)
}

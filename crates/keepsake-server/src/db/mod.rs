mod migrations;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use rusqlite::Connection;

const FILE_NAME: &str = "keepsake.db";
const BUSY_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, thiserror::Error)]
pub(crate) enum DbError {
    #[error("database query failed: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("database task stopped before it finished: {0}")]
    Task(#[from] tokio::task::JoinError),
    #[error("the database is version {found} but this server only knows up to {known}")]
    TooNew { found: usize, known: usize },
    #[error("stored data couldn't be read: {0}")]
    Corrupt(&'static str),
}

#[derive(Clone)]
pub(crate) struct Db(Arc<Mutex<Connection>>);

impl Db {
    pub(crate) fn new(connection: Connection) -> Self {
        Self(Arc::new(Mutex::new(connection)))
    }

    pub(crate) async fn call<Output, Error>(
        &self,
        work: impl FnOnce(&mut Connection) -> Result<Output, Error> + Send + 'static,
    ) -> Result<Output, Error>
    where
        Output: Send + 'static,
        Error: From<DbError> + Send + 'static,
    {
        let connection = Arc::clone(&self.0);
        tokio::task::spawn_blocking(move || work(&mut connection.lock()))
            .await
            .map_err(|error| Error::from(DbError::Task(error)))?
    }
}

pub(crate) fn prepare_folder(folder: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(crate) fn restrict_file(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        let _ = std::fs::metadata(path)?;
    }
    Ok(())
}

pub(crate) fn connect(folder: &Path) -> Result<Connection, DbError> {
    let db_path = folder.join(FILE_NAME);
    let mut connection = Connection::open(&db_path)?;
    if let Err(error) = restrict_file(&db_path) {
        tracing::warn!(%error, "couldn't tighten database file permissions");
    }
    connection.busy_timeout(BUSY_WAIT)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "secure_delete", "ON")?;
    connection.pragma_update(None, "temp_store", "MEMORY")?;
    connection.pragma_update(None, "trusted_schema", "OFF")?;
    migrations::apply(&mut connection)?;
    Ok(connection)
}

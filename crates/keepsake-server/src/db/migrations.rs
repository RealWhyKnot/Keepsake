use rusqlite::{Connection, TransactionBehavior};

use super::DbError;

const MIGRATIONS: [&str; 5] = [
    include_str!("0001_first.sql"),
    include_str!("0002_seen_nonces.sql"),
    include_str!("0003_attachments.sql"),
    include_str!("0004_shared_vaults.sql"),
    include_str!("0005_webdav.sql"),
];

pub(super) fn apply(connection: &mut Connection) -> Result<(), DbError> {
    let found: usize = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if found > MIGRATIONS.len() {
        return Err(DbError::TooNew {
            found,
            known: MIGRATIONS.len(),
        });
    }
    for (version, migration) in (1_usize..).zip(MIGRATIONS).skip(found) {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute_batch(migration)?;
        transaction.pragma_update(None, "user_version", version)?;
        transaction.commit()?;
    }
    Ok(())
}

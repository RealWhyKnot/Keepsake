use keepsake_protocol::{Blob, random_bytes};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::db::DbError;
use crate::error::ApiError;

const INVITE_LIFETIME_MS: u64 = 86_400_000;
const LONGEST_INVITE: usize = 64;

pub(crate) fn create_invite(connection: &Connection, now_ms: u64) -> Result<String, DbError> {
    let code = Blob(random_bytes::<20>().to_vec()).to_text();
    connection.execute(
        "DELETE FROM invites WHERE expires_at_ms <= ?1",
        params![now_ms],
    )?;
    connection.execute(
        "INSERT INTO invites (code_hash, expires_at_ms) VALUES (?1, ?2)",
        params![hash(&code), now_ms + INVITE_LIFETIME_MS],
    )?;
    Ok(code)
}

pub(super) fn check_invite(
    connection: &Connection,
    code: &str,
    now_ms: u64,
) -> Result<(), ApiError> {
    if code.len() > LONGEST_INVITE {
        return Err(ApiError::BadInvite);
    }
    connection
        .query_row(
            "SELECT 1 FROM invites WHERE code_hash = ?1 AND expires_at_ms > ?2",
            params![hash(code), now_ms],
            |_| Ok(()),
        )
        .optional()?
        .ok_or(ApiError::BadInvite)
}

pub(super) fn use_invite(connection: &Connection, code: &str) -> Result<(), ApiError> {
    let used = connection.execute(
        "DELETE FROM invites WHERE code_hash = ?1",
        params![hash(code)],
    )?;
    if used == 1 {
        Ok(())
    } else {
        Err(ApiError::BadInvite)
    }
}

pub(crate) fn revoke_all_invites(connection: &Connection) -> Result<usize, DbError> {
    let removed = connection.execute("DELETE FROM invites", [])?;
    Ok(removed)
}

pub(crate) fn prune_expired_invites(
    connection: &Connection,
    now_ms: u64,
) -> Result<usize, DbError> {
    let removed = connection.execute(
        "DELETE FROM invites WHERE expires_at_ms <= ?1",
        params![now_ms],
    )?;
    Ok(removed)
}

fn hash(code: &str) -> [u8; 32] {
    Sha256::digest(code.as_bytes()).into()
}

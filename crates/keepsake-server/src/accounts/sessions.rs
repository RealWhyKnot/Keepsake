use keepsake_protocol::wire::Device;
use keepsake_protocol::{PUBLIC_KEY_BYTES, SessionId};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use crate::db::DbError;
use crate::error::ApiError;

const IDLE_LIFETIME_MS: u64 = 90 * 86_400_000;
const SEEN_STEP_MS: u64 = 300_000;
const MOST_DEVICES: usize = 50;

pub(super) struct NewSession {
    pub(super) id: SessionId,
    pub(super) user_id: i64,
    pub(super) public_key: [u8; PUBLIC_KEY_BYTES],
    pub(super) device_name: String,
}

pub(super) struct StoredSession {
    pub(super) user_id: i64,
    pub(super) public_key: [u8; PUBLIC_KEY_BYTES],
}

pub(super) fn create_session(
    connection: &mut Connection,
    session: &NewSession,
    now_ms: u64,
) -> Result<(), ApiError> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute(
        "DELETE FROM sessions WHERE user_id = ?1 AND last_seen_at_ms <= ?2",
        params![session.user_id, now_ms.saturating_sub(IDLE_LIFETIME_MS)],
    )?;
    let devices: usize = transaction.query_row(
        "SELECT count(*) FROM sessions WHERE user_id = ?1",
        params![session.user_id],
        |row| row.get(0),
    )?;
    if devices >= MOST_DEVICES {
        return Err(ApiError::Invalid {
            field: "deviceName",
            detail: "This account already has 50 devices. Remove one first.",
        });
    }
    transaction.execute(
        "INSERT INTO sessions (id, user_id, public_key, device_name, created_at_ms, last_seen_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![
            session.id.as_bytes(),
            session.user_id,
            session.public_key,
            session.device_name,
            now_ms
        ],
    )?;
    transaction.commit()?;
    Ok(())
}

pub(super) fn find_session(
    connection: &Connection,
    id: SessionId,
    now_ms: u64,
) -> Result<Option<StoredSession>, DbError> {
    let found = connection
        .query_row(
            "SELECT user_id, public_key, last_seen_at_ms FROM sessions
             WHERE id = ?1 AND last_seen_at_ms > ?2",
            params![id.as_bytes(), now_ms.saturating_sub(IDLE_LIFETIME_MS)],
            |row| {
                let session = StoredSession {
                    user_id: row.get(0)?,
                    public_key: row.get(1)?,
                };
                Ok((session, row.get::<_, u64>(2)?))
            },
        )
        .optional()?;
    Ok(found.map(|(session, _)| session))
}

pub(super) fn is_session_active(
    connection: &Connection,
    id: SessionId,
    now_ms: u64,
) -> Result<bool, DbError> {
    let exists = connection
        .query_row(
            "SELECT 1 FROM sessions WHERE id = ?1 AND last_seen_at_ms > ?2",
            params![id.as_bytes(), now_ms.saturating_sub(IDLE_LIFETIME_MS)],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    Ok(exists)
}

pub(super) fn mark_seen(
    connection: &Connection,
    id: SessionId,
    now_ms: u64,
) -> Result<(), DbError> {
    connection.execute(
        "UPDATE sessions SET last_seen_at_ms = ?2 WHERE id = ?1 AND last_seen_at_ms < ?3",
        params![id.as_bytes(), now_ms, now_ms.saturating_sub(SEEN_STEP_MS)],
    )?;
    Ok(())
}

pub(crate) fn list_devices(
    connection: &Connection,
    user_id: i64,
    current: SessionId,
    now_ms: u64,
) -> Result<Vec<Device>, ApiError> {
    let mut query = connection.prepare_cached(
        "SELECT id, device_name, created_at_ms, last_seen_at_ms FROM sessions
         WHERE user_id = ?1 AND last_seen_at_ms > ?2",
    )?;
    let mut devices = query
        .query_map(
            params![user_id, now_ms.saturating_sub(IDLE_LIFETIME_MS)],
            |row| {
                let id = SessionId::from_bytes(row.get(0)?);
                Ok(Device {
                    id,
                    name: row.get(1)?,
                    created_at_ms: row.get(2)?,
                    last_seen_at_ms: row.get(3)?,
                    is_current: id == current,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    devices.sort_by_key(|device| std::cmp::Reverse(device.last_seen_at_ms));
    Ok(devices)
}

pub(crate) fn sign_out(
    connection: &Connection,
    user_id: i64,
    session: SessionId,
) -> Result<(), ApiError> {
    let removed = connection.execute(
        "DELETE FROM sessions WHERE id = ?1 AND user_id = ?2",
        params![session.as_bytes(), user_id],
    )?;
    if removed == 1 {
        Ok(())
    } else {
        Err(ApiError::NotFound)
    }
}

pub(crate) fn sign_out_everywhere(
    connection: &Connection,
    username: &str,
) -> Result<usize, DbError> {
    let removed = connection.execute(
        "DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?1)",
        params![username],
    )?;
    Ok(removed)
}

use std::collections::HashMap;

use keepsake_protocol::{RequestNonce, RequestParts, SessionId, SignedRequest};
use parking_lot::Mutex;
use rusqlite::{Connection, TransactionBehavior, params};

use super::sessions::{StoredSession, find_session, is_session_active, mark_seen};
use crate::App;
use crate::db::DbError;
use crate::error::ApiError;

const CLOCK_ALLOWANCE_MS: u64 = 120_000;
const TIDY_EVERY_MS: u64 = 30_000;
const MOST_NONCES: usize = 100_000;

#[derive(Debug, Clone, Copy)]
pub(crate) struct SignedInUser {
    pub(crate) id: i64,
    pub(crate) session: SessionId,
}

#[derive(Default)]
struct SeenNonces {
    expiries: HashMap<(SessionId, RequestNonce), u64>,
    tidied_at_ms: u64,
}

#[derive(Default)]
pub(crate) struct Nonces(Mutex<SeenNonces>);

impl Nonces {
    fn check_and_record(
        &self,
        session: SessionId,
        nonce: RequestNonce,
        now_ms: u64,
    ) -> Result<u64, ApiError> {
        let mut seen = self.0.lock();
        if now_ms.saturating_sub(seen.tidied_at_ms) >= TIDY_EVERY_MS
            || seen.expiries.len() >= MOST_NONCES
        {
            seen.expiries
                .retain(|_, expires_at_ms| *expires_at_ms > now_ms);
            seen.tidied_at_ms = now_ms;
        }
        if seen
            .expiries
            .get(&(session, nonce))
            .is_some_and(|exp| *exp > now_ms)
        {
            return Err(ApiError::SignedOut);
        }
        if seen.expiries.len() >= MOST_NONCES {
            return Err(ApiError::TooMany {
                retry_after_secs: (2 * CLOCK_ALLOWANCE_MS) / 1000,
            });
        }
        let expires_at_ms = now_ms.saturating_add(2 * CLOCK_ALLOWANCE_MS);
        seen.expiries.insert((session, nonce), expires_at_ms);
        drop(seen);
        Ok(expires_at_ms)
    }
}

pub(crate) fn prune_expired_nonces(connection: &Connection, now_ms: u64) -> Result<usize, DbError> {
    let removed = connection.execute(
        "DELETE FROM seen_nonces WHERE expires_at_ms <= ?1",
        params![now_ms],
    )?;
    Ok(removed)
}

fn record_nonce_and_seen(
    connection: &mut Connection,
    session: SessionId,
    nonce: RequestNonce,
    now_ms: u64,
    expires_at_ms: u64,
) -> Result<bool, DbError> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !is_session_active(&transaction, session, now_ms)? {
        return Ok(false);
    }
    transaction.execute(
        "DELETE FROM seen_nonces WHERE session_id = ?1 AND nonce = ?2 AND expires_at_ms <= ?3",
        params![session.as_bytes(), nonce.as_slice(), now_ms],
    )?;
    let inserted = transaction.execute(
        "INSERT OR IGNORE INTO seen_nonces (session_id, nonce, expires_at_ms) VALUES (?1, ?2, ?3)",
        params![session.as_bytes(), nonce.as_slice(), expires_at_ms],
    )?;
    if inserted == 0 {
        transaction.commit()?;
        return Ok(false);
    }
    mark_seen(&transaction, session, now_ms)?;
    transaction.commit()?;
    Ok(true)
}

pub(crate) struct Signer {
    signed: SignedRequest,
    stored: StoredSession,
}

pub(crate) async fn find_signer(
    app: &App,
    authorization: Option<&str>,
) -> Result<Signer, ApiError> {
    let signed = authorization
        .and_then(|header| SignedRequest::parse(header).ok())
        .ok_or(ApiError::SignedOut)?;
    let now_ms = app.clock.now_ms();
    let session = signed.session;
    let stored = app
        .db
        .call(move |connection| find_session(connection, session, now_ms))
        .await?
        .ok_or(ApiError::SignedOut)?;
    Ok(Signer { signed, stored })
}

impl Signer {
    pub(crate) async fn check(
        self,
        app: &App,
        parts: &RequestParts<'_>,
    ) -> Result<SignedInUser, ApiError> {
        let Self { signed, stored } = self;
        signed
            .verify(&stored.public_key, parts)
            .or(Err(ApiError::SignedOut))?;
        let now_ms = app.clock.now_ms();
        if now_ms.abs_diff(signed.timestamp_ms) > CLOCK_ALLOWANCE_MS {
            return Err(ApiError::ClockSkew);
        }
        let session = signed.session;
        let nonce = signed.nonce;
        let expires_at_ms = app.nonces.check_and_record(session, nonce, now_ms)?;
        let is_new = app
            .db
            .call(move |connection| {
                record_nonce_and_seen(connection, session, nonce, now_ms, expires_at_ms)
            })
            .await?;
        if !is_new {
            return Err(ApiError::SignedOut);
        }
        Ok(SignedInUser {
            id: stored.user_id,
            session,
        })
    }
}

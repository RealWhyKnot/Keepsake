use std::collections::HashMap;

use keepsake_protocol::wire::{
    PasswordChangeFinishRequest, PasswordChangeStartRequest, PasswordChangeStartResponse,
};
use keepsake_protocol::{
    Blob, LoginId, OsRandom, SERVER_IDENTITY, SessionId, Suite, password_change_context,
};
use opaque_ke::{
    CredentialFinalization, CredentialRequest, Identifiers, RegistrationRequest,
    RegistrationUpload, ServerLogin, ServerLoginParameters, ServerRegistration,
};
use parking_lot::Mutex;
use rusqlite::{OptionalExtension, TransactionBehavior, params};

use super::BAD_MESSAGE;
use super::requests::SignedInUser;
use crate::App;
use crate::db::DbError;
use crate::error::ApiError;

const CHANGE_LIFETIME_MS: u64 = 120_000;
const MOST_PENDING: usize = 10_000;
const MOST_PENDING_PER_USER: usize = 10;

struct PendingPasswordChange {
    state: ServerLogin<Suite>,
    user_id: i64,
    session: SessionId,
    username: String,
    expires_at_ms: u64,
}

#[derive(Default)]
pub(crate) struct PendingPasswordChanges(Mutex<HashMap<LoginId, PendingPasswordChange>>);

impl PendingPasswordChanges {
    fn add(&self, change: PendingPasswordChange, now_ms: u64) -> Result<LoginId, ApiError> {
        let mut pending = self.0.lock();
        pending.retain(|_, item| item.expires_at_ms > now_ms);
        let for_user = pending
            .values()
            .filter(|item| item.user_id == change.user_id)
            .count();
        if for_user >= MOST_PENDING_PER_USER || pending.len() >= MOST_PENDING {
            return Err(ApiError::TooMany {
                retry_after_secs: CHANGE_LIFETIME_MS / 1000,
            });
        }
        let id = LoginId::random();
        pending.insert(id, change);
        drop(pending);
        Ok(id)
    }

    fn take(
        &self,
        id: LoginId,
        user_id: i64,
        session: SessionId,
        now_ms: u64,
    ) -> Option<PendingPasswordChange> {
        let mut pending = self.0.lock();
        let matches = pending
            .get(&id)
            .is_some_and(|item| item.user_id == user_id && item.session == session);
        if !matches {
            return None;
        }
        let change = pending.remove(&id)?;
        drop(pending);
        (change.expires_at_ms > now_ms).then_some(change)
    }
}

pub(crate) async fn start_password_change(
    app: &App,
    user: SignedInUser,
    request: PasswordChangeStartRequest,
) -> Result<PasswordChangeStartResponse, ApiError> {
    let current_message =
        CredentialRequest::<Suite>::deserialize(&request.current_message.0).or(Err(BAD_MESSAGE))?;
    let next_message =
        RegistrationRequest::<Suite>::deserialize(&request.next_message.0).or(Err(BAD_MESSAGE))?;
    let (username, sign_in): (String, Vec<u8>) = app
        .db
        .call(move |connection| {
            connection
                .query_row(
                    "SELECT username, sign_in FROM users WHERE id = ?1",
                    params![user.id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(ApiError::from)
        })
        .await?
        .ok_or(ApiError::SignedOut)?;
    let registration = ServerRegistration::<Suite>::deserialize(&sign_in)
        .or(Err(DbError::Corrupt("an account's sign-in record")))?;
    let context = password_change_context(user.session);
    let parameters = ServerLoginParameters {
        context: Some(&context),
        identifiers: Identifiers {
            client: Some(username.as_bytes()),
            server: Some(SERVER_IDENTITY),
        },
    };
    let started_login = ServerLogin::<Suite>::start(
        &mut OsRandom,
        &app.sign_in.0,
        Some(registration),
        current_message,
        username.as_bytes(),
        parameters,
    )
    .or(Err(BAD_MESSAGE))?;
    let started_registration =
        ServerRegistration::<Suite>::start(&app.sign_in.0, next_message, username.as_bytes())
            .or(Err(BAD_MESSAGE))?;
    let now_ms = app.clock.now_ms();
    let change_id = app.pending_password_changes.add(
        PendingPasswordChange {
            state: started_login.state,
            user_id: user.id,
            session: user.session,
            username,
            expires_at_ms: now_ms + CHANGE_LIFETIME_MS,
        },
        now_ms,
    )?;
    Ok(PasswordChangeStartResponse {
        change_id,
        current_message: Blob(started_login.message.serialize().to_vec()),
        next_message: Blob(started_registration.message.serialize().to_vec()),
    })
}

pub(crate) fn verify_password_change(
    app: &App,
    user: SignedInUser,
    request: &PasswordChangeFinishRequest,
) -> Result<Vec<u8>, ApiError> {
    let now_ms = app.clock.now_ms();
    let pending = app
        .pending_password_changes
        .take(request.change_id, user.id, user.session, now_ms)
        .ok_or(ApiError::SignInRefused)?;
    let current_message = CredentialFinalization::<Suite>::deserialize(&request.current_message.0)
        .or(Err(BAD_MESSAGE))?;
    let next_upload =
        RegistrationUpload::<Suite>::deserialize(&request.next_message.0).or(Err(BAD_MESSAGE))?;
    let context = password_change_context(user.session);
    let parameters = ServerLoginParameters {
        context: Some(&context),
        identifiers: Identifiers {
            client: Some(pending.username.as_bytes()),
            server: Some(SERVER_IDENTITY),
        },
    };
    if pending.state.finish(current_message, parameters).is_err() {
        return Err(ApiError::SignInRefused);
    }
    Ok(ServerRegistration::<Suite>::finish(next_upload)
        .serialize()
        .to_vec())
}

pub(crate) async fn finish_password_change(
    app: &App,
    user: SignedInUser,
    request: PasswordChangeFinishRequest,
) -> Result<(), ApiError> {
    let next_sign_in = verify_password_change(app, user, &request)?;
    let revoke_other_devices = request.revoke_other_devices;
    app.db
        .call(move |connection| {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let updated = transaction.execute(
                "UPDATE users SET sign_in = ?2 WHERE id = ?1",
                params![user.id, next_sign_in.as_slice()],
            )?;
            if updated != 1 {
                return Err(ApiError::SignedOut);
            }
            if revoke_other_devices {
                transaction.execute(
                    "DELETE FROM sessions WHERE user_id = ?1 AND id != ?2",
                    params![user.id, user.session.as_bytes()],
                )?;
            }
            transaction.commit()?;
            tracing::info!(session = %user.session, revoke_other_devices, "server password changed");
            Ok(())
        })
        .await
}

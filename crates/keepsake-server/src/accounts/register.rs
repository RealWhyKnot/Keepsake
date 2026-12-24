use keepsake_protocol::wire::{RegisterFinishRequest, RegisterStartRequest, RegisterStartResponse};
use keepsake_protocol::{Blob, Suite};
use opaque_ke::{RegistrationRequest, RegistrationUpload, ServerRegistration};
use rusqlite::{ErrorCode, TransactionBehavior, params};

use super::invites::{check_invite, use_invite};
use super::{BAD_MESSAGE, check_username};
use crate::App;
use crate::error::ApiError;

pub(crate) async fn start_registration(
    app: &App,
    request: RegisterStartRequest,
) -> Result<RegisterStartResponse, ApiError> {
    check_username(&request.username)?;
    let now_ms = app.clock.now_ms();
    app.db
        .call(move |connection| check_invite(connection, &request.invite, now_ms))
        .await?;
    let message =
        RegistrationRequest::<Suite>::deserialize(&request.message.0).or(Err(BAD_MESSAGE))?;
    let started =
        ServerRegistration::<Suite>::start(&app.sign_in.0, message, request.username.as_bytes())
            .or(Err(BAD_MESSAGE))?;
    Ok(RegisterStartResponse {
        message: Blob(started.message.serialize().to_vec()),
    })
}

pub(crate) async fn finish_registration(
    app: &App,
    request: RegisterFinishRequest,
) -> Result<(), ApiError> {
    check_username(&request.username)?;
    let upload =
        RegistrationUpload::<Suite>::deserialize(&request.message.0).or(Err(BAD_MESSAGE))?;
    let sign_in = ServerRegistration::<Suite>::finish(upload).serialize();
    let now_ms = app.clock.now_ms();
    app.db
        .call(move |connection| {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            check_invite(&transaction, &request.invite, now_ms)?;
            use_invite(&transaction, &request.invite)?;
            transaction
                .execute(
                    "INSERT INTO users (username, sign_in, created_at_ms) VALUES (?1, ?2, ?3)",
                    params![request.username, sign_in.as_slice(), now_ms],
                )
                .map_err(taken_or_failed)?;
            transaction.commit()?;
            tracing::info!(username = request.username, "account created");
            Ok(())
        })
        .await
}

fn taken_or_failed(error: rusqlite::Error) -> ApiError {
    if error.sqlite_error_code() == Some(ErrorCode::ConstraintViolation) {
        ApiError::UsernameTaken
    } else {
        ApiError::from(error)
    }
}

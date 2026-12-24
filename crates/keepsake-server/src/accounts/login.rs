use std::collections::HashMap;
use std::net::IpAddr;

use keepsake_protocol::wire::{
    LONGEST_DEVICE_NAME, LoginFinishRequest, LoginFinishResponse, LoginStartRequest,
    LoginStartResponse,
};
use keepsake_protocol::{
    Blob, LoginId, OsRandom, PUBLIC_KEY_BYTES, SERVER_IDENTITY, SessionId, Suite,
    is_valid_public_key, sign_in_context,
};
use opaque_ke::{
    CredentialFinalization, CredentialRequest, Identifiers, ServerLogin, ServerLoginParameters,
    ServerRegistration,
};
use parking_lot::Mutex;
use rusqlite::{OptionalExtension, params};

use super::sessions::{NewSession, create_session};
use super::{BAD_MESSAGE, check_username};
use crate::App;
use crate::db::DbError;
use crate::error::ApiError;

const LOGIN_LIFETIME_MS: u64 = 120_000;
const MOST_PENDING: usize = 10_000;
const MOST_PENDING_PER_NETWORK: usize = 20;

struct PendingLogin {
    state: ServerLogin<Suite>,
    user_id: Option<i64>,
    username: String,
    device_name: String,
    public_key: [u8; PUBLIC_KEY_BYTES],
    client_network: IpAddr,
    expires_at_ms: u64,
}

#[derive(Default)]
pub(crate) struct PendingLogins(Mutex<HashMap<LoginId, PendingLogin>>);

impl PendingLogins {
    fn add(&self, login: PendingLogin, now_ms: u64) -> Result<LoginId, ApiError> {
        let mut logins = self.0.lock();
        logins.retain(|_, pending| pending.expires_at_ms > now_ms);
        let for_network = logins
            .values()
            .filter(|pending| pending.client_network == login.client_network)
            .count();
        if for_network >= MOST_PENDING_PER_NETWORK || logins.len() >= MOST_PENDING {
            return Err(ApiError::TooMany {
                retry_after_secs: LOGIN_LIFETIME_MS / 1000,
            });
        }
        let id = LoginId::random();
        logins.insert(id, login);
        drop(logins);
        Ok(id)
    }

    fn take(&self, id: LoginId, client_network: IpAddr, now_ms: u64) -> Option<PendingLogin> {
        let mut logins = self.0.lock();
        let matches = logins
            .get(&id)
            .is_some_and(|pending| pending.client_network == client_network);
        if !matches {
            return None;
        }
        let login = logins.remove(&id)?;
        drop(logins);
        (login.expires_at_ms > now_ms).then_some(login)
    }
}

pub(crate) async fn start_login(
    app: &App,
    request: LoginStartRequest,
    client_network: IpAddr,
) -> Result<LoginStartResponse, ApiError> {
    check_username(&request.username)?;
    check_device_name(&request.device_name)?;
    let public_key = request
        .device_public_key
        .to_array()
        .filter(is_valid_public_key)
        .ok_or(ApiError::Invalid {
            field: "devicePublicKey",
            detail: "The device key must be a valid Ed25519 public key.",
        })?;
    let message =
        CredentialRequest::<Suite>::deserialize(&request.message.0).or(Err(BAD_MESSAGE))?;
    let username = request.username.clone();
    let stored: Option<(i64, Vec<u8>)> = app
        .db
        .call(move |connection| {
            connection
                .query_row(
                    "SELECT id, sign_in FROM users WHERE username = ?1",
                    params![username],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(ApiError::from)
        })
        .await?;
    let user_id = stored.as_ref().map(|(id, _)| *id);
    let registration = stored
        .map(|(_, sign_in)| ServerRegistration::<Suite>::deserialize(&sign_in))
        .transpose()
        .or(Err(DbError::Corrupt("an account's sign-in record")))?;
    let context = sign_in_context(&public_key, &request.device_name);
    let started = ServerLogin::start(
        &mut OsRandom,
        &app.sign_in.0,
        registration,
        message,
        request.username.as_bytes(),
        parameters(&context, &request.username),
    )
    .or(Err(BAD_MESSAGE))?;
    let now_ms = app.clock.now_ms();
    let login = PendingLogin {
        state: started.state,
        user_id,
        username: request.username,
        device_name: request.device_name,
        public_key,
        client_network,
        expires_at_ms: now_ms + LOGIN_LIFETIME_MS,
    };
    Ok(LoginStartResponse {
        login_id: app.pending_logins.add(login, now_ms)?,
        message: Blob(started.message.serialize().to_vec()),
    })
}

pub(crate) async fn finish_login(
    app: &App,
    request: LoginFinishRequest,
    client_network: IpAddr,
) -> Result<LoginFinishResponse, ApiError> {
    let now_ms = app.clock.now_ms();
    let login = app
        .pending_logins
        .take(request.login_id, client_network, now_ms)
        .ok_or(ApiError::SignInRefused)?;
    let message =
        CredentialFinalization::<Suite>::deserialize(&request.message.0).or(Err(BAD_MESSAGE))?;
    let context = sign_in_context(&login.public_key, &login.device_name);
    let is_proven = login
        .state
        .finish(message, parameters(&context, &login.username))
        .is_ok();
    let Some(user_id) = login.user_id.filter(|_| is_proven) else {
        tracing::debug!(username = login.username, "sign-in refused");
        return Err(ApiError::SignInRefused);
    };
    let session = NewSession {
        id: SessionId::random(),
        user_id,
        public_key: login.public_key,
        device_name: login.device_name,
    };
    let session_id = session.id;
    app.db
        .call(move |connection| create_session(connection, &session, now_ms))
        .await?;
    tracing::info!(username = login.username, session = %session_id, "device signed in");
    Ok(LoginFinishResponse { session_id })
}

fn parameters<'login>(
    context: &'login [u8],
    username: &'login str,
) -> ServerLoginParameters<'login, 'login> {
    ServerLoginParameters {
        context: Some(context),
        identifiers: Identifiers {
            client: Some(username.as_bytes()),
            server: Some(SERVER_IDENTITY),
        },
    }
}

fn check_device_name(name: &str) -> Result<(), ApiError> {
    let length = name.chars().count();
    if (1..=LONGEST_DEVICE_NAME).contains(&length) && !name.chars().any(char::is_control) {
        Ok(())
    } else {
        Err(ApiError::Invalid {
            field: "deviceName",
            detail: "Device names are 1 to 64 characters.",
        })
    }
}

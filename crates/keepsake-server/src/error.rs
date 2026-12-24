use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

use crate::db::DbError;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ApiError {
    #[error("{detail}")]
    Invalid {
        field: &'static str,
        detail: &'static str,
    },
    #[error("Sign in again.")]
    SignedOut,
    #[error("The username, server password or Secret Key is wrong.")]
    SignInRefused,
    #[error("This device's clock is off by more than two minutes. Set it and try again.")]
    ClockSkew,
    #[error("That invite code isn't valid or has expired.")]
    BadInvite,
    #[error("You don't have permission to change this vault.")]
    Forbidden,
    #[error("That username is taken.")]
    UsernameTaken,
    #[error("There's nothing here.")]
    NotFound,
    #[error("The vault changed on another device. Sync and try again.")]
    Outdated,
    #[error("That request is too large.")]
    TooLarge,
    #[error("This vault is full.")]
    VaultFull,
    #[error("Too many tries. Wait a few minutes.")]
    TooMany { retry_after_secs: u64 },
    #[error("The server took too long to answer.")]
    TimedOut,
    #[error(transparent)]
    Db(#[from] DbError),
    #[error("storage I/O failed: {0}")]
    Storage(#[from] std::io::Error),
}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Db(DbError::Sql(error))
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Failure {
    pub(crate) status: StatusCode,
    pub(crate) slug: &'static str,
    pub(crate) detail: String,
    pub(crate) field: Option<&'static str>,
    pub(crate) retry_after_secs: Option<u64>,
}

impl ApiError {
    fn failure(&self) -> Failure {
        let (status, slug) = match self {
            Self::Invalid { .. } => (StatusCode::BAD_REQUEST, "invalid"),
            Self::SignedOut => (StatusCode::UNAUTHORIZED, "signed-out"),
            Self::SignInRefused => (StatusCode::UNAUTHORIZED, "sign-in-refused"),
            Self::ClockSkew => (StatusCode::UNAUTHORIZED, "clock-skew"),
            Self::BadInvite => (StatusCode::FORBIDDEN, "bad-invite"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden"),
            Self::UsernameTaken => (StatusCode::CONFLICT, "username-taken"),
            Self::NotFound => (StatusCode::NOT_FOUND, "not-found"),
            Self::Outdated => (StatusCode::CONFLICT, "outdated"),
            Self::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "too-large"),
            Self::VaultFull => (StatusCode::FORBIDDEN, "vault-full"),
            Self::TooMany { .. } => (StatusCode::TOO_MANY_REQUESTS, "too-many"),
            Self::TimedOut => (StatusCode::SERVICE_UNAVAILABLE, "timed-out"),
            Self::Db(_) | Self::Storage(_) => (StatusCode::INTERNAL_SERVER_ERROR, "server-error"),
        };
        let detail = match self {
            Self::Db(error) => {
                tracing::error!(%error, "a request failed");
                "Something went wrong on the server. Try again in a minute.".to_owned()
            }
            Self::Storage(error) => {
                tracing::error!(%error, "a storage operation failed");
                "Something went wrong on the server. Try again in a minute.".to_owned()
            }
            other => other.to_string(),
        };
        Failure {
            status,
            slug,
            detail,
            field: match self {
                Self::Invalid { field, .. } => Some(field),
                _ => None,
            },
            retry_after_secs: match self {
                Self::TooMany { retry_after_secs } => Some(*retry_after_secs),
                Self::TimedOut => Some(5),
                _ => None,
            },
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let failure = self.failure();
        let mut response = failure.status.into_response();
        response.extensions_mut().insert(failure);
        response
    }
}

mod invites;
mod login;
mod password;
mod register;
mod requests;
mod sessions;
mod setup;

pub(crate) use invites::{create_invite, prune_expired_invites, revoke_all_invites};
pub(crate) use login::{PendingLogins, finish_login, start_login};
pub(crate) use password::{
    PendingPasswordChanges, finish_password_change, start_password_change, verify_password_change,
};
pub(crate) use register::{finish_registration, start_registration};
pub(crate) use requests::{Nonces, SignedInUser, find_signer, prune_expired_nonces};
pub(crate) use sessions::{list_devices, sign_out, sign_out_everywhere};
pub(crate) use setup::SignInSetup;

use crate::error::ApiError;

const LONGEST_USERNAME: usize = 64;

fn check_username(username: &str) -> Result<(), ApiError> {
    let is_allowed = |letter: u8| {
        letter.is_ascii_lowercase() || letter.is_ascii_digit() || b"._-@".contains(&letter)
    };
    if (1..=LONGEST_USERNAME).contains(&username.len()) && username.bytes().all(is_allowed) {
        Ok(())
    } else {
        Err(ApiError::Invalid {
            field: "username",
            detail: "Usernames are 1 to 64 lowercase letters, digits, dots, dashes, underscores or @ signs.",
        })
    }
}

const BAD_MESSAGE: ApiError = ApiError::Invalid {
    field: "message",
    detail: "The sign-in message couldn't be read.",
};

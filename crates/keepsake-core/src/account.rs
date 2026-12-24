use keepsake_protocol::wire::{
    LoginFinishRequest, LoginFinishResponse, LoginStartRequest, LoginStartResponse,
    PasswordChangeFinishRequest, PasswordChangeStartRequest, PasswordChangeStartResponse,
    RegisterFinishRequest, RegisterStartRequest, RegisterStartResponse,
};
use keepsake_protocol::{
    Blob, DeviceKey, OsRandom, RequestParts, SERVER_IDENTITY, SessionId, Suite, VaultId, framed,
    password_change_context, sign_in_context,
};
use opaque_ke::errors::ProtocolError;
use opaque_ke::{
    ClientLogin, ClientLoginFinishParameters, ClientRegistration,
    ClientRegistrationFinishParameters, CredentialResponse, Identifiers, RegistrationResponse,
};
use zeroize::Zeroizing;

use crate::error::CoreError;
use crate::header::VaultKey;
use crate::seal::{open, seal};
use crate::secrets::{SecretKey, check_server_password, sign_in_password};

const LONGEST_USERNAME: usize = 64;
const SESSION_BYTES: usize = 16;

pub fn check_username(username: &str) -> Result<String, CoreError> {
    let lowered = username.to_ascii_lowercase();
    let is_allowed = |letter: u8| {
        letter.is_ascii_lowercase() || letter.is_ascii_digit() || b"._-@".contains(&letter)
    };
    if (1..=LONGEST_USERNAME).contains(&lowered.len()) && lowered.bytes().all(is_allowed) {
        Ok(lowered)
    } else {
        Err(CoreError::BadUsername)
    }
}

fn identifiers(username: &str) -> Identifiers<'_> {
    Identifiers {
        client: Some(username.as_bytes()),
        server: Some(SERVER_IDENTITY),
    }
}

pub struct RegistrationAttempt {
    state: ClientRegistration<Suite>,
    username: String,
    invite: Zeroizing<String>,
    stretched: Zeroizing<[u8; 32]>,
}

impl RegistrationAttempt {
    pub fn start(
        invite: &str,
        username: &str,
        server_password: &str,
        secret_key: &SecretKey,
    ) -> Result<(Self, RegisterStartRequest), CoreError> {
        let username = check_username(username)?;
        let stretched = sign_in_password(server_password, secret_key);
        let started = ClientRegistration::<Suite>::start(&mut OsRandom, stretched.as_slice())
            .or(Err(CoreError::BadServerMessage))?;
        let request = RegisterStartRequest {
            invite: invite.to_owned(),
            username: username.clone(),
            message: Blob(started.message.serialize().to_vec()),
        };
        let attempt = Self {
            state: started.state,
            username,
            invite: Zeroizing::new(invite.to_owned()),
            stretched,
        };
        Ok((attempt, request))
    }

    pub fn finish(
        self,
        response: &RegisterStartResponse,
    ) -> Result<RegisterFinishRequest, CoreError> {
        let message = RegistrationResponse::<Suite>::deserialize(&response.message.0)
            .or(Err(CoreError::BadServerMessage))?;
        let finished = self
            .state
            .finish(
                &mut OsRandom,
                self.stretched.as_slice(),
                message,
                ClientRegistrationFinishParameters::new(identifiers(&self.username), None),
            )
            .or(Err(CoreError::BadServerMessage))?;
        Ok(RegisterFinishRequest {
            invite: self.invite.to_string(),
            username: self.username,
            message: Blob(finished.message.serialize().to_vec()),
        })
    }
}

pub struct LoginAttempt {
    state: ClientLogin<Suite>,
    username: String,
    stretched: Zeroizing<[u8; 32]>,
    device_name: String,
    device_key: DeviceKey,
}

impl LoginAttempt {
    pub fn start(
        username: &str,
        server_password: &str,
        secret_key: &SecretKey,
        device_name: &str,
    ) -> Result<(Self, LoginStartRequest), CoreError> {
        let username = check_username(username)?;
        let stretched = sign_in_password(server_password, secret_key);
        let started = ClientLogin::<Suite>::start(&mut OsRandom, stretched.as_slice())
            .or(Err(CoreError::BadServerMessage))?;
        let device_key = DeviceKey::generate();
        let request = LoginStartRequest {
            username: username.clone(),
            device_name: device_name.to_owned(),
            device_public_key: Blob(device_key.public_key().to_vec()),
            message: Blob(started.message.serialize().to_vec()),
        };
        let attempt = Self {
            state: started.state,
            username,
            stretched,
            device_name: device_name.to_owned(),
            device_key,
        };
        Ok((attempt, request))
    }

    pub fn finish(
        self,
        response: &LoginStartResponse,
    ) -> Result<(LoginFinishRequest, DeviceKey), CoreError> {
        let message = CredentialResponse::<Suite>::deserialize(&response.message.0)
            .or(Err(CoreError::BadServerMessage))?;
        let context = sign_in_context(&self.device_key.public_key(), &self.device_name);
        let parameters =
            ClientLoginFinishParameters::new(Some(&context), identifiers(&self.username), None);
        let finished = self
            .state
            .finish(
                &mut OsRandom,
                self.stretched.as_slice(),
                message,
                parameters,
            )
            .map_err(|error| match error {
                ProtocolError::InvalidLoginError => CoreError::SignInRefused,
                _ => CoreError::BadServerMessage,
            })?;
        let request = LoginFinishRequest {
            login_id: response.login_id,
            message: Blob(finished.message.serialize().to_vec()),
        };
        Ok((request, self.device_key))
    }
}

#[derive(Debug, Clone)]
pub struct SignedIn {
    session: SessionId,
    device_key: DeviceKey,
}

impl SignedIn {
    #[must_use]
    pub fn new(response: &LoginFinishResponse, device_key: DeviceKey) -> Self {
        Self {
            session: response.session_id,
            device_key,
        }
    }

    #[must_use]
    pub fn session(&self) -> SessionId {
        self.session
    }

    #[must_use]
    pub fn authorization(&self, now_ms: u64, parts: &RequestParts<'_>) -> String {
        self.device_key
            .sign(self.session, now_ms, parts)
            .to_header()
    }

    #[must_use]
    pub fn sealed(&self, key: &VaultKey, vault_id: VaultId, username: &str) -> Blob {
        let mut plaintext = Zeroizing::new(self.session.as_bytes().to_vec());
        let secret = self.device_key.to_bytes();
        plaintext.extend_from_slice(secret.as_slice());
        let wrap_key = key.device_wrap_key(vault_id);
        Blob(seal(
            &wrap_key,
            &sealed_context(vault_id, username),
            &plaintext,
        ))
    }

    pub fn open(
        key: &VaultKey,
        vault_id: VaultId,
        username: &str,
        sealed: &Blob,
    ) -> Result<Self, CoreError> {
        let wrap_key = key.device_wrap_key(vault_id);
        let plaintext = open(&wrap_key, &sealed_context(vault_id, username), &sealed.0);
        plaintext
            .as_ref()
            .and_then(|bytes| bytes.split_first_chunk::<SESSION_BYTES>())
            .and_then(|(session, device_key)| {
                let device_bytes: Zeroizing<[u8; 32]> = Zeroizing::new(device_key.try_into().ok()?);
                Some(Self {
                    session: SessionId::from_bytes(*session),
                    device_key: DeviceKey::from_bytes(&device_bytes),
                })
            })
            .ok_or(CoreError::WrongCredentials)
    }
}

pub struct PasswordChangeAttempt {
    login_state: ClientLogin<Suite>,
    registration_state: ClientRegistration<Suite>,
    username: String,
    current_stretched: Zeroizing<[u8; 32]>,
    next_stretched: Zeroizing<[u8; 32]>,
}

impl PasswordChangeAttempt {
    pub fn start(
        username: &str,
        current_server_password: &str,
        current_secret_key: &SecretKey,
        next_server_password: &str,
        next_secret_key: &SecretKey,
    ) -> Result<(Self, PasswordChangeStartRequest), CoreError> {
        let username = check_username(username)?;
        check_server_password(next_server_password)?;
        let current_stretched = sign_in_password(current_server_password, current_secret_key);
        let next_stretched = sign_in_password(next_server_password, next_secret_key);
        let started_login =
            ClientLogin::<Suite>::start(&mut OsRandom, current_stretched.as_slice())
                .or(Err(CoreError::BadServerMessage))?;
        let started_registration =
            ClientRegistration::<Suite>::start(&mut OsRandom, next_stretched.as_slice())
                .or(Err(CoreError::BadServerMessage))?;
        let request = PasswordChangeStartRequest {
            current_message: Blob(started_login.message.serialize().to_vec()),
            next_message: Blob(started_registration.message.serialize().to_vec()),
        };
        let attempt = Self {
            login_state: started_login.state,
            registration_state: started_registration.state,
            username,
            current_stretched,
            next_stretched,
        };
        Ok((attempt, request))
    }

    pub fn finish(
        self,
        session: SessionId,
        response: &PasswordChangeStartResponse,
        revoke_other_devices: bool,
    ) -> Result<PasswordChangeFinishRequest, CoreError> {
        let current_response =
            CredentialResponse::<Suite>::deserialize(&response.current_message.0)
                .or(Err(CoreError::BadServerMessage))?;
        let next_response = RegistrationResponse::<Suite>::deserialize(&response.next_message.0)
            .or(Err(CoreError::BadServerMessage))?;
        let context = password_change_context(session);
        let login_parameters =
            ClientLoginFinishParameters::new(Some(&context), identifiers(&self.username), None);
        let finished_login = self
            .login_state
            .finish(
                &mut OsRandom,
                self.current_stretched.as_slice(),
                current_response,
                login_parameters,
            )
            .map_err(|error| match error {
                ProtocolError::InvalidLoginError => CoreError::SignInRefused,
                _ => CoreError::BadServerMessage,
            })?;
        let finished_registration = self
            .registration_state
            .finish(
                &mut OsRandom,
                self.next_stretched.as_slice(),
                next_response,
                ClientRegistrationFinishParameters::new(identifiers(&self.username), None),
            )
            .or(Err(CoreError::BadServerMessage))?;
        Ok(PasswordChangeFinishRequest {
            change_id: response.change_id,
            current_message: Blob(finished_login.message.serialize().to_vec()),
            next_message: Blob(finished_registration.message.serialize().to_vec()),
            revoke_other_devices,
        })
    }
}

fn sealed_context(vault_id: VaultId, username: &str) -> Vec<u8> {
    framed(
        "keepsake/v1/device-sign-in",
        &[vault_id.as_bytes(), username.as_bytes()],
    )
}

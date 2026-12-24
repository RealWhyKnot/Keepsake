use keepsake_core::{
    Content, KdfStrength, LoginAttempt, PasswordChangeAttempt, RegistrationAttempt, SecretKey,
    SignedIn, VaultKey, check_new_passwords, create_vault, rewrap_vault, rotate_contents,
    unlock_vault,
};
use keepsake_protocol::{DeviceKey, ItemId, SessionId, VaultId};
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::wasm_bindgen;

use crate::codec::{read, write};

#[wasm_bindgen(js_name = newSecretKey)]
#[must_use]
pub fn new_secret_key() -> String {
    SecretKey::generate().to_text().to_string()
}

#[wasm_bindgen(js_name = checkSecretKey)]
pub fn check_secret_key(secret_key: &str) -> Result<String, JsError> {
    Ok(SecretKey::parse(secret_key)?.to_text().to_string())
}

#[wasm_bindgen(js_name = checkNewPasswords)]
pub fn check_passwords(server_password: &str, master_password: &str) -> Result<(), JsError> {
    Ok(check_new_passwords(server_password, master_password)?)
}

#[wasm_bindgen(getter_with_clone)]
pub struct NewVault {
    pub header: String,
    pub key: Vec<u8>,
}

#[wasm_bindgen(js_name = createVault)]
pub fn new_vault(master_password: &str, secret_key: &str) -> Result<NewVault, JsError> {
    let secret_key = SecretKey::parse(secret_key)?;
    let (header, key) = create_vault(master_password, &secret_key, KdfStrength::STANDARD)?;
    Ok(NewVault {
        header: write(&header)?,
        key: key.as_bytes().to_vec(),
    })
}

#[wasm_bindgen(js_name = unlockVault)]
pub fn unlock(header: &str, master_password: &str, secret_key: &str) -> Result<Vec<u8>, JsError> {
    let secret_key = SecretKey::parse(secret_key)?;
    let key = unlock_vault(&read(header)?, master_password, &secret_key)?;
    Ok(key.as_bytes().to_vec())
}

#[wasm_bindgen(js_name = rewrapVault)]
pub fn rewrap(
    header: &str,
    old_master_password: &str,
    new_master_password: &str,
    secret_key: &str,
) -> Result<String, JsError> {
    let header = rewrap_vault(
        &read(header)?,
        old_master_password,
        new_master_password,
        &SecretKey::parse(secret_key)?,
        KdfStrength::STANDARD,
    )?;
    write(&header)
}

#[wasm_bindgen(getter_with_clone)]
pub struct RotatedVault {
    pub header: String,
    pub key: Vec<u8>,
    pub pushes: String,
    pub cached: String,
}

#[wasm_bindgen(js_name = rotateVault)]
pub fn rotate_vault(
    contents: &str,
    new_master_password: &str,
    new_secret_key: &str,
) -> Result<RotatedVault, JsError> {
    let contents: Vec<(ItemId, Content)> = read(contents)?;
    let secret_key = SecretKey::parse(new_secret_key)?;
    let rotated = rotate_contents(
        contents.iter().map(|(id, content)| (*id, content)),
        new_master_password,
        &secret_key,
        KdfStrength::STANDARD,
    )?;
    Ok(RotatedVault {
        header: write(&rotated.header)?,
        key: rotated.key.as_bytes().to_vec(),
        pushes: write(&rotated.pushes)?,
        cached: write(&rotated.cached)?,
    })
}

#[wasm_bindgen]
pub struct PasswordChange {
    attempt: PasswordChangeAttempt,
    request: String,
}

#[wasm_bindgen]
impl PasswordChange {
    #[wasm_bindgen(constructor)]
    pub fn new(
        username: &str,
        current_server_password: &str,
        current_secret_key: &str,
        next_server_password: &str,
        next_secret_key: &str,
    ) -> Result<Self, JsError> {
        let current_secret = SecretKey::parse(current_secret_key)?;
        let next_secret = SecretKey::parse(next_secret_key)?;
        let (attempt, request) = PasswordChangeAttempt::start(
            username,
            current_server_password,
            &current_secret,
            next_server_password,
            &next_secret,
        )?;
        Ok(Self {
            attempt,
            request: write(&request)?,
        })
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn request(&self) -> String {
        self.request.clone()
    }

    pub fn finish(
        self,
        session: &str,
        response: &str,
        revoke_other_devices: bool,
    ) -> Result<String, JsError> {
        let session: SessionId = session.parse()?;
        write(
            &self
                .attempt
                .finish(session, &read(response)?, revoke_other_devices)?,
        )
    }
}

#[wasm_bindgen]
pub struct Registration {
    attempt: RegistrationAttempt,
    request: String,
}

#[wasm_bindgen]
impl Registration {
    #[wasm_bindgen(constructor)]
    pub fn new(
        invite: &str,
        username: &str,
        server_password: &str,
        secret_key: &str,
    ) -> Result<Self, JsError> {
        let secret_key = SecretKey::parse(secret_key)?;
        let (attempt, request) =
            RegistrationAttempt::start(invite, username, server_password, &secret_key)?;
        Ok(Self {
            attempt,
            request: write(&request)?,
        })
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn request(&self) -> String {
        self.request.clone()
    }

    pub fn finish(self, response: &str) -> Result<String, JsError> {
        write(&self.attempt.finish(&read(response)?)?)
    }
}

#[wasm_bindgen]
pub struct Login {
    attempt: LoginAttempt,
    request: String,
}

#[wasm_bindgen]
impl Login {
    #[wasm_bindgen(constructor)]
    pub fn new(
        username: &str,
        server_password: &str,
        secret_key: &str,
        device_name: &str,
    ) -> Result<Self, JsError> {
        let secret_key = SecretKey::parse(secret_key)?;
        let (attempt, request) =
            LoginAttempt::start(username, server_password, &secret_key, device_name)?;
        Ok(Self {
            attempt,
            request: write(&request)?,
        })
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn request(&self) -> String {
        self.request.clone()
    }

    pub fn finish(self, response: &str) -> Result<LoginProof, JsError> {
        let (request, device_key) = self.attempt.finish(&read(response)?)?;
        Ok(LoginProof {
            request: write(&request)?,
            device_key,
        })
    }
}

#[wasm_bindgen]
pub struct LoginProof {
    request: String,
    device_key: DeviceKey,
}

#[wasm_bindgen]
impl LoginProof {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn request(&self) -> String {
        self.request.clone()
    }

    #[wasm_bindgen(js_name = signedIn)]
    pub fn signed_in(self, response: &str) -> Result<DeviceSignIn, JsError> {
        Ok(DeviceSignIn(SignedIn::new(
            &read(response)?,
            self.device_key,
        )))
    }
}

#[wasm_bindgen]
pub struct DeviceSignIn(pub(crate) SignedIn);

#[wasm_bindgen]
impl DeviceSignIn {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn session(&self) -> String {
        self.0.session().to_string()
    }

    pub fn open(key: &[u8], vault_id: &str, username: &str, sealed: &str) -> Result<Self, JsError> {
        let vault_id: VaultId = vault_id.parse()?;
        Ok(Self(SignedIn::open(
            &vault_key(key)?,
            vault_id,
            username,
            &read(sealed)?,
        )?))
    }

    pub fn sealed(&self, key: &[u8], vault_id: &str, username: &str) -> Result<String, JsError> {
        let vault_id: VaultId = vault_id.parse()?;
        write(&self.0.sealed(&vault_key(key)?, vault_id, username))
    }

    #[must_use]
    pub fn authorization(
        &self,
        method: &str,
        path_and_query: &str,
        body: &[u8],
        now_ms: u64,
    ) -> String {
        let parts = keepsake_protocol::RequestParts {
            method,
            path_and_query,
            body,
        };
        self.0.authorization(now_ms, &parts)
    }
}

pub(crate) fn vault_key(bytes: &[u8]) -> Result<VaultKey, JsError> {
    bytes
        .try_into()
        .map(VaultKey::from_bytes)
        .or(Err(JsError::new("a vault key is 32 bytes")))
}

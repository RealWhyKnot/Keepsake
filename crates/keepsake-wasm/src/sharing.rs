use keepsake_core::{
    Content, SharingIdentity, new_shared_vault_key, open_shared_vault_name, rotate_shared_contents,
    seal_shared_vault_name, sharing_fingerprint,
};
use keepsake_protocol::wire::{SharedRole, UserPublicKeysResponse};
use keepsake_protocol::{Blob, ItemId, VaultId};
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::wasm_bindgen;

use crate::codec::{read, write};
use crate::keys::vault_key;

#[wasm_bindgen]
pub struct SharingKey(SharingIdentity);

#[wasm_bindgen]
impl SharingKey {
    #[must_use]
    pub fn generate() -> Self {
        Self(SharingIdentity::generate())
    }

    pub fn open(
        personal_key: &[u8],
        personal_vault_id: &str,
        username: &str,
        stored: &str,
    ) -> Result<Self, JsError> {
        let vault_id: VaultId = personal_vault_id.parse()?;
        let identity = SharingIdentity::open(
            &vault_key(personal_key)?,
            vault_id,
            username,
            &read(stored)?,
        )?;
        Ok(Self(identity))
    }

    pub fn sealed(
        &self,
        personal_key: &[u8],
        personal_vault_id: &str,
        username: &str,
    ) -> Result<String, JsError> {
        let vault_id: VaultId = personal_vault_id.parse()?;
        write(&self.0.sealed(&vault_key(personal_key)?, vault_id, username))
    }

    #[wasm_bindgen(getter, js_name = exchangePublic)]
    #[must_use]
    pub fn exchange_public(&self) -> String {
        Blob(self.0.exchange_public().to_vec()).to_text()
    }

    #[wasm_bindgen(getter, js_name = signingPublic)]
    #[must_use]
    pub fn signing_public(&self) -> String {
        Blob(self.0.signing_public().to_vec()).to_text()
    }

    #[must_use]
    pub fn fingerprint(&self, username: &str) -> String {
        self.0.fingerprint(username)
    }

    #[wasm_bindgen(js_name = sealEnvelope)]
    pub fn seal_envelope(
        &self,
        sender_username: &str,
        vault_id: &str,
        epoch: u64,
        shared_key: &[u8],
        recipient: &str,
        role: &str,
    ) -> Result<String, JsError> {
        let vault_id: VaultId = vault_id.parse()?;
        let recipient: UserPublicKeysResponse = read(recipient)?;
        let role = SharedRole::from_db(role).ok_or_else(|| JsError::new("Unknown role."))?;
        let envelope = self.0.seal_member_envelope(
            sender_username,
            vault_id,
            epoch,
            &vault_key(shared_key)?,
            &recipient,
            role,
        )?;
        write(&envelope)
    }

    #[wasm_bindgen(js_name = openEnvelope)]
    pub fn open_envelope(
        &self,
        recipient_username: &str,
        vault_id: &str,
        envelope: &str,
    ) -> Result<Vec<u8>, JsError> {
        let vault_id: VaultId = vault_id.parse()?;
        let key = self
            .0
            .open_member_envelope(recipient_username, vault_id, &read(envelope)?)?;
        Ok(key.as_bytes().to_vec())
    }
}

#[wasm_bindgen(js_name = newVaultId)]
#[must_use]
pub fn new_vault_id() -> String {
    VaultId::random().to_string()
}

#[wasm_bindgen(js_name = newSharedVaultKey)]
#[must_use]
pub fn make_shared_vault_key() -> Vec<u8> {
    new_shared_vault_key().as_bytes().to_vec()
}

#[wasm_bindgen(js_name = sealSharedName)]
pub fn seal_shared_name(
    key: &[u8],
    vault_id: &str,
    epoch: u64,
    name: &str,
) -> Result<String, JsError> {
    let vault_id: VaultId = vault_id.parse()?;
    let blob = seal_shared_vault_name(&vault_key(key)?, vault_id, epoch, name)?;
    Ok(blob.to_text())
}

#[wasm_bindgen(js_name = openSharedName)]
pub fn open_shared_name(
    key: &[u8],
    vault_id: &str,
    epoch: u64,
    name_blob: &str,
) -> Result<String, JsError> {
    let vault_id: VaultId = vault_id.parse()?;
    let blob = Blob::from_text(name_blob)
        .ok_or_else(|| JsError::new("The shared vault name couldn't be read."))?;
    Ok(open_shared_vault_name(
        &vault_key(key)?,
        vault_id,
        epoch,
        &blob,
    )?)
}

#[wasm_bindgen(js_name = userFingerprint)]
pub fn user_fingerprint(
    username: &str,
    exchange_public: &str,
    signing_public: &str,
) -> Result<String, JsError> {
    let exchange: [u8; 32] = Blob::from_text(exchange_public)
        .and_then(|blob| blob.to_array())
        .ok_or_else(|| JsError::new("Invalid exchange public key."))?;
    let signing: [u8; 32] = Blob::from_text(signing_public)
        .and_then(|blob| blob.to_array())
        .ok_or_else(|| JsError::new("Invalid signing public key."))?;
    Ok(sharing_fingerprint(username, &exchange, &signing))
}

#[wasm_bindgen(getter_with_clone)]
pub struct RotatedSharedVault {
    pub key: Vec<u8>,
    pub pushes: String,
    pub cached: String,
}

#[wasm_bindgen(js_name = rotateSharedVault)]
pub fn rotate_shared_vault_js(
    vault_id: &str,
    contents: &str,
) -> Result<RotatedSharedVault, JsError> {
    let vault_id: VaultId = vault_id.parse()?;
    let contents: Vec<(ItemId, Content)> = read(contents)?;
    let (key, pushes, cached) = rotate_shared_contents(
        vault_id,
        contents.iter().map(|(id, content)| (*id, content)),
    )?;
    Ok(RotatedSharedVault {
        key: key.as_bytes().to_vec(),
        pushes: write(&pushes)?,
        cached: write(&cached)?,
    })
}

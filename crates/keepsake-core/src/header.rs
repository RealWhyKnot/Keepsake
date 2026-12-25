use argon2::{Algorithm, Argon2, Params, Version};
use hkdf::Hkdf;
use hmac::{Hmac, KeyInit, Mac};
use keepsake_protocol::wire::{
    KdfSettings, LEAST_KDF_MEMORY_KIB, LEAST_KDF_PASSES, VAULT_HEADER_SALT_BYTES, VaultHeader,
};
use keepsake_protocol::{Blob, VaultId, framed, random_bytes};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::error::CoreError;
use crate::seal::{KEY_BYTES, open_key, seal};
use crate::secrets::{SecretKey, check_master_password, normalized};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfStrength {
    pub memory_kib: u32,
    pub passes: u32,
}

impl KdfStrength {
    pub const STANDARD: Self = Self {
        memory_kib: 262_144,
        passes: 3,
    };

    pub const LEAST: Self = Self {
        memory_kib: LEAST_KDF_MEMORY_KIB,
        passes: LEAST_KDF_PASSES,
    };

    fn with_new_salt(self) -> KdfSettings {
        KdfSettings {
            memory_kib: self.memory_kib,
            passes: self.passes,
            lanes: 1,
            salt: Blob(random_bytes::<VAULT_HEADER_SALT_BYTES>().to_vec()),
        }
    }
}

#[derive(Clone)]
pub struct VaultKey(Zeroizing<[u8; KEY_BYTES]>);

impl VaultKey {
    #[must_use]
    pub fn from_bytes(bytes: [u8; KEY_BYTES]) -> Self {
        Self(Zeroizing::new(bytes))
    }

    #[must_use]
    pub fn as_bytes(&self) -> &[u8; KEY_BYTES] {
        &self.0
    }

    pub(crate) fn item_wrap_key(&self, vault_id: VaultId) -> Zeroizing<[u8; KEY_BYTES]> {
        self.derive_subkey(vault_id, b"keepsake/v1/subkey/item-wrap")
    }

    pub(crate) fn device_wrap_key(&self, vault_id: VaultId) -> Zeroizing<[u8; KEY_BYTES]> {
        self.derive_subkey(vault_id, b"keepsake/v1/subkey/device-wrap")
    }

    pub(crate) fn header_auth_key(&self, vault_id: VaultId) -> Zeroizing<[u8; KEY_BYTES]> {
        self.derive_subkey(vault_id, b"keepsake/v1/subkey/header-auth")
    }

    pub(crate) fn local_state_key(&self, vault_id: VaultId) -> Zeroizing<[u8; KEY_BYTES]> {
        self.derive_subkey(vault_id, b"keepsake/v1/subkey/local-state")
    }

    pub(crate) fn sharing_identity_key(&self, vault_id: VaultId) -> Zeroizing<[u8; KEY_BYTES]> {
        self.derive_subkey(vault_id, b"keepsake/v1/subkey/sharing-identity")
    }

    pub(crate) fn shared_name_key(&self, vault_id: VaultId) -> Zeroizing<[u8; KEY_BYTES]> {
        self.derive_subkey(vault_id, b"keepsake/v1/subkey/shared-name")
    }

    fn derive_subkey(&self, vault_id: VaultId, label: &[u8]) -> Zeroizing<[u8; KEY_BYTES]> {
        let mut subkey = Zeroizing::new([0_u8; KEY_BYTES]);
        Hkdf::<Sha256>::new(Some(vault_id.as_bytes()), self.0.as_slice())
            .expand(label, subkey.as_mut_slice())
            .expect("32 bytes is a valid HKDF-SHA256 output length");
        subkey
    }
}

impl std::fmt::Debug for VaultKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("VaultKey([redacted])")
    }
}

pub fn create_vault(
    master_password: &str,
    secret_key: &SecretKey,
    strength: KdfStrength,
) -> Result<(VaultHeader, VaultKey), CoreError> {
    check_master_password(master_password)?;
    let key = VaultKey::from_bytes(random_bytes());
    let header = wrap(
        VaultId::random(),
        1,
        &key,
        master_password,
        secret_key,
        strength,
    )?;
    Ok((header, key))
}

pub fn unlock_vault(
    header: &VaultHeader,
    master_password: &str,
    secret_key: &SecretKey,
) -> Result<VaultKey, CoreError> {
    if !header.kdf.is_safe() {
        return Err(CoreError::UnsafeKeySettings);
    }
    if !header.is_well_formed() {
        return Err(CoreError::TamperedHeader);
    }
    let wrapping_key = wrapping_key(
        master_password,
        secret_key,
        header.vault_id,
        header.rev,
        &header.kdf,
    )?;
    let context = header_context(header.vault_id, header.rev, &header.kdf);
    let key = open_key(&wrapping_key, &context, &header.wrapped_key.0)
        .map(VaultKey)
        .ok_or(CoreError::WrongCredentials)?;
    verify_header(&key, header.vault_id, header)?;
    Ok(key)
}

pub fn verify_header(
    key: &VaultKey,
    vault_id: VaultId,
    header: &VaultHeader,
) -> Result<(), CoreError> {
    if header.vault_id != vault_id || !header.is_well_formed() {
        return Err(CoreError::TamperedHeader);
    }
    let auth_key = key.header_auth_key(vault_id);
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(auth_key.as_slice())
        .expect("HMAC accepts a 32-byte key");
    mac.update(&header_auth_message(
        header.vault_id,
        header.rev,
        &header.kdf,
        &header.wrapped_key.0,
    ));
    mac.verify_slice(&header.header_auth.0)
        .or(Err(CoreError::TamperedHeader))
}

pub fn rewrap_vault(
    header: &VaultHeader,
    old_master_password: &str,
    new_master_password: &str,
    secret_key: &SecretKey,
    strength: KdfStrength,
) -> Result<VaultHeader, CoreError> {
    check_master_password(new_master_password)?;
    let key = unlock_vault(header, old_master_password, secret_key)?;
    let next_rev = header.rev.checked_add(1).ok_or(CoreError::TamperedHeader)?;
    wrap(
        header.vault_id,
        next_rev,
        &key,
        new_master_password,
        secret_key,
        strength,
    )
}

#[must_use]
pub fn local_state_tag(
    key: &VaultKey,
    vault_id: VaultId,
    server: &str,
    username: &str,
    header_rev: u64,
    cursor: u64,
) -> Blob {
    let state_key = key.local_state_key(vault_id);
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(state_key.as_slice())
        .expect("HMAC accepts a 32-byte key");
    mac.update(&local_state_message(
        vault_id, server, username, header_rev, cursor,
    ));
    Blob(mac.finalize().into_bytes().to_vec())
}

pub fn verify_local_state_tag(
    key: &VaultKey,
    vault_id: VaultId,
    server: &str,
    username: &str,
    header_rev: u64,
    cursor: u64,
    tag: &Blob,
) -> Result<(), CoreError> {
    let state_key = key.local_state_key(vault_id);
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(state_key.as_slice())
        .expect("HMAC accepts a 32-byte key");
    mac.update(&local_state_message(
        vault_id, server, username, header_rev, cursor,
    ));
    mac.verify_slice(&tag.0).or(Err(CoreError::TamperedState))
}

fn wrap(
    vault_id: VaultId,
    rev: u64,
    key: &VaultKey,
    master_password: &str,
    secret_key: &SecretKey,
    strength: KdfStrength,
) -> Result<VaultHeader, CoreError> {
    let kdf = strength.with_new_salt();
    let wrapping_key = wrapping_key(master_password, secret_key, vault_id, rev, &kdf)?;
    let context = header_context(vault_id, rev, &kdf);
    let wrapped_key = Blob(seal(&wrapping_key, &context, key.as_bytes()));
    let auth_key = key.header_auth_key(vault_id);
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(auth_key.as_slice())
        .expect("HMAC accepts a 32-byte key");
    mac.update(&header_auth_message(vault_id, rev, &kdf, &wrapped_key.0));
    let header_auth = Blob(mac.finalize().into_bytes().to_vec());
    Ok(VaultHeader {
        vault_id,
        rev,
        kdf,
        wrapped_key,
        header_auth,
    })
}

fn header_context(vault_id: VaultId, rev: u64, kdf: &KdfSettings) -> Vec<u8> {
    framed(
        "keepsake/v1/vault-key",
        &[
            vault_id.as_bytes(),
            &rev.to_be_bytes(),
            &kdf.memory_kib.to_be_bytes(),
            &kdf.passes.to_be_bytes(),
            &kdf.lanes.to_be_bytes(),
            &kdf.salt.0,
        ],
    )
}

fn header_auth_message(
    vault_id: VaultId,
    rev: u64,
    kdf: &KdfSettings,
    wrapped_key: &[u8],
) -> Vec<u8> {
    framed(
        "keepsake/v1/header-auth",
        &[
            vault_id.as_bytes(),
            &rev.to_be_bytes(),
            &kdf.memory_kib.to_be_bytes(),
            &kdf.passes.to_be_bytes(),
            &kdf.lanes.to_be_bytes(),
            &kdf.salt.0,
            wrapped_key,
        ],
    )
}

fn local_state_message(
    vault_id: VaultId,
    server: &str,
    username: &str,
    header_rev: u64,
    cursor: u64,
) -> Vec<u8> {
    framed(
        "keepsake/v1/local-state",
        &[
            vault_id.as_bytes(),
            server.as_bytes(),
            username.as_bytes(),
            &header_rev.to_be_bytes(),
            &cursor.to_be_bytes(),
        ],
    )
}

fn wrapping_key(
    master_password: &str,
    secret_key: &SecretKey,
    vault_id: VaultId,
    rev: u64,
    kdf: &KdfSettings,
) -> Result<Zeroizing<[u8; KEY_BYTES]>, CoreError> {
    if !kdf.is_safe() {
        return Err(CoreError::UnsafeKeySettings);
    }
    let params = Params::new(kdf.memory_kib, kdf.passes, kdf.lanes, Some(KEY_BYTES))
        .or(Err(CoreError::UnsafeKeySettings))?;
    let argon = Argon2::new_with_secret(
        secret_key.as_bytes(),
        Algorithm::Argon2id,
        Version::V0x13,
        params,
    )
    .or(Err(CoreError::UnsafeKeySettings))?;
    let mut master_key = Zeroizing::new([0_u8; KEY_BYTES]);
    argon
        .hash_password_into(
            normalized(master_password).as_bytes(),
            &kdf.salt.0,
            master_key.as_mut_slice(),
        )
        .or(Err(CoreError::UnsafeKeySettings))?;
    let mut wrapping_key = Zeroizing::new([0_u8; KEY_BYTES]);
    let info = framed(
        "keepsake/v1/vault-key-wrap",
        &[vault_id.as_bytes(), &rev.to_be_bytes()],
    );
    Hkdf::<Sha256>::new(Some(&kdf.salt.0), master_key.as_slice())
        .expand(&info, wrapping_key.as_mut_slice())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    Ok(wrapping_key)
}

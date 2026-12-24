use data_encoding::BASE32_NOPAD;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use keepsake_protocol::wire::{
    AccountKeysRequest, AccountKeysResponse, ItemPush, SharedMemberEnvelope, SharedRole,
    UserPublicKeysResponse,
};
use keepsake_protocol::{Blob, ItemId, PUBLIC_KEY_BYTES, VaultId, framed, random_bytes};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

use crate::content::{Content, seal_item};
use crate::error::CoreError;
use crate::header::VaultKey;
use crate::seal::{KEY_BYTES, open, open_key, seal};
use crate::vault::{CachedItem, CachedVersion};

const LONGEST_SHARED_NAME: usize = 128;

pub struct SharingIdentity {
    exchange: StaticSecret,
    signing: SigningKey,
}

impl std::fmt::Debug for SharingIdentity {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SharingIdentity([redacted])")
    }
}

impl SharingIdentity {
    #[must_use]
    pub fn generate() -> Self {
        let exchange_bytes = Zeroizing::new(random_bytes::<32>());
        let signing_bytes = Zeroizing::new(random_bytes::<32>());
        Self {
            exchange: StaticSecret::from(*exchange_bytes),
            signing: SigningKey::from_bytes(&signing_bytes),
        }
    }

    #[must_use]
    pub fn exchange_public(&self) -> [u8; PUBLIC_KEY_BYTES] {
        PublicKey::from(&self.exchange).to_bytes()
    }

    #[must_use]
    pub fn signing_public(&self) -> [u8; PUBLIC_KEY_BYTES] {
        self.signing.verifying_key().to_bytes()
    }

    #[must_use]
    pub fn fingerprint(&self, username: &str) -> String {
        sharing_fingerprint(username, &self.exchange_public(), &self.signing_public())
    }

    #[must_use]
    pub fn sealed(
        &self,
        personal_key: &VaultKey,
        personal_vault_id: VaultId,
        username: &str,
    ) -> AccountKeysRequest {
        let mut plaintext = Zeroizing::new(Vec::with_capacity(64));
        plaintext.extend_from_slice(&self.exchange.to_bytes());
        plaintext.extend_from_slice(&self.signing.to_bytes());
        let wrap_key = personal_key.sharing_identity_key(personal_vault_id);
        let context = identity_context(personal_vault_id, username);
        AccountKeysRequest {
            exchange_public: Blob(self.exchange_public().to_vec()),
            signing_public: Blob(self.signing_public().to_vec()),
            sealed_private: Blob(seal(&wrap_key, &context, &plaintext)),
        }
    }

    pub fn open(
        personal_key: &VaultKey,
        personal_vault_id: VaultId,
        username: &str,
        stored: &AccountKeysResponse,
    ) -> Result<Self, CoreError> {
        let wrap_key = personal_key.sharing_identity_key(personal_vault_id);
        let context = identity_context(personal_vault_id, username);
        let plaintext =
            open(&wrap_key, &context, &stored.sealed_private.0).ok_or(CoreError::TamperedHeader)?;
        let (exchange_bytes, signing_slice) = plaintext
            .as_slice()
            .split_first_chunk::<32>()
            .ok_or(CoreError::TamperedHeader)?;
        let signing_bytes: [u8; 32] = signing_slice
            .try_into()
            .or(Err(CoreError::TamperedHeader))?;
        let identity = Self {
            exchange: StaticSecret::from(*exchange_bytes),
            signing: SigningKey::from_bytes(&signing_bytes),
        };
        if identity.exchange_public().as_slice() != stored.exchange_public.0.as_slice()
            || identity.signing_public().as_slice() != stored.signing_public.0.as_slice()
        {
            return Err(CoreError::TamperedHeader);
        }
        Ok(identity)
    }

    pub fn seal_member_envelope(
        &self,
        sender_username: &str,
        vault_id: VaultId,
        epoch: u64,
        shared_key: &VaultKey,
        recipient: &UserPublicKeysResponse,
        role: SharedRole,
    ) -> Result<SharedMemberEnvelope, CoreError> {
        let recipient_exchange = parse_public_key(&recipient.exchange_public)?;
        let _ = parse_signing_key(&recipient.signing_public)?;
        let ephemeral_bytes = Zeroizing::new(random_bytes::<32>());
        let ephemeral = StaticSecret::from(*ephemeral_bytes);
        let ephemeral_public = PublicKey::from(&ephemeral).to_bytes();
        let shared_secret = ephemeral.diffie_hellman(&PublicKey::from(recipient_exchange));
        if !shared_secret.was_contributory() {
            return Err(CoreError::TamperedHeader);
        }
        let sender_signing_public = self.signing_public();
        let spec = EnvelopeSpec {
            vault_id,
            epoch,
            sender_username,
            recipient_username: &recipient.username,
            role,
            ephemeral_public: &ephemeral_public,
            sender_signing: &sender_signing_public,
            recipient_exchange: &recipient_exchange,
        };
        let wrap_key = envelope_wrap_key(&spec, shared_secret.as_bytes());
        let aad = envelope_context(&spec);
        let wrapped_key = seal(&wrap_key, &aad, shared_key.as_bytes());
        let signed_bytes = framed("keepsake/v1/shared-envelope-sig", &[&aad, &wrapped_key]);
        let signature = self.signing.sign(&signed_bytes).to_bytes();
        Ok(SharedMemberEnvelope {
            username: recipient.username.clone(),
            role,
            epoch,
            sender_username: sender_username.to_owned(),
            sender_signing_public: Blob(sender_signing_public.to_vec()),
            ephemeral_public: Blob(ephemeral_public.to_vec()),
            wrapped_key: Blob(wrapped_key),
            signature: Blob(signature.to_vec()),
        })
    }

    pub fn open_member_envelope(
        &self,
        recipient_username: &str,
        vault_id: VaultId,
        envelope: &SharedMemberEnvelope,
    ) -> Result<VaultKey, CoreError> {
        if envelope.username != recipient_username || envelope.epoch == 0 {
            return Err(CoreError::TamperedHeader);
        }
        let sender_signing_bytes = parse_public_key(&envelope.sender_signing_public)?;
        let sender_verifying = parse_signing_key(&envelope.sender_signing_public)?;
        let ephemeral_public = parse_public_key(&envelope.ephemeral_public)?;
        let signature_bytes: [u8; 64] = envelope
            .signature
            .to_array()
            .ok_or(CoreError::TamperedHeader)?;
        let recipient_exchange = self.exchange_public();
        let spec = EnvelopeSpec {
            vault_id,
            epoch: envelope.epoch,
            sender_username: &envelope.sender_username,
            recipient_username,
            role: envelope.role,
            ephemeral_public: &ephemeral_public,
            sender_signing: &sender_signing_bytes,
            recipient_exchange: &recipient_exchange,
        };
        let aad = envelope_context(&spec);
        let signed_bytes = framed(
            "keepsake/v1/shared-envelope-sig",
            &[&aad, &envelope.wrapped_key.0],
        );
        sender_verifying
            .verify_strict(&signed_bytes, &Signature::from_bytes(&signature_bytes))
            .or(Err(CoreError::TamperedHeader))?;
        let shared_secret = self
            .exchange
            .diffie_hellman(&PublicKey::from(ephemeral_public));
        if !shared_secret.was_contributory() {
            return Err(CoreError::TamperedHeader);
        }
        let wrap_key = envelope_wrap_key(&spec, shared_secret.as_bytes());
        let key =
            open_key(&wrap_key, &aad, &envelope.wrapped_key.0).ok_or(CoreError::TamperedHeader)?;
        Ok(VaultKey::from_bytes(*key))
    }
}

#[must_use]
pub fn new_shared_vault_key() -> VaultKey {
    VaultKey::from_bytes(random_bytes())
}

#[must_use]
pub fn sharing_fingerprint(
    username: &str,
    exchange_public: &[u8; PUBLIC_KEY_BYTES],
    signing_public: &[u8; PUBLIC_KEY_BYTES],
) -> String {
    let digest = Sha256::digest(framed(
        "keepsake/v1/sharing-fingerprint",
        &[username.as_bytes(), exchange_public, signing_public],
    ));
    let encoded = BASE32_NOPAD.encode(&digest);
    let trimmed = &encoded[..24];
    let mut formatted = String::with_capacity(29);
    for (index, letter) in trimmed.chars().enumerate() {
        if index > 0 && index % 4 == 0 {
            formatted.push('-');
        }
        formatted.push(letter);
    }
    formatted
}

pub fn seal_shared_vault_name(
    key: &VaultKey,
    vault_id: VaultId,
    epoch: u64,
    name: &str,
) -> Result<Blob, CoreError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > LONGEST_SHARED_NAME {
        return Err(CoreError::TooLarge);
    }
    let name_key = key.shared_name_key(vault_id);
    let context = shared_name_context(vault_id, epoch);
    Ok(Blob(seal(&name_key, &context, trimmed.as_bytes())))
}

pub fn open_shared_vault_name(
    key: &VaultKey,
    vault_id: VaultId,
    epoch: u64,
    name_blob: &Blob,
) -> Result<String, CoreError> {
    let name_key = key.shared_name_key(vault_id);
    let context = shared_name_context(vault_id, epoch);
    let plain = open(&name_key, &context, &name_blob.0).ok_or(CoreError::TamperedHeader)?;
    String::from_utf8(plain.to_vec()).or(Err(CoreError::TamperedHeader))
}

pub fn rotate_shared_contents<'vault>(
    vault_id: VaultId,
    contents: impl IntoIterator<Item = (ItemId, &'vault Content)>,
) -> Result<(VaultKey, Vec<ItemPush>, Vec<CachedItem>), CoreError> {
    let key = new_shared_vault_key();
    let mut pushes = Vec::new();
    let mut cached = Vec::new();
    for (id, content) in contents {
        if matches!(content, Content::Deleted { .. }) {
            continue;
        }
        let blob = seal_item(&key, vault_id, id, 1, content)?;
        pushes.push(ItemPush {
            id,
            rev: 1,
            blob: blob.clone(),
        });
        cached.push(CachedItem {
            id,
            synced: Some(CachedVersion { rev: 1, blob }),
            draft: None,
        });
    }
    Ok((key, pushes, cached))
}

fn identity_context(personal_vault_id: VaultId, username: &str) -> Vec<u8> {
    framed(
        "keepsake/v1/sharing-identity",
        &[personal_vault_id.as_bytes(), username.as_bytes()],
    )
}

fn shared_name_context(vault_id: VaultId, epoch: u64) -> Vec<u8> {
    framed(
        "keepsake/v1/shared-vault-name",
        &[vault_id.as_bytes(), &epoch.to_be_bytes()],
    )
}

struct EnvelopeSpec<'spec> {
    vault_id: VaultId,
    epoch: u64,
    sender_username: &'spec str,
    recipient_username: &'spec str,
    role: SharedRole,
    ephemeral_public: &'spec [u8; 32],
    sender_signing: &'spec [u8; 32],
    recipient_exchange: &'spec [u8; 32],
}

fn envelope_wrap_key(
    spec: &EnvelopeSpec<'_>,
    shared_secret: &[u8; 32],
) -> Zeroizing<[u8; KEY_BYTES]> {
    let mut salt = [0_u8; 24];
    salt[..16].copy_from_slice(spec.vault_id.as_bytes());
    salt[16..].copy_from_slice(&spec.epoch.to_be_bytes());
    let info = framed(
        "keepsake/v1/shared-key-wrap",
        &[
            spec.ephemeral_public,
            spec.recipient_exchange,
            spec.sender_signing,
            spec.recipient_username.as_bytes(),
            spec.role.as_str().as_bytes(),
        ],
    );
    let mut wrap_key = Zeroizing::new([0_u8; KEY_BYTES]);
    Hkdf::<Sha256>::new(Some(&salt), shared_secret)
        .expand(&info, wrap_key.as_mut_slice())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    wrap_key
}

fn envelope_context(spec: &EnvelopeSpec<'_>) -> Vec<u8> {
    framed(
        "keepsake/v1/shared-envelope",
        &[
            spec.vault_id.as_bytes(),
            &spec.epoch.to_be_bytes(),
            spec.sender_username.as_bytes(),
            spec.recipient_username.as_bytes(),
            spec.role.as_str().as_bytes(),
            spec.ephemeral_public,
            spec.sender_signing,
            spec.recipient_exchange,
        ],
    )
}

fn parse_public_key(blob: &Blob) -> Result<[u8; PUBLIC_KEY_BYTES], CoreError> {
    blob.to_array().ok_or(CoreError::TamperedHeader)
}

fn parse_signing_key(blob: &Blob) -> Result<VerifyingKey, CoreError> {
    let bytes = parse_public_key(blob)?;
    let key = VerifyingKey::from_bytes(&bytes).or(Err(CoreError::TamperedHeader))?;
    if key.is_weak() {
        return Err(CoreError::TamperedHeader);
    }
    Ok(key)
}

use keepsake_protocol::wire::LARGEST_ITEM_BYTES;
use keepsake_protocol::{Blob, ItemId, VaultId, framed, random_bytes};
use zeroize::Zeroizing;

use super::model::Content;
use crate::error::CoreError;
use crate::header::VaultKey;
use crate::seal::{SEALED_KEY_BYTES, open, open_key, seal};

const FORMAT: u8 = 1;
const LENGTH_BYTES: usize = 4;
const PADDED_STEP: usize = 1024;

pub(crate) fn seal_item(
    key: &VaultKey,
    vault: VaultId,
    item: ItemId,
    rev: u64,
    content: &Content,
) -> Result<Blob, CoreError> {
    let wrap_key = key.item_wrap_key(vault);
    let key_place = item_context("keepsake/v1/item-key", vault, item, rev);
    let body_place = item_context("keepsake/v1/item-body", vault, item, rev);
    let content_key = Zeroizing::new(random_bytes());
    let mut sealed = vec![FORMAT];
    sealed.extend_from_slice(&seal(&wrap_key, &key_place, content_key.as_slice()));
    sealed.extend_from_slice(&seal(&content_key, &body_place, &padded(content)?));
    if sealed.len() > LARGEST_ITEM_BYTES {
        return Err(CoreError::TooLarge);
    }
    Ok(Blob(sealed))
}

pub(crate) fn open_item(
    key: &VaultKey,
    vault: VaultId,
    item: ItemId,
    rev: u64,
    blob: &Blob,
) -> Result<Content, CoreError> {
    let (format, sealed) = blob.0.split_first().ok_or(CoreError::Tampered { item })?;
    if *format > FORMAT {
        return Err(CoreError::NewerFormat);
    }
    let wrap_key = key.item_wrap_key(vault);
    let key_place = item_context("keepsake/v1/item-key", vault, item, rev);
    let body_place = item_context("keepsake/v1/item-body", vault, item, rev);
    sealed
        .split_at_checked(SEALED_KEY_BYTES)
        .filter(|_| *format == FORMAT)
        .and_then(|(sealed_key, sealed_content)| {
            let item_key = open_key(&wrap_key, &key_place, sealed_key)?;
            let plaintext = open(&item_key, &body_place, sealed_content)?;
            unpadded(&plaintext).and_then(|json| serde_json::from_slice(json).ok())
        })
        .ok_or(CoreError::Tampered { item })
}

fn item_context(label: &str, vault: VaultId, item: ItemId, rev: u64) -> Vec<u8> {
    framed(
        label,
        &[
            &[FORMAT],
            vault.as_bytes(),
            item.as_bytes(),
            &rev.to_be_bytes(),
        ],
    )
}

fn padded(content: &Content) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let json = Zeroizing::new(serde_json::to_vec(content).or(Err(CoreError::TooLarge))?);
    let length = u32::try_from(json.len()).or(Err(CoreError::TooLarge))?;
    let size = (LENGTH_BYTES + json.len()).next_multiple_of(PADDED_STEP);
    let mut plaintext = Zeroizing::new(Vec::with_capacity(size));
    plaintext.extend_from_slice(&length.to_be_bytes());
    plaintext.extend_from_slice(&json);
    plaintext.resize(size, 0);
    Ok(plaintext)
}

fn unpadded(plaintext: &[u8]) -> Option<&[u8]> {
    if plaintext.is_empty() || !plaintext.len().is_multiple_of(PADDED_STEP) {
        return None;
    }
    let (length, rest) = plaintext.split_first_chunk::<LENGTH_BYTES>()?;
    let body_len = usize::try_from(u32::from_be_bytes(*length)).ok()?;
    let (body, padding) = rest.split_at_checked(body_len)?;
    padding.iter().all(|byte| *byte == 0).then_some(body)
}

use keepsake_protocol::wire::{
    ATTACHMENT_CHUNK_OVERHEAD_BYTES, ATTACHMENT_CHUNK_PLAIN_BYTES, LARGEST_ATTACHMENT_BYTES,
};
use keepsake_protocol::{AttachmentId, framed, random_bytes};
use zeroize::Zeroizing;

use crate::error::CoreError;
use crate::seal::{KEY_BYTES, open, seal};

const FORMAT: u8 = 1;

#[must_use]
pub fn new_attachment_key() -> Zeroizing<[u8; KEY_BYTES]> {
    Zeroizing::new(random_bytes())
}

pub fn attachment_chunk_count(size: u64, chunk_size: u32) -> Result<u32, CoreError> {
    if size > LARGEST_ATTACHMENT_BYTES
        || chunk_size == 0
        || usize::try_from(chunk_size).unwrap_or(usize::MAX) > ATTACHMENT_CHUNK_PLAIN_BYTES
    {
        return Err(CoreError::TooLarge);
    }
    if size == 0 {
        return Ok(1);
    }
    let count = size.div_ceil(u64::from(chunk_size));
    u32::try_from(count).or(Err(CoreError::TooLarge))
}

pub fn seal_attachment_chunk(
    key: &[u8; KEY_BYTES],
    id: AttachmentId,
    chunk_index: u32,
    is_final: bool,
    plaintext: &[u8],
) -> Result<Vec<u8>, CoreError> {
    if plaintext.len() > ATTACHMENT_CHUNK_PLAIN_BYTES
        || (!is_final && plaintext.len() != ATTACHMENT_CHUNK_PLAIN_BYTES)
    {
        return Err(CoreError::TooLarge);
    }
    let context = chunk_context(id, chunk_index, is_final);
    Ok(seal(key, &context, plaintext))
}

pub fn open_attachment_chunk(
    key: &[u8; KEY_BYTES],
    id: AttachmentId,
    chunk_index: u32,
    is_final: bool,
    ciphertext: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let max_cipher = ATTACHMENT_CHUNK_PLAIN_BYTES + ATTACHMENT_CHUNK_OVERHEAD_BYTES;
    if ciphertext.len() < ATTACHMENT_CHUNK_OVERHEAD_BYTES
        || ciphertext.len() > max_cipher
        || (!is_final && ciphertext.len() != max_cipher)
    {
        return Err(CoreError::TamperedAttachment { id });
    }
    let context = chunk_context(id, chunk_index, is_final);
    open(key, &context, ciphertext).ok_or(CoreError::TamperedAttachment { id })
}

fn chunk_context(id: AttachmentId, chunk_index: u32, is_final: bool) -> Vec<u8> {
    framed(
        "keepsake/v1/attachment-chunk",
        &[
            &[FORMAT],
            id.as_bytes(),
            &chunk_index.to_be_bytes(),
            &[u8::from(is_final)],
        ],
    )
}

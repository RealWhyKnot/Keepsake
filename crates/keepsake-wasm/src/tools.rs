use keepsake_core::{
    Content, ImportReport, export_kdbx, import_kdbx, new_attachment_key, one_time_code,
    open_attachment_chunk, passphrase, password, seal_attachment_chunk,
};
use keepsake_protocol::{AttachmentId, Blob, ItemId};
use serde::Serialize;
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::wasm_bindgen;

use crate::codec::{read, write};

#[wasm_bindgen(js_name = generatePassword)]
pub fn generate_password(options: &str) -> Result<String, JsError> {
    Ok(password(&read(options)?)?.to_string())
}

#[wasm_bindgen(js_name = generatePassphrase)]
pub fn generate_passphrase(options: &str) -> Result<String, JsError> {
    Ok(passphrase(&read(options)?)?.to_string())
}

#[wasm_bindgen(js_name = oneTimeCode)]
pub fn current_code(setup: &str, now_secs: u64) -> Result<String, JsError> {
    write(&one_time_code(setup, now_secs)?)
}

#[derive(Serialize)]
struct KeePassFile {
    items: Vec<(ItemId, Content)>,
    report: ImportReport,
}

#[wasm_bindgen(js_name = readKeePass)]
pub fn read_keepass(file: &[u8], file_password: &str, now_ms: u64) -> Result<String, JsError> {
    let (items, report) = import_kdbx(file, file_password, now_ms)?;
    write(&KeePassFile { items, report })
}

#[wasm_bindgen(js_name = writeKeePass)]
pub fn write_keepass(contents: &str, file_password: &str) -> Result<Vec<u8>, JsError> {
    let contents: Vec<(ItemId, Content)> = read(contents)?;
    let contents = contents.iter().map(|(id, content)| (*id, content));
    Ok(export_kdbx(contents, file_password)?)
}

#[wasm_bindgen(js_name = newAttachmentId)]
#[must_use]
pub fn new_attachment_id() -> String {
    AttachmentId::random().to_string()
}

#[wasm_bindgen(js_name = newAttachmentKey)]
#[must_use]
pub fn make_attachment_key() -> String {
    Blob(new_attachment_key().to_vec()).to_text()
}

#[wasm_bindgen(js_name = sealAttachmentChunk)]
pub fn seal_chunk(
    key: &str,
    id: &str,
    chunk_index: u32,
    is_final: bool,
    plaintext: &[u8],
) -> Result<String, JsError> {
    let key: [u8; 32] = Blob::from_text(key)
        .and_then(|blob| blob.to_array())
        .ok_or_else(|| JsError::new("An attachment key must be 32 bytes."))?;
    let id: AttachmentId = id.parse()?;
    let sealed = seal_attachment_chunk(&key, id, chunk_index, is_final, plaintext)?;
    Ok(Blob(sealed).to_text())
}

#[wasm_bindgen(js_name = openAttachmentChunk)]
pub fn open_chunk(
    key: &str,
    id: &str,
    chunk_index: u32,
    is_final: bool,
    ciphertext: &str,
) -> Result<Vec<u8>, JsError> {
    let key: [u8; 32] = Blob::from_text(key)
        .and_then(|blob| blob.to_array())
        .ok_or_else(|| JsError::new("An attachment key must be 32 bytes."))?;
    let id: AttachmentId = id.parse()?;
    let cipher = Blob::from_text(ciphertext)
        .ok_or_else(|| JsError::new("The attachment chunk couldn't be read."))?;
    let plain = open_attachment_chunk(&key, id, chunk_index, is_final, &cipher.0)?;
    Ok(plain.to_vec())
}

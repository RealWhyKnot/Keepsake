use keepsake_core::{
    Content, ImportReport, export_kdbx, import_kdbx, one_time_code, passphrase, password,
};
use keepsake_protocol::ItemId;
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

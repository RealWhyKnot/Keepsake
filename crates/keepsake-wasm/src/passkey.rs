use keepsake_core::{
    CreatePasskeyRequest, PasskeyCredential, assert_passkey, create_passkey, validate_rp_id,
};
use keepsake_protocol::Blob;
use serde::Deserialize;
use wasm_bindgen::prelude::*;

use crate::codec::{read, write};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssertPasskeyInput {
    origin: String,
    rp_id: Option<String>,
    credential: PasskeyCredential,
    challenge: Blob,
}

#[wasm_bindgen(js_name = validatePasskeyRpId)]
pub fn validate_passkey_rp_id(origin: &str, rp_id: &str) -> Result<String, JsError> {
    let rp = (!rp_id.is_empty()).then_some(rp_id);
    let (_, effective) = validate_rp_id(origin, rp)?;
    Ok(effective)
}

#[wasm_bindgen(js_name = createPasskey)]
pub fn create_passkey_wasm(request: &str) -> Result<String, JsError> {
    let input: CreatePasskeyRequest = read(request)?;
    write(&create_passkey(&input)?)
}

#[wasm_bindgen(js_name = assertPasskey)]
pub fn assert_passkey_wasm(request: &str) -> Result<String, JsError> {
    let input: AssertPasskeyInput = read(request)?;
    write(&assert_passkey(
        &input.origin,
        input.rp_id.as_deref(),
        &input.credential,
        &input.challenge.0,
    )?)
}

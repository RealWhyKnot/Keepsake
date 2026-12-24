use serde::Serialize;
use serde::de::DeserializeOwned;
use wasm_bindgen::JsError;

pub(crate) fn read<Value: DeserializeOwned>(json: &str) -> Result<Value, JsError> {
    serde_json::from_str(json).map_err(|error| JsError::new(&format!("unreadable input: {error}")))
}

pub(crate) fn write<Value: Serialize + ?Sized>(value: &Value) -> Result<String, JsError> {
    serde_json::to_string(value).map_err(JsError::from)
}

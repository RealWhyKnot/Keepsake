mod export;
mod import;

pub use export::export_kdbx;
pub use import::{ImportReport, import_kdbx};

const EXTRA_URL_PREFIX: &str = "KP2A_URL";
const KPEX_PASSKEY_CREDENTIAL_ID: &str = "KPEX_PASSKEY_CREDENTIAL_ID";
const KPEX_PASSKEY_PRIVATE_KEY_PEM: &str = "KPEX_PASSKEY_PRIVATE_KEY_PEM";
const KPEX_PASSKEY_RELYING_PARTY: &str = "KPEX_PASSKEY_RELYING_PARTY";
const KPEX_PASSKEY_USERNAME: &str = "KPEX_PASSKEY_USERNAME";
const KPEX_PASSKEY_USER_HANDLE: &str = "KPEX_PASSKEY_USER_HANDLE";

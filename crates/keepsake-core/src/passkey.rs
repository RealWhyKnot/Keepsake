use data_encoding::BASE64URL_NOPAD;
use keepsake_protocol::{Blob, random_bytes};
use p256::SecretKey;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey, LineEnding};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::{Host, Url};
use zeroize::Zeroizing;

use crate::content::PasskeyCredential;
use crate::error::CoreError;
use crate::matching::is_public_suffix;

const KEEPSAKE_AAGUID: [u8; 16] = [
    0x6b, 0x65, 0x65, 0x70, 0x73, 0x61, 0x6b, 0x65, 0x4b, 0x53, 0x81, 0x01, 0x00, 0x00, 0x00, 0x01,
];
const CREDENTIAL_ID_BYTES: usize = 32;
const MAX_CHALLENGE_BYTES: usize = 1024;
const MAX_USER_HANDLE_BYTES: usize = 64;
const ES256_ALGORITHM: i32 = -7;
const FLAG_CREATE: u8 = 0x5d;
const FLAG_ASSERT: u8 = 0x1d;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePasskeyRequest {
    pub origin: String,
    pub rp_id: Option<String>,
    pub rp_name: String,
    pub user_handle: Blob,
    pub user_name: String,
    pub user_display_name: String,
    pub challenge: Blob,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedPasskey {
    pub credential: PasskeyCredential,
    pub credential_id: Blob,
    pub client_data_json: Blob,
    pub attestation_object: Blob,
    pub authenticator_data: Blob,
    pub public_key_spki: Blob,
    pub public_key_algorithm: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssertedPasskey {
    pub credential_id: Blob,
    pub client_data_json: Blob,
    pub authenticator_data: Blob,
    pub signature: Blob,
    pub user_handle: Blob,
    pub sign_count: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClientData<'data> {
    #[serde(rename = "type")]
    kind: &'data str,
    challenge: String,
    origin: &'data str,
    cross_origin: bool,
}

fn passkey_err(reason: impl Into<String>) -> CoreError {
    CoreError::Passkey {
        reason: reason.into(),
    }
}

pub fn validate_rp_id(origin: &str, rp_id: Option<&str>) -> Result<(String, String), CoreError> {
    let parsed = Url::parse(origin).map_err(|error| passkey_err(error.to_string()))?;
    let is_trustworthy = match parsed.scheme() {
        "https" => true,
        "http" => match parsed.host() {
            Some(Host::Domain("localhost")) => true,
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            _ => false,
        },
        _ => false,
    };
    if !is_trustworthy {
        return Err(passkey_err("Passkeys require an HTTPS origin."));
    }
    let normalized_origin = parsed.origin().ascii_serialization();
    match parsed.host() {
        Some(Host::Domain(host)) => {
            let origin_host = host.trim_end_matches('.').to_ascii_lowercase();
            let requested = rp_id
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| value.trim_end_matches('.').to_ascii_lowercase());
            let effective = requested.unwrap_or_else(|| origin_host.clone());
            if effective.is_empty() {
                return Err(passkey_err("The relying party domain is empty."));
            }
            if effective == origin_host {
                return Ok((normalized_origin, effective));
            }
            if is_public_suffix(&effective) {
                return Err(passkey_err("A passkey can't be scoped to a public suffix."));
            }
            let is_suffix = origin_host
                .strip_suffix(&effective)
                .is_some_and(|prefix| prefix.ends_with('.'));
            if !is_suffix {
                return Err(passkey_err("The relying party doesn't match this site."));
            }
            Ok((normalized_origin, effective))
        }
        Some(Host::Ipv4(ip)) => {
            let ip_text = ip.to_string();
            let requested = rp_id.map(str::trim).filter(|value| !value.is_empty());
            if let Some(requested) = requested
                && requested != ip_text
            {
                return Err(passkey_err("The relying party doesn't match this address."));
            }
            Ok((normalized_origin, ip_text))
        }
        Some(Host::Ipv6(_)) | None => Err(passkey_err("Passkeys need a valid domain origin.")),
    }
}

fn generate_p256_secret_key() -> SecretKey {
    loop {
        let candidate = Zeroizing::new(random_bytes::<32>());
        if let Ok(secret) = SecretKey::from_slice(candidate.as_slice()) {
            return secret;
        }
    }
}

fn cbor_head(major: u8, value: u64, out: &mut Vec<u8>) {
    let prefix = major << 5;
    if let Ok(small) = u8::try_from(value)
        && small < 24
    {
        out.push(prefix | small);
    } else if let Ok(byte) = u8::try_from(value) {
        out.push(prefix | 0x18);
        out.push(byte);
    } else if let Ok(short) = u16::try_from(value) {
        out.push(prefix | 0x19);
        out.extend_from_slice(&short.to_be_bytes());
    } else if let Ok(word) = u32::try_from(value) {
        out.push(prefix | 0x1a);
        out.extend_from_slice(&word.to_be_bytes());
    } else {
        out.push(prefix | 0x1b);
        out.extend_from_slice(&value.to_be_bytes());
    }
}

fn cbor_int(value: i64, out: &mut Vec<u8>) {
    if let Ok(positive) = u64::try_from(value) {
        cbor_head(0, positive, out);
    } else {
        let magnitude = value.unsigned_abs().saturating_sub(1);
        cbor_head(1, magnitude, out);
    }
}

fn cbor_bytes(bytes: &[u8], out: &mut Vec<u8>) {
    cbor_head(2, u64::try_from(bytes.len()).unwrap_or(u64::MAX), out);
    out.extend_from_slice(bytes);
}

fn cbor_text(text: &str, out: &mut Vec<u8>) {
    cbor_head(3, u64::try_from(text.len()).unwrap_or(u64::MAX), out);
    out.extend_from_slice(text.as_bytes());
}

fn encode_ec2_p256_key(secret: &SecretKey) -> Result<Vec<u8>, CoreError> {
    let point = secret.public_key().to_encoded_point(false);
    let x = point
        .x()
        .ok_or_else(|| passkey_err("Couldn't read public key x coordinate."))?;
    let y = point
        .y()
        .ok_or_else(|| passkey_err("Couldn't read public key y coordinate."))?;
    let mut out = Vec::with_capacity(80);
    cbor_head(5, 5, &mut out);
    cbor_int(1, &mut out);
    cbor_int(2, &mut out);
    cbor_int(3, &mut out);
    cbor_int(i64::from(ES256_ALGORITHM), &mut out);
    cbor_int(-1, &mut out);
    cbor_int(1, &mut out);
    cbor_int(-2, &mut out);
    cbor_bytes(x.as_slice(), &mut out);
    cbor_int(-3, &mut out);
    cbor_bytes(y.as_slice(), &mut out);
    Ok(out)
}

fn encode_attestation_object(auth_data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(auth_data.len() + 40);
    cbor_head(5, 3, &mut out);
    cbor_text("fmt", &mut out);
    cbor_text("none", &mut out);
    cbor_text("attStmt", &mut out);
    cbor_head(5, 0, &mut out);
    cbor_text("authData", &mut out);
    cbor_bytes(auth_data, &mut out);
    out
}

fn build_client_data(kind: &str, challenge: &[u8], origin: &str) -> Result<Vec<u8>, CoreError> {
    let payload = ClientData {
        kind,
        challenge: BASE64URL_NOPAD.encode(challenge),
        origin,
        cross_origin: false,
    };
    serde_json::to_vec(&payload).map_err(|error| passkey_err(error.to_string()))
}

pub fn create_passkey(request: &CreatePasskeyRequest) -> Result<CreatedPasskey, CoreError> {
    if request.challenge.0.is_empty() || request.challenge.0.len() > MAX_CHALLENGE_BYTES {
        return Err(passkey_err("Invalid WebAuthn challenge length."));
    }
    if request.user_handle.0.is_empty() || request.user_handle.0.len() > MAX_USER_HANDLE_BYTES {
        return Err(passkey_err("Invalid passkey user handle length."));
    }
    let (origin, rp_id) = validate_rp_id(&request.origin, request.rp_id.as_deref())?;
    let secret = generate_p256_secret_key();
    let pkcs8 = secret
        .to_pkcs8_der()
        .map_err(|error| passkey_err(error.to_string()))?;
    let spki = secret
        .public_key()
        .to_public_key_der()
        .map_err(|error| passkey_err(error.to_string()))?;
    let encoded_key = encode_ec2_p256_key(&secret)?;
    let credential_id = random_bytes::<CREDENTIAL_ID_BYTES>().to_vec();
    let cred_len =
        u16::try_from(credential_id.len()).map_err(|error| passkey_err(error.to_string()))?;

    let rp_hash = Sha256::digest(rp_id.as_bytes());
    let mut auth_data = Vec::with_capacity(37 + 18 + credential_id.len() + encoded_key.len());
    auth_data.extend_from_slice(rp_hash.as_slice());
    auth_data.push(FLAG_CREATE);
    auth_data.extend_from_slice(&0u32.to_be_bytes());
    auth_data.extend_from_slice(&KEEPSAKE_AAGUID);
    auth_data.extend_from_slice(&cred_len.to_be_bytes());
    auth_data.extend_from_slice(&credential_id);
    auth_data.extend_from_slice(&encoded_key);

    let attestation_object = encode_attestation_object(&auth_data);
    let client_data_json = build_client_data("webauthn.create", &request.challenge.0, &origin)?;
    let credential = PasskeyCredential {
        credential_id: Blob(credential_id.clone()),
        rp_id,
        rp_name: request.rp_name.clone(),
        user_handle: request.user_handle.clone(),
        user_name: request.user_name.clone(),
        user_display_name: request.user_display_name.clone(),
        private_key_pkcs8: Blob(pkcs8.as_bytes().to_vec()),
        sign_count: 0,
        created_at_ms: request.created_at_ms,
    };

    Ok(CreatedPasskey {
        credential,
        credential_id: Blob(credential_id),
        client_data_json: Blob(client_data_json),
        attestation_object: Blob(attestation_object),
        authenticator_data: Blob(auth_data),
        public_key_spki: Blob(spki.as_bytes().to_vec()),
        public_key_algorithm: ES256_ALGORITHM,
    })
}

pub fn assert_passkey(
    origin: &str,
    rp_id: Option<&str>,
    credential: &PasskeyCredential,
    challenge: &[u8],
) -> Result<AssertedPasskey, CoreError> {
    if challenge.is_empty() || challenge.len() > MAX_CHALLENGE_BYTES {
        return Err(passkey_err("Invalid WebAuthn challenge length."));
    }
    let (normalized_origin, effective_rp) = validate_rp_id(origin, rp_id)?;
    if credential.rp_id != effective_rp {
        return Err(passkey_err("This passkey belongs to a different site."));
    }
    let secret = SecretKey::from_pkcs8_der(&credential.private_key_pkcs8.0)
        .map_err(|error| passkey_err(error.to_string()))?;
    let signing_key = SigningKey::from(&secret);
    let sign_count = credential.sign_count.saturating_add(1);
    let rp_hash = Sha256::digest(credential.rp_id.as_bytes());
    let mut auth_data = Vec::with_capacity(37);
    auth_data.extend_from_slice(rp_hash.as_slice());
    auth_data.push(FLAG_ASSERT);
    auth_data.extend_from_slice(&sign_count.to_be_bytes());

    let client_data_json = build_client_data("webauthn.get", challenge, &normalized_origin)?;
    let client_data_hash = Sha256::digest(&client_data_json);
    let mut signed_bytes = Vec::with_capacity(auth_data.len() + client_data_hash.len());
    signed_bytes.extend_from_slice(&auth_data);
    signed_bytes.extend_from_slice(client_data_hash.as_slice());

    let signature: Signature = signing_key.sign(&signed_bytes);
    Ok(AssertedPasskey {
        credential_id: credential.credential_id.clone(),
        client_data_json: Blob(client_data_json),
        authenticator_data: Blob(auth_data),
        signature: Blob(signature.to_der().as_bytes().to_vec()),
        user_handle: credential.user_handle.clone(),
        sign_count,
    })
}

pub(crate) fn passkey_to_pem(pkcs8_der: &[u8]) -> Option<Zeroizing<String>> {
    let secret = SecretKey::from_pkcs8_der(pkcs8_der).ok()?;
    secret.to_pkcs8_pem(LineEnding::LF).ok()
}

pub(crate) fn passkey_from_pem(pem: &str) -> Option<Vec<u8>> {
    let secret = SecretKey::from_pkcs8_pem(pem).ok()?;
    let der = secret.to_pkcs8_der().ok()?;
    Some(der.as_bytes().to_vec())
}

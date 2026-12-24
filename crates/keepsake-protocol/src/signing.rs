use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::bytes::Blob;
use crate::framing::framed;
use crate::id::SessionId;
use crate::random::random_bytes;

pub const AUTHORIZATION_SCHEME: &str = "Keepsake";
pub const PUBLIC_KEY_BYTES: usize = 32;

const LONGEST_HEADER: usize = 256;

pub type RequestNonce = [u8; 16];

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum SignatureError {
    #[error("the authorization header isn't a Keepsake signature")]
    Malformed,
    #[error("the request signature doesn't match")]
    Mismatch,
}

#[derive(Debug, Clone, Copy)]
pub struct RequestParts<'request> {
    pub method: &'request str,
    pub path_and_query: &'request str,
    pub body: &'request [u8],
}

impl RequestParts<'_> {
    fn message(&self, session: SessionId, timestamp_ms: u64, nonce: &RequestNonce) -> Vec<u8> {
        framed(
            "keepsake/v1/request",
            &[
                session.as_bytes(),
                self.method.as_bytes(),
                self.path_and_query.as_bytes(),
                &timestamp_ms.to_be_bytes(),
                nonce,
                &Sha256::digest(self.body),
            ],
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedRequest {
    pub session: SessionId,
    pub timestamp_ms: u64,
    pub nonce: RequestNonce,
    signature: [u8; 64],
}

#[must_use]
pub fn is_valid_public_key(public_key: &[u8; PUBLIC_KEY_BYTES]) -> bool {
    VerifyingKey::from_bytes(public_key).is_ok_and(|key| !key.is_weak())
}

impl SignedRequest {
    pub fn parse(header: &str) -> Result<Self, SignatureError> {
        if header.len() > LONGEST_HEADER {
            return Err(SignatureError::Malformed);
        }
        Self::parse_fields(header).ok_or(SignatureError::Malformed)
    }

    fn parse_fields(header: &str) -> Option<Self> {
        let (scheme, credentials) = header.split_once(' ')?;
        if scheme != AUTHORIZATION_SCHEME {
            return None;
        }
        let mut fields = credentials.split('.');
        let parsed = Self {
            session: fields.next()?.parse().ok()?,
            timestamp_ms: fields.next()?.parse().ok()?,
            nonce: Blob::from_text(fields.next()?)?.to_array()?,
            signature: Blob::from_text(fields.next()?)?.to_array()?,
        };
        fields.next().is_none().then_some(parsed)
    }

    #[must_use]
    pub fn to_header(&self) -> String {
        format!(
            "{AUTHORIZATION_SCHEME} {}.{}.{}.{}",
            self.session,
            self.timestamp_ms,
            Blob(self.nonce.to_vec()).to_text(),
            Blob(self.signature.to_vec()).to_text(),
        )
    }

    pub fn verify(
        &self,
        public_key: &[u8; PUBLIC_KEY_BYTES],
        parts: &RequestParts<'_>,
    ) -> Result<(), SignatureError> {
        let message = parts.message(self.session, self.timestamp_ms, &self.nonce);
        let key = VerifyingKey::from_bytes(public_key).or(Err(SignatureError::Mismatch))?;
        if key.is_weak() {
            return Err(SignatureError::Mismatch);
        }
        key.verify_strict(&message, &Signature::from_bytes(&self.signature))
            .or(Err(SignatureError::Mismatch))
    }
}

#[derive(Clone)]
pub struct DeviceKey(SigningKey);

impl DeviceKey {
    #[must_use]
    pub fn generate() -> Self {
        Self::from_bytes(&random_bytes())
    }

    #[must_use]
    pub fn from_bytes(bytes: &[u8; 32]) -> Self {
        Self(SigningKey::from_bytes(bytes))
    }

    #[must_use]
    pub fn to_bytes(&self) -> Zeroizing<[u8; 32]> {
        Zeroizing::new(self.0.to_bytes())
    }

    #[must_use]
    pub fn public_key(&self) -> [u8; PUBLIC_KEY_BYTES] {
        self.0.verifying_key().to_bytes()
    }

    #[must_use]
    pub fn sign(
        &self,
        session: SessionId,
        timestamp_ms: u64,
        parts: &RequestParts<'_>,
    ) -> SignedRequest {
        let nonce = random_bytes();
        let message = parts.message(session, timestamp_ms, &nonce);
        SignedRequest {
            session,
            timestamp_ms,
            nonce,
            signature: self.0.sign(&message).to_bytes(),
        }
    }
}

impl std::fmt::Debug for DeviceKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("DeviceKey([redacted])")
    }
}

use argon2::{Algorithm, Argon2, Params, Version};
use opaque_ke::errors::InternalError;
use opaque_ke::generic_array::{ArrayLength, GenericArray};
use opaque_ke::ksf::Ksf;
use opaque_ke::{CipherSuite, Ristretto255, TripleDh};
use sha2::Sha512;

use crate::framing::framed;
use crate::id::SessionId;
use crate::signing::PUBLIC_KEY_BYTES;

pub const SERVER_IDENTITY: &[u8] = b"keepsake";

const STRETCH_MEMORY_KIB: u32 = 65_536;
const STRETCH_PASSES: u32 = 3;
const STRETCH_LANES: u32 = 1;
const KSF_SALT: &[u8; argon2::RECOMMENDED_SALT_LEN] = b"keepsake/v1/ksf!";

pub struct Suite;

impl CipherSuite for Suite {
    type OprfCs = Ristretto255;
    type KeyExchange = TripleDh<Ristretto255, Sha512>;
    type Ksf = SignInStretch;
}

pub struct SignInStretch(Argon2<'static>);

impl Default for SignInStretch {
    fn default() -> Self {
        let params = Params::new(STRETCH_MEMORY_KIB, STRETCH_PASSES, STRETCH_LANES, None)
            .expect("the fixed sign-in stretching settings are valid");
        Self(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
    }
}

impl Ksf for SignInStretch {
    fn hash<Length: ArrayLength<u8>>(
        &self,
        input: GenericArray<u8, Length>,
    ) -> Result<GenericArray<u8, Length>, InternalError> {
        let mut output = GenericArray::default();
        self.0
            .hash_password_into(&input, KSF_SALT, &mut output)
            .or(Err(InternalError::KsfError))?;
        Ok(output)
    }
}

#[must_use]
pub fn sign_in_context(device_public_key: &[u8; PUBLIC_KEY_BYTES], device_name: &str) -> Vec<u8> {
    framed(
        "keepsake/v1/sign-in",
        &[device_public_key, device_name.as_bytes()],
    )
}

#[must_use]
pub fn password_change_context(session: SessionId) -> Vec<u8> {
    framed("keepsake/v1/password-change", &[session.as_bytes()])
}
